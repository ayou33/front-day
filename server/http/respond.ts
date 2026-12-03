import type { IncomingMessage, ServerResponse } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { extname, relative, resolve } from 'node:path'
import { maxGoalImages, maxGoalImageBytes } from '../../shared/goal-images.ts'
import { archivedRun } from '../../shared/contracts.ts'
import type { Run, RunState } from '../../shared/contracts.ts'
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
  const write = (event: ReturnType<Store['history']>[number]) => {
    if (res.writableEnded) return
    if (res.writableLength > 4 * 1024 * 1024) { res.end(); return }
    res.write(`id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`)
    last = event.seq
  }
  const unsubscribe = store.subscribe(id, event => {
    write(event)
    if (event.kind === 'state' && (event.data as RunState).archivedAt) res.end()
  })
  const timer = setInterval(() => { if (!res.writableEnded) res.write(': heartbeat\n\n') }, 15_000)
  eventStreams.add(res)
  res.once('close', () => { unsubscribe(); clearInterval(timer); eventStreams.delete(res) })
  while (!res.writableEnded) {
    const batch = store.history(id, last)
    for (const event of batch) write(event)
    if (batch.length < 500) break
  }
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
