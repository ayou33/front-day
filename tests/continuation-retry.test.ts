import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { conversation } from '../server/conversations.ts'
import { Store } from '../server/storage.ts'
import { Workflow } from '../server/workflow.ts'
import { handoffRetrySource } from '../shared/continuations.ts'
import type { Dispatch, RunState } from '../shared/contracts.ts'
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
  const state = events.findLast(event => event.kind === 'state')?.data as RunState
  assert.equal(state.continuation?.mode, 'handoff')
  assert.equal(conversation(store, failed.id)?.branches.find(branch => branch.id === failed.id)?.source?.kind, 'handoff')
})
