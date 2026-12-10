import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { test } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import type { Run } from '../shared/contracts.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { events } from '../server/http/respond.ts'
import { Workflow } from '../server/run/workflow.ts'
import { Store } from '../server/storage/index.ts'

class Response extends EventEmitter {
  sent: number[] = []
  stopAfter = Infinity
  writableEnded = false
  destroyed = false

  writeHead() {}
  flushHeaders() {}

  write(frame: string) {
    const value = /^id: (\d+)/.exec(frame)
    if (value) this.sent.push(Number(value[1]))
    return this.sent.length !== this.stopAfter
  }

  end() {
    this.writableEnded = true
    this.emit('close')
  }

  destroy() {
    this.destroyed = true
    this.emit('close')
  }
}

function fixture() {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  const date = '2026-12-03T06:00:00.000Z'
  const run: Run = { id: 'sample', title: '测试任务', brief: '', templateName: '', createdAt: date, updatedAt: date,
    status: 'succeeded', started: true, stageIndex: 0, stages: [], attempts: [], pending: [], resources: [], accounts: [],
    project: { id: 'project', name: '项目', description: '', directory: process.cwd(), testCommand: null } }
  store.saveRun(run)
  const eventStreams = new Set<ServerResponse>()
  const append = () => store.append(run, 'agent_text', 'chunk', { text: '输出' })
  const archive = () => store.saveRun({ ...run, archivedAt: date })
  const open = (response: Response, headers: IncomingMessage['headers'] = {}, after = 0, options = '') => events(
    { headers } as IncomingMessage, response as unknown as ServerResponse, run.id,
    new URL(`http://localhost/api/runs/sample/events?after=${after}${options}`), { workflow, store, eventStreams },
  )
  return { store, run, eventStreams, append, archive, open }
}

test('分批回放让出事件循环，期间产生的输出按序进入实时流', async t => {
  const { store, run, append, archive, open } = fixture()
  const response = new Response()
  t.after(() => { response.destroy(); store.close() })
  for (let i = 0; i < 30; i++) append()
  archive()
  store.saveRun(run)
  for (let i = 0; i < 200; i++) append()
  open(response)
  assert.deepEqual(response.sent, [])
  await tick()
  assert.equal(response.sent.length, 100)
  append()
  await tick()
  assert.equal(response.sent.length, 200)
  await tick()
  const latest = append()
  assert.deepEqual(response.sent, store.history(run.id, 0).map(event => event.seq))
  assert.equal(response.sent.at(-1), latest.seq)
  assert.equal(response.writableEnded, false, 'restored tasks can replay past an old archive event')
})

test('状态流从快照断点连接，按轮读取只发送所选类型并保留续读顺序', async t => {
  const { store, run, open } = fixture()
  const meta = new Response()
  const timeline = new Response()
  const raw = new Response()
  t.after(() => { meta.destroy(); timeline.destroy(); raw.destroy(); store.close() })
  run.status = 'running'
  run.attempts = [[{ number: 1, status: 'running', startedAt: run.createdAt }]]
  store.saveRun(run)
  const earlierTurn = store.append(run, 'turn', 'started', { text: '早期任务' })
  for (let index = 0; index < 200; index++) store.append(run, 'native', 'session/update', { output: '较早的调试记录' })
  store.append(run, 'agent_text', 'chunk', { text: '旧输出' })
  store.append(run, 'turn', 'finished', { turn: earlierTurn.seq, text: '旧结果' })
  const cursor = store.eventCursor(run.id)
  open(meta, {}, cursor, '&scope=meta')
  const current = store.append(run, 'turn', 'started', { text: '当前任务' })
  const first = store.append(run, 'agent_text', 'chunk', { text: '当前输出' })
  const firstNative = store.append(run, 'native', 'session/update', {})
  open(timeline, {}, 0, `&scope=timeline&stage=0&attempt=1&turn=${current.seq}`)
  await tick()
  assert.deepEqual(meta.sent, [current.seq])
  assert.deepEqual(timeline.sent, [current.seq, first.seq])
  const last = store.append(run, 'agent_text', 'chunk', { text: '续读输出' })
  const finish = store.append(run, 'turn', 'finished', { turn: current.seq, text: '当前结果' })
  const next = store.append(run, 'turn', 'started', { text: '下一轮' })
  store.append(run, 'native', 'session/update', { output: '下一轮的原始事件' })
  store.saveRun({ ...run, status: 'succeeded' })
  open(raw, { 'last-event-id': String(current.seq) }, 0, `&scope=native&stage=0&attempt=1&turn=${current.seq}`)
  await tick()
  assert.deepEqual(timeline.sent, [current.seq, first.seq, last.seq, finish.seq])
  assert.deepEqual(raw.sent, [firstNative.seq, finish.seq])
  assert.ok(meta.sent.includes(next.seq))
})

test('历史和实时输出遵守背压，重连按 Last-Event-ID 续读并在归档后关闭', async t => {
  const { store, run, eventStreams, append, archive, open } = fixture()
  const original = new Response()
  const resumed = new Response()
  t.after(() => { original.destroy(); resumed.destroy(); store.close() })
  for (let i = 0; i < 30; i++) append()
  original.stopAfter = 12
  open(original)
  await tick()
  append()
  await tick()
  assert.equal(original.sent.length, 12)
  original.destroy()
  assert.equal(original.listenerCount('drain'), 0)
  assert.equal(eventStreams.size, 0)

  const last = original.sent.at(-1)!
  open(resumed, { 'last-event-id': String(last) }, 1)
  await tick()
  assert.deepEqual(resumed.sent, store.history(run.id, last).map(event => event.seq))
  resumed.stopAfter = resumed.sent.length + 1
  append()
  const count = resumed.sent.length
  append()
  archive()
  await tick()
  assert.equal(resumed.sent.length, count)
  assert.equal(resumed.writableEnded, false)
  resumed.emit('drain')
  await tick()
  assert.deepEqual(resumed.sent, store.history(run.id, last).map(event => event.seq))
  assert.equal(resumed.writableEnded, true)
  assert.equal(eventStreams.size, 0)
})

test('背压期间清理最后一条原始事件后，回放恢复到实时流', async t => {
  const { store, run, append, open } = fixture()
  const response = new Response()
  t.after(() => { response.destroy(); store.close() })
  response.stopAfter = 1
  open(response)
  await tick()
  const removed = store.append(run, 'native', 'session/update', {})
  assert.ok(store.cleanStorage(['native-events']).deleted)
  response.emit('drain')
  await tick()
  const latest = append()
  assert.equal(response.sent.at(-1), latest.seq)
  assert.ok(!response.sent.includes(removed.seq))
})
