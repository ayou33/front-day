import type { IncomingMessage, ServerResponse } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { extname, relative, resolve } from 'node:path'
import { z } from 'zod'
import { maxGoalImages, maxGoalImageBytes } from '../../shared/goal-images.ts'
import { archivedRun } from '../../shared/contracts.ts'
import type { Run, RunEvent, RunState } from '../../shared/contracts.ts'
import { splitHandoff } from '../../shared/continuations.ts'
import { HttpError } from '../errors.ts'
import { withinDirectory } from '../resources/index.ts'
import type { Store } from '../storage/index.ts'
import { selectedEvent } from '../storage/event-blocks.ts'
import type { EventSelection } from '../storage/event-blocks.ts'
import type { TaskNotificationDelivery } from '../task-notification-delivery.ts'
import type { Workflow } from '../run/workflow.ts'

export const contentTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.ico': 'image/x-icon', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2',
}

export const taskRequestLimit = 2_000_000 + maxGoalImages * 4 * Math.ceil(maxGoalImageBytes / 3)

export async function json(req: IncomingMessage, limit = 2_000_000): Promise<unknown> {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new HttpError(415, '请使用 JSON 请求')
  const parts: Buffer[] = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > limit) throw new HttpError(413, '请求内容过大')
    parts.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(parts).toString('utf8')) }
  catch { throw new HttpError(400, '请求 JSON 格式有误') }
}

export function send(res: ServerResponse, body: unknown, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(body))
}

function previewAttempts(attempts: Run['attempts']) {
  return attempts.map(group => group.map(attempt => {
    const output = attempt.output
    if (!output || output.length <= 12_000) return attempt
    const split = splitHandoff(output)
    return { ...attempt, output: split.text.slice(0, 12_000), handoff: attempt.handoff ?? split.handoff }
  }))
}

export function publicRun(run: Run, compact = false) {
  if (run.archivedAt) return archivedRun(run, run.archivedAt)
  return compact ? { ...run, attempts: previewAttempts(run.attempts) } : run
}

function streamPayload(event: RunEvent, scope: string | null) {
  if (scope === 'meta') {
    if (event.kind === 'turn') return { ...event, data: null }
    const state = event.data as RunState
    return { ...event, data: { ...state, attempts: previewAttempts(state.attempts) } }
  }
  if (scope === 'timeline' && event.kind === 'state') return { ...event, data: { pending: (event.data as RunState).pending } }
  return event
}

export function taskNoticeEvents(res: ServerResponse, client: string, taskNotifications: TaskNotificationDelivery, eventStreams: Set<ServerResponse>) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' })
  res.flushHeaders()
  const disconnect = taskNotifications.connect(client, (event, data) => {
    if (res.writableEnded || res.destroyed) return false
    if (res.writableLength > 1024 * 1024) { res.end(); return false }
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    return true
  })
  const timer = setInterval(() => { if (!res.writableEnded) res.write(': heartbeat\n\n') }, 15_000)
  eventStreams.add(res)
  res.once('close', () => { disconnect(); clearInterval(timer); eventStreams.delete(res) })
}

export function events(req: IncomingMessage, res: ServerResponse, id: string, url: URL,
  deps: { workflow: Workflow; store: Store; eventStreams: Set<ServerResponse> }) {
  const { workflow, store, eventStreams } = deps
  const run = workflow.requireUnarchivedRun(id)
  const selection: EventSelection = {}
  const scope = url.searchParams.get('scope')
  let turn: number | undefined
  let start = 0
  if (scope === 'meta') selection.kinds = ['state', 'turn']
  else if (scope !== null) {
    const kind = z.enum(['timeline', 'context', 'tools', 'test', 'native']).parse(scope)
    const range = z.object({ stage: z.coerce.number().int().nonnegative(), attempt: z.coerce.number().int().nonnegative(),
      turn: z.coerce.number().int().positive().optional() }).parse(Object.fromEntries(url.searchParams))
    Object.assign(selection, { stage: range.stage, attempt: range.attempt })
    selection.kinds = {
      timeline: ['input', 'system', 'turn', 'state', 'agent_text', 'test_result'],
      context: ['input'],
      tools: ['turn', 'agent_item', 'test_output'],
      test: ['test_output', 'test_result'],
      native: ['turn', 'native'],
    }[kind] as EventSelection['kinds']
    turn = range.turn
    if (turn !== undefined) {
      start = turn - 1
      selection.through = store.turnBoundary(id, range.stage, range.attempt, turn)
    } else {
      const bounds = store.attemptRange(run, range.stage, range.attempt)
      start = bounds.after
      selection.through = bounds.through
    }
  }
  let last = Math.max(0, Number(req.headers['last-event-id'] ?? url.searchParams.get('after') ?? 0) || 0)
  if (!Number.isSafeInteger(last)) last = 0
  last = Math.max(last, start)
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' })
  res.flushHeaders()
  const batchSize = 100
  let replaying = true
  let announced = false
  let scheduled: NodeJS.Immediate | undefined
  let archiveSeq: number | undefined
  let latest = last
  let batch: RunEvent[] = []
  let offset = 0
  const open = () => !res.writableEnded && !res.destroyed

  function scheduleReplay() {
    if (open()) scheduled = setImmediate(replay)
  }

  function waitForDrain() {
    // While the socket is full, SQLite holds the pending events in sequence order.
    replaying = true
    res.once('drain', scheduleReplay)
  }

  function write(event: RunEvent) {
    const payload = streamPayload(event, scope)
    const ready = res.write(`id: ${event.seq}\ndata: ${JSON.stringify(payload)}\n\n`)
    last = event.seq
    if (event.seq === archiveSeq) {
      res.end()
      return false
    }
    if (!ready) waitForDrain()
    return ready
  }

  function replay() {
    scheduled = undefined
    if (!open()) return
    try {
      if (offset === batch.length) {
        batch = store.history(id, last, batchSize, selection)
        offset = 0
      }
      while (offset < batch.length) {
        if (!write(batch[offset++])) return
      }
      // Optional historical events can be removed while this stream is paused.
      const more = batch.length > 0 && (batch.length === batchSize || latest > last)
      batch = []
      offset = 0
      if (more) scheduleReplay()
      else {
        replaying = false
        if (scope && !announced) {
          announced = true
          if (!res.write('event: ready\ndata: {}\n\n')) waitForDrain()
        }
      }
    } catch {
      res.destroy()
    }
  }

  const unsubscribe = store.subscribe(id, event => {
    if (!open()) return
    if (turn !== undefined && selection.through === undefined && event.stageIndex === selection.stage && event.attempt === selection.attempt
      && event.kind === 'turn' && event.seq > turn) {
      if (event.name === 'started') selection.through = event.seq - 1
      if (event.name === 'finished' && (event.data as { turn?: number } | undefined)?.turn === turn) selection.through = event.seq
    }
    if (!selectedEvent(event, selection)) {
      if (event.kind === 'state' && (event.data as RunState).archivedAt) res.end()
      return
    }
    latest = event.seq
    // A restored run may contain earlier archive events in its history.
    if (event.kind === 'state' && (event.data as RunState).archivedAt) archiveSeq ??= event.seq
    if (event.seq <= last) {
      if (event.seq === archiveSeq) res.end()
    } else if (!replaying) write(event)
  })
  const timer = setInterval(() => {
    if (!replaying && open() && !res.write(': heartbeat\n\n')) waitForDrain()
  }, 15_000)
  eventStreams.add(res)
  res.once('close', () => {
    unsubscribe()
    if (scheduled) clearImmediate(scheduled)
    res.off('drain', scheduleReplay)
    clearInterval(timer)
    eventStreams.delete(res)
  })
  scheduleReplay()
}

export async function staticPage(req: IncomingMessage, res: ServerResponse, url: URL, dist: string) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, '不支持的请求方法')
  const requested = resolve(dist, `.${decodeURIComponent(url.pathname)}`)
  if (!withinDirectory(dist, requested)) throw new HttpError(403, '无法访问此路径')
  const file = relative(dist, requested) && (await stat(requested).catch(() => null))?.isFile()
    ? requested : resolve(dist, 'index.html')
  const data = await readFile(file).catch(() => { throw new HttpError(503, '请先运行 pnpm build，或使用 pnpm dev') })
  res.writeHead(200, { 'Content-Type': contentTypes[extname(file)] ?? 'application/octet-stream' })
  res.end(req.method === 'HEAD' ? undefined : data)
}
