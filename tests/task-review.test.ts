import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Workflow } from '../server/run/workflow.ts'
import { taskAttention } from '../server/run/task-attention.ts'
import { Store } from '../server/storage/index.ts'
import type { Dispatch, Run, RunState } from '../shared/contracts.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { reviewImageId, taskAttentionPath } from '../shared/task-review.ts'
import { taskNotificationPath } from '../shared/task-notifications.ts'
import { harness } from './support.ts'

const screenshot = { mimeType: 'image/png',
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jq2kAAAAASUVORK5CYII=' } as const

test('用户验收贯穿草稿、提示词、证据和指定项续改，待办跟随当前处理任务', async t => {
  const h = await harness()
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close(); await h.cleanup() })
  const project = store.saveConfig('projects', { name: '验收', directory: h.project, description: '',
    testCommand: { program: process.execPath, args: ['-e', 'process.exit(0)'] } })
  const engine = store.saveConfig('engines', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const layout = { id: randomUUID(), text: '核对窄屏按钮位置' }
  const toolbar = { id: randomUUID(), text: '工具栏保持高度' }
  const input: Dispatch = { requestId: randomUUID(), projectId: project.id, engineId: engine.id, brief: '', goal: '优化卡片', start: false, acceptance: 'test' }
  const saved = await workflow.dispatch({ ...input, reviewItems: [layout] })
  const updated = await workflow.update(saved.id, { ...input, reviewItems: [layout, toolbar] })
  assert.deepEqual(updated.reviewItems, [layout, toolbar])
  assert.deepEqual(taskAttention(store, {}), [])
  await workflow.start(updated.id, updated.revision)
  await workflow.waitForCleanup()
  const completed = workflow.requireRun(updated.id)
  assert.equal(completed.status, 'succeeded', completed.error)
  assert.match(JSON.stringify(store.history(completed.id, 0).filter(event => event.kind === 'input')), /核对窄屏按钮位置/)
  assert.equal(taskAttention(store, { projectId: project.id })[0]?.detail, '2 项待确认或未通过')
  const notice = store.listTaskNotices().find(notice => notice.runId === completed.id)!
  assert.equal(taskNotificationPath(notice), `/#/runs/${completed.id}?review=1`)

  const rejected = () => workflow.review(completed.id, layout.id, {
    revision: completed.revision!, status: 'failed', note: '操作按钮右移',
    evidence: { kind: 'test', stage: 0, attempt: 1 }, screenshot,
  })
  assert.throws(() => workflow.review(completed.id, layout.id, { revision: completed.revision!, status: 'failed',
    evidence: { kind: 'files', stage: 0, attempt: 1, path: 'not-recorded.ts' } }), /找不到该次尝试/)
  rejected()
  assert.throws(rejected, /任务已变更/)
  const reviewed = workflow.requireRun(completed.id)
  assert.deepEqual(reviewed.reviewItems?.[0]?.review, { status: 'failed', note: '操作按钮右移',
    evidence: { kind: 'test', stage: 0, attempt: 1 }, screenshot: true })
  assert.equal(store.goalImage(completed.id, reviewImageId(layout.id)).mimeType, 'image/png')
  const state = store.history(completed.id, 0).findLast(event => event.kind === 'state')?.data as RunState
  assert.deepEqual(state.reviewItems, reviewed.reviewItems)
  workflow.review(reviewed.id, toolbar.id, { revision: reviewed.revision!, status: 'passed' })

  const continuation = { parentId: completed.id, mode: 'handoff', reviewItemId: layout.id } as const
  const draft = await workflow.dispatch({ ...input, requestId: randomUUID(), continuation })
  assert.equal(draft.goalImages, undefined)
  assert.equal(taskAttention(store, {})[0]?.runId, completed.id)
  const child = await workflow.dispatch({ ...input, requestId: randomUUID(), start: true,
    continuation: { ...continuation, includeReviewScreenshot: true } })
  await workflow.waitForCleanup()
  const fixed = workflow.requireRun(child.id)
  assert.equal(fixed.status, 'succeeded', fixed.error)
  assert.deepEqual(fixed.reviewItems, [layout])
  assert.equal(fixed.goalImages?.length, 1)
  assert.equal(store.goalImage(fixed.id, fixed.goalImages![0].id).bytes.toString('base64'), screenshot.data)
  await assert.rejects(workflow.start(draft.id), /已有续改任务/)
  assert.deepEqual(taskAttention(store, {}).map(item => item.runId), [fixed.id])
  workflow.review(fixed.id, layout.id, { revision: fixed.revision!, status: 'passed' })
  assert.deepEqual(taskAttention(store, {}), [])
  assert.equal(workflow.requireRun(completed.id).reviewItems?.[0]?.review?.status, 'failed')
})

test('待办依据当前阻塞状态，审批和中断链接定向，归档后移出', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = { id: 'p', name: '项目', directory: process.cwd(), description: '', testCommand: null }
  const date = '2026-12-10T00:00:00.000Z'
  const run: Run = { id: 'blocked', title: '待审批任务', brief: '', templateName: '', project, stages: [], resources: [], accounts: [],
    stageIndex: 0, attempts: [], pending: [{ id: 'approval-id', type: 'approval', title: '写入确认', detail: '' }],
    status: 'waiting_approval', createdAt: date, updatedAt: date }
  store.saveRun(run)
  const first = taskAttention(store, {})[0]
  assert.equal(first.kind, 'approval')
  assert.equal(taskAttentionPath(first), '#/runs/blocked?interaction=approval-id')
  store.listTaskNotices()
  assert.deepEqual(taskAttention(store, {}), [first])
  store.saveRun({ ...run, status: 'running', pending: [] })
  assert.deepEqual(taskAttention(store, {}), [])
  const interrupted = { ...run, status: 'interrupted' as const, pending: [] }
  store.saveRun(interrupted)
  assert.equal(taskAttentionPath(taskAttention(store, {})[0]), '#/runs/blocked?recover=1')
  store.saveConversationArchive([interrupted], date)
  assert.deepEqual(taskAttention(store, {}), [])
})
