import type { IncomingMessage, ServerResponse } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { extname, relative, resolve } from 'node:path'
import { maxGoalImages, maxGoalImageBytes } from '../../shared/goal-images.ts'
import { archivedRun } from '../../shared/contracts.ts'
import type { Run, RunEvent, RunState } from '../../shared/contracts.ts'
import { HttpError } from '../errors.ts'
import { withinDirectory } from '../resources/index.ts'
import type { Store } from '../storage/index.ts'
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

export function publicRun(run: Run) {
  return run.archivedAt ? archivedRun(run, run.archivedAt) : run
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
  workflow.requireUnarchivedRun(id)
  let last = Math.max(0, Number(req.headers['last-event-id'] ?? url.searchParams.get('after') ?? 0) || 0)
  if (!Number.isSafeInteger(last)) last = 0
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' })
  res.flushHeaders()
  const batchSize = 100
  let replaying = true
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
    const ready = res.write(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`)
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
        batch = store.history(id, last, batchSize)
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
      else replaying = false
    } catch {
      res.destroy()
    }
  }

  const unsubscribe = store.subscribe(id, event => {
    if (!open()) return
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
