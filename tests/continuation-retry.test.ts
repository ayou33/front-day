import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { conversation } from '../server/run/conversation-branches.ts'
import { preferencesSchema } from '../server/preferences.ts'
import { Store } from '../server/storage/index.ts'
import { Workflow } from '../server/run/workflow.ts'
import { handoffRetrySource } from '../shared/continuations.ts'
import type { Dispatch, RunState, SessionWait } from '../shared/contracts.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { harness } from './support.ts'

test('显式续接失败后可在同一任务中用交接摘要开启新会话', async t => {
  const h = await harness()
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  const uniqueSessions = 'FRONT_DAY_FIXTURE_UNIQUE_CURSOR_SESSIONS'
  const previous = process.env[uniqueSessions]
  process.env[uniqueSessions] = '1'
  t.after(async () => {
    if (previous === undefined) delete process.env[uniqueSessions]
    else process.env[uniqueSessions] = previous
    await workflow.close()
    store.close()
    await h.cleanup()
  })
  const project = store.saveConfig('projects', { name: '续改项目', directory: h.project, description: '', testCommand: null })
  const engine = store.saveConfig('engines', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  async function execute(goal: string, options: Partial<Dispatch> = {}) {
    const { id } = await workflow.dispatch({ requestId: randomUUID(), projectId: project.id, engineId: engine.id, brief: '', goal, ...options })
    await workflow.waitForCleanup()
    return workflow.requireRun(id)
  }

  const parent = await execute('原任务 CONTINUATION_SUMMARY')
  assert.equal(parent.status, 'succeeded', parent.error)
  const firstSession = parent.attempts[0][0].sessionId
  assert.ok(firstSession)
  const continuation = { parentId: parent.id, mode: 'resume' } as const
  const next = await execute('先续接原会话', { continuation })
  assert.equal(next.status, 'succeeded', next.error)
  assert.equal(next.attempts[0][0].sessionId, firstSession)
  assert.equal(next.sessionWait, null)

  const goal = '执行待处理修改 FIXTURE_GOAL_IMAGE'
  const image = { id: randomUUID(), offset: goal.length, content: { mimeType: 'image/png',
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==' } } as const
  const failed = await execute(goal, { continuation, goalImages: [image] })
  assert.equal(failed.status, 'failed')
  assert.match(failed.error ?? '', /原会话已有后续任务/)
  assert.equal(handoffRetrySource(failed)?.parentId, parent.id)
  assert.equal(handoffRetrySource(next), undefined)

  await workflow.retry(failed.id)
  await workflow.waitForCleanup()
  assert.equal(workflow.requireRun(failed.id).continuation?.mode, 'resume')
  assert.equal(workflow.requireRun(failed.id).status, 'failed')

  await workflow.retry(failed.id, false, 'handoff')
  await workflow.waitForCleanup()
  const retried = workflow.requireRun(failed.id)
  assert.equal(retried.status, 'succeeded', retried.error)
  assert.equal(retried.goal, goal)
  assert.deepEqual(retried.goalImages, failed.goalImages)
  assert.deepEqual(retried.continuation, { ...failed.continuation, mode: 'handoff' })
  assert.deepEqual(retried.attempts[0].map(attempt => attempt.status), ['failed', 'failed', 'succeeded'])
  const handoff = retried.attempts[0][2]
  assert.equal(handoff.contextMode, 'handoff')
  assert.ok(handoff.sessionId && handoff.sessionId !== firstSession)
  assert.equal(store.listRuns().length, 3)
  const events = store.history(failed.id, 0)
  const prompt = events.findLast(event => event.kind === 'input')?.data as { text: string }
  assert.match(prompt.text, /原任务交接摘要/)
  assert.match(prompt.text, /表单保存完成/)
  assert.match(prompt.text, /执行待处理修改/)
  const compactTurn = conversation(store, failed.id, true)?.branches.flatMap(branch => branch.turns)
    .find(turn => turn.runId === failed.id)
  assert.equal(compactTurn?.detailsPending, true)
  assert.equal(compactTurn?.reply, undefined)
  const state = events.findLast(event => event.kind === 'state')?.data as RunState
  assert.equal(state.continuation?.mode, 'handoff')
  assert.equal(conversation(store, failed.id)?.branches.find(branch => branch.id === failed.id)?.source?.kind, 'handoff')
  const recovered = store.history(next.id, 0).find(event => event.name === 'Agent 会话请求已响应')?.data as Record<string, unknown> | undefined
  assert.equal(recovered?.method, 'session/load')
  assert.equal(recovered?.historyUpdates, 1)
  assert.equal(typeof recovered?.dispatchedMs, 'number')
  assert.equal(typeof recovered?.firstStdoutMs, 'number')
  assert.equal(recovered?.firstUpdateMs, recovered?.lastUpdateMs)
  assert.match(String(recovered?.text), /^session\/load · [\d.]+ 秒 · 历史回放 1 条更新 · 最后一条在第 [\d.]+ 秒$/)
})

test('运行中退出后保留排队消息，可在新工作流中显式续接中断会话', { timeout: 15_000 }, async t => {
  const h = await harness()
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  const recoveredWorkflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => {
    await workflow.close()
    await recoveredWorkflow.close()
    store.close()
    await h.cleanup()
  })
  const project = store.saveConfig('projects', { name: '恢复任务', directory: h.project, description: '', testCommand: null })
  const engine = store.saveConfig('engines', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const source = await workflow.dispatch({ requestId: randomUUID(), projectId: project.id, engineId: engine.id, brief: '', goal: 'HOLD_FOR_CANCEL' })
  const deadline = Date.now() + 5000
  while (!store.history(source.id, 0).some(event => event.kind === 'turn' && event.name === 'started') && Date.now() < deadline) await delay(20)
  await workflow.followup(source.id, '待发送的补充', undefined, 'next')
  await workflow.close()

  recoveredWorkflow.recover()
  const interrupted = recoveredWorkflow.requireRun(source.id)
  assert.equal(interrupted.status, 'interrupted')
  assert.equal(interrupted.recovery?.status, 'running')
  assert.deepEqual(interrupted.recovery?.followups.map(item => item.text), ['待发送的补充'])
  const priorSession = interrupted.attempts[0][0].sessionId
  assert.ok(priorSession)

  const next = await recoveredWorkflow.dispatch({ requestId: randomUUID(), projectId: project.id, brief: '', goal: '核对现场后接着做',
    approvalMode: 'manual', continuation: { parentId: interrupted.id, mode: 'resume' } })
  await recoveredWorkflow.waitForCleanup()
  const resumed = recoveredWorkflow.requireRun(next.id)
  assert.equal(resumed.status, 'succeeded', resumed.error)
  assert.equal(resumed.attempts[0][0].sessionId, priorSession)
  assert.equal(resumed.attempts[0][0].contextMode, 'resume')
  const context = resumed.attempts[0][0].promptContext
  assert.equal(context?.preview?.mode, 'resume')
  assert.equal(context?.submitted.mode, 'resume')
  assert.equal(context?.submitted.items.find(item => item.id === 'project:name')?.status, 'inherited')
  assert.doesNotMatch(JSON.stringify(store.history(next.id, 0)), /待发送的补充/)
})

test('本机会话重置后按新截止时间超时，并记录回放进度', { timeout: 15_000 }, async t => {
  const h = await harness()
  const store = new Store(':memory:')
  const { sessionWaitSeconds: defaultSeconds, ...legacyPreferences } = defaultPreferences
  const preferences = preferencesSchema.parse({ ...legacyPreferences, dataDirectory: h.dir })
  assert.equal(defaultSeconds, 60)
  assert.equal(preferences.sessionWaitSeconds, 60)
  const workflow = new Workflow(store, () => preferences, () => '')
  const envKey = 'FRONT_DAY_FIXTURE_RESTORE_STALL'
  const previous = process.env[envKey]
  process.env[envKey] = '1'
  t.after(async () => {
    if (previous === undefined) delete process.env[envKey]
    else process.env[envKey] = previous
    await workflow.close()
    store.close()
    await h.cleanup()
  })
  const project = store.saveConfig('projects', { name: '续改项目', directory: h.project, description: '', testCommand: null })
  const engine = store.saveConfig('engines', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const input = { projectId: project.id, engineId: engine.id, brief: '', goal: '整理需求' }
  const parent = await workflow.dispatch({ ...input, requestId: randomUUID() })
  await workflow.waitForCleanup()
  assert.equal(workflow.requireRun(parent.id).status, 'succeeded')

  preferences.sessionWaitSeconds = 1
  const childId = randomUUID()
  const waiting = Promise.withResolvers<SessionWait>()
  const unsubscribe = store.subscribe(childId, event => {
    if (event.kind !== 'state') return
    const wait = (event.data as RunState).sessionWait
    if (wait) waiting.resolve(wait)
  })
  t.after(unsubscribe)
  const child = await workflow.dispatch({ ...input, requestId: childId, continuation: { parentId: parent.id, mode: 'resume' } })
  const initial = await waiting.promise
  assert.deepEqual(workflow.requireRun(child.id).sessionWait, initial)
  assert.throws(() => workflow.resetSessionWait(child.id, randomUUID()), /会话请求已结束或等待已过期/)
  await delay(250)
  const resetAt = Date.now()
  workflow.resetSessionWait(child.id, initial.requestId)
  const reset = workflow.requireRun(child.id).sessionWait
  assert.equal(reset?.requestId, initial.requestId)
  assert.ok(reset.deadlineAt > initial.deadlineAt && reset.deadlineAt >= resetAt + 1000)
  await workflow.waitForCleanup()
  assert.equal(workflow.requireRun(child.id).error, 'Agent 请求超时 · session/load')
  assert.equal(workflow.requireRun(child.id).sessionWait, null)
  assert.throws(() => workflow.resetSessionWait(child.id, initial.requestId), /会话请求已结束或等待已过期/)
  const events = store.history(child.id, 0)
  assert.equal(events.filter(event => event.name === '等待 Agent 会话响应').length, 1)
  assert.ok(events.some(event => event.name === '收到 Agent 历史回放'))
  const timeout = events.find(event => event.name === 'Agent 会话请求超时')?.data as Record<string, unknown> | undefined
  assert.equal(timeout?.method, 'session/load')
  assert.equal(timeout?.timeoutMs, 1000)
  assert.equal(timeout?.historyUpdates, 1)
  const { dispatchedMs, stdinWrittenMs, firstStdoutMs, firstUpdateMs, lastUpdateMs, elapsedMs } = timeout ?? {}
  assert.ok(typeof dispatchedMs === 'number' && typeof stdinWrittenMs === 'number' && dispatchedMs <= stdinWrittenMs)
  assert.ok(typeof firstStdoutMs === 'number' && typeof firstUpdateMs === 'number' && dispatchedMs <= firstStdoutMs && firstStdoutMs <= firstUpdateMs)
  assert.equal(lastUpdateMs, firstUpdateMs)
  assert.ok(typeof elapsedMs === 'number' && elapsedMs >= 1200 && firstUpdateMs <= elapsedMs)
  assert.ok(!events.some(event => event.kind === 'input' || JSON.stringify(event.data).includes('旧会话回放标记')))
})
