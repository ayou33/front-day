import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Workflow } from '../server/run/workflow.ts'
import { setTaskAttentionResolved, taskAttention } from '../server/run/task-attention.ts'
import { Store } from '../server/storage/index.ts'
import type { Dispatch, Run, RunState } from '../shared/contracts.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { deliveryPath, reviewImageId, taskAttentionPath } from '../shared/task-review.ts'
import { readRoute } from '../src/routes.ts'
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
  assert.deepEqual(taskAttention(store, { projectId: project.id }).map(item => item.reviewItemId), [layout.id, toolbar.id])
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
  assert.throws(() => workflow.review(completed.id, layout.id, {
    revision: workflow.requireRun(completed.id).revision!, status: 'passed',
  }), /在当前续改任务中复验/)
  assert.equal(store.taskDelivery(completed.id)?.items[0].review, undefined)
  workflow.review(fixed.id, layout.id, { revision: fixed.revision!, status: 'passed', evidence: { kind: 'test', stage: 0, attempt: 1 } })
  assert.deepEqual(taskAttention(store, {}), [])
  assert.equal(workflow.requireRun(completed.id).reviewItems?.[0]?.review?.status, 'failed')
  const latest = store.taskDelivery(completed.id)?.items[0]
  assert.equal(latest?.runId, fixed.id)
  assert.equal(latest?.review?.status, 'passed')
  const route = readRoute(deliveryPath(latest!.runId, latest!.id, latest!.review?.evidence))
  assert.equal(route.id, fixed.id)
  assert.equal(route.executionFocus, 'test')
  assert.deepEqual(route.evidence, { stage: 0, attempt: 1, path: undefined })
  assert.equal(store.runPage({ archived: false, limit: 10 }).records[0]?.delivery, '人工验收全部通过')
})

test('任务链只采用同项的有效续改，阶段验证受阻与人工通过独立保留', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const date = '2026-12-10T00:00:00.000Z'
  const item = { id: randomUUID(), text: '核对结果' }
  const stage = { name: '检查', kind: 'agent', engineId: '', engine: null, prompt: '', mode: '', allResources: true,
    resourceIds: [], advance: 'auto', testCommand: null, analyzeTest: false, acceptance: 'changes' } as const
  const root: Run = { id: 'root', title: '交付任务', brief: '', templateName: '',
    project: { id: 'p', name: '项目', directory: process.cwd(), description: '', testCommand: null },
    stages: [{ ...stage, resourceIds: [] }], stageIndex: 0, resources: [], accounts: [], pending: [], status: 'succeeded',
    attempts: [[{ number: 1, status: 'succeeded', startedAt: date, acceptance: { status: 'blocked', message: '文件未能核对' } }]],
    reviewItems: [{ ...item, review: { status: 'failed' } }], createdAt: date, updatedAt: date }
  store.saveRun(root)
  const first: Run = { ...root, id: 'first', stages: [], attempts: [], status: 'failed', reviewItems: [item],
    continuation: { parentId: root.id, parentTitle: root.title, mode: 'handoff', reviewItemId: item.id } }
  store.saveRun(first)
  store.saveRun({ ...first, id: 'parallel', status: 'succeeded', reviewItems: undefined,
    continuation: { parentId: root.id, parentTitle: root.title, mode: 'handoff' } })
  assert.equal(store.taskDelivery(root.id)?.items[0].runId, first.id)
  assert.equal(store.taskDelivery(root.id)?.items[0].review, undefined)
  store.saveRun({ ...first, status: 'stopped' })
  assert.equal(store.taskDelivery(root.id)?.items[0].runId, root.id)
  assert.ok(taskAttention(store, {}).some(item => item.runId === root.id && item.kind === 'review'))
  const retry = { ...first, id: 'retry', status: 'succeeded' as const, reviewItems: [{ ...item, review: { status: 'failed' as const } }] }
  store.saveRun(retry)
  const followup: Run = { ...first, id: 'followup', status: 'succeeded', reviewItems: [{ ...item, review: { status: 'passed' } }],
    continuation: { parentId: retry.id, parentTitle: retry.title, mode: 'handoff', reviewItemId: item.id } }
  store.saveRun(followup)
  assert.equal(store.taskDelivery(root.id)?.items[0].runId, followup.id)
  assert.equal(store.taskDelivery(followup.id)?.rootId, root.id)
  assert.equal(store.taskDelivery(root.id)?.blockers[0].message, '文件未能核对')
  assert.equal(store.runPage({ archived: false, limit: 10 }).records[0]?.delivery, '人工验收全部通过 · 1 个阶段需核对')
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
  assert.equal(first.resolutionRevision, undefined)
  assert.throws(() => setTaskAttentionResolved(store, run.id, first.id, run.revision!, true), /异常事项已变化/)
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

test('手动处理异常待办可撤销，重试产生的新异常重新入列', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const date = '2026-12-11T00:00:00.000Z'
  const project = { id: 'p', name: '项目', directory: process.cwd(), description: '', testCommand: null }
  const run: Run = { id: 'resolved', title: '失败任务', brief: '', templateName: '', project, stages: [], resources: [], accounts: [],
    stageIndex: 0, attempts: [], pending: [], status: 'failed', started: true, createdAt: date, updatedAt: date }
  store.saveRun(run)
  const [first] = taskAttention(store, {})
  const handledRevision = first.resolutionRevision!
  assert.equal(first.kind, 'failed')
  assert.equal(setTaskAttentionResolved(store, run.id, first.id, handledRevision, true), handledRevision)
  assert.deepEqual(taskAttention(store, {}), [])
  assert.equal(store.getRun(run.id)?.status, 'failed')
  assert.equal(store.getRun(run.id)?.revision, handledRevision)

  store.saveRunTitle(run, '重命名异常任务')
  assert.deepEqual(taskAttention(store, { projectId: project.id }), [])
  assert.equal(setTaskAttentionResolved(store, run.id, first.id, run.revision!, true), handledRevision)
  setTaskAttentionResolved(store, run.id, first.id, handledRevision, false)
  assert.equal(taskAttention(store, {})[0]?.title, '重命名异常任务')
  setTaskAttentionResolved(store, run.id, first.id, run.revision!, true)

  run.status = 'queued'
  store.saveRun(run)
  run.status = 'interrupted'
  store.saveRun(run)
  const [again] = taskAttention(store, {})
  assert.equal(again.kind, 'recovery')
  assert.notEqual(again.resolutionRevision, handledRevision)
  assert.throws(() => setTaskAttentionResolved(store, run.id, again.id, handledRevision, true), /异常事项已变化/)
})

test('测试结果和人工验收各自处理并恢复，新尝试的异常单独入列', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const date = '2026-12-11T00:00:00.000Z'
  const stage = { name: '回归测试', kind: 'agent', engineId: '', engine: null, prompt: '', mode: '', allResources: true,
    resourceIds: [], advance: 'auto', testCommand: null, analyzeTest: false, acceptance: 'test' } as const
  const firstCheck = { id: randomUUID(), text: '检查布局', review: { status: 'failed' as const } }
  const secondCheck = { id: randomUUID(), text: '检查标题' }
  const attempt = { number: 1, status: 'succeeded' as const, startedAt: date, test: { code: 1, signal: null, ms: 12 },
    acceptance: { status: 'failed' as const, message: '测试退出码为 1' } }
  const run: Run = { id: 'manual', title: '已结束的任务', brief: '', templateName: '',
    project: { id: 'p', name: '项目', directory: process.cwd(), description: '', testCommand: null },
    stages: [{ ...stage, resourceIds: [] }], stageIndex: 0, resources: [], accounts: [], pending: [], status: 'succeeded',
    attempts: [[attempt]], reviewItems: [firstCheck, secondCheck], createdAt: date, updatedAt: date }
  store.saveRun(run)
  const before = store.getRun(run.id)
  const items = taskAttention(store, {})
  const testFailure = items.find(item => item.evidence?.kind === 'test')!
  const review = items.find(item => item.reviewItemId === firstCheck.id)!
  assert.equal(items.length, 3)
  assert.equal(taskAttentionPath(testFailure), '#/runs/manual?execution=test&stage=0&attempt=1')
  setTaskAttentionResolved(store, run.id, testFailure.id, testFailure.resolutionRevision!, true)
  setTaskAttentionResolved(store, run.id, review.id, review.resolutionRevision!, true)
  assert.deepEqual(taskAttention(store, {}).map(item => item.reviewItemId), [secondCheck.id])
  const handled = taskAttention(store, { resolved: true })
  assert.equal(handled.length, 2)
  assert.deepEqual(store.getRun(run.id), before)

  setTaskAttentionResolved(store, run.id, review.id, review.resolutionRevision!, false)
  assert.deepEqual(taskAttention(store, {}).map(item => item.reviewItemId), [firstCheck.id, secondCheck.id])
  run.status = 'queued'
  store.saveRun(run)
  run.status = 'succeeded'
  run.attempts[0].push({ ...attempt, number: 2 })
  store.saveRun(run)
  const newFailure = taskAttention(store, {}).find(item => item.evidence)!
  assert.equal(newFailure.evidence?.attempt, 2)
  assert.notEqual(newFailure.id, testFailure.id)
  assert.throws(() => setTaskAttentionResolved(store, run.id, testFailure.id, testFailure.resolutionRevision!, true), /异常事项已变化/)
})

test('只有仍在等待的当前执行可从待办结束', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  const date = '2026-12-11T00:00:00.000Z'
  const base: Omit<Run, 'status' | 'id'> = { title: '等待的任务', brief: '', templateName: '',
    project: { id: 'p', name: '项目', directory: process.cwd(), description: '', testCommand: null },
    stages: [], stageIndex: 0, resources: [], accounts: [], pending: [], attempts: [], createdAt: date, updatedAt: date }
  for (const status of ['waiting_approval', 'waiting_input', 'waiting_stage'] as const) {
    const run = { ...base, status, id: status }
    store.saveRun(run)
    const revision = store.getRun(run.id)!.revision!
    assert.throws(() => workflow.stopWaiting(run.id, revision - 1), /等待状态已变化/)
    workflow.stopWaiting(run.id, revision)
    assert.equal(store.getRun(run.id)?.status, 'stopped')
    assert.throws(() => workflow.stopWaiting(run.id, store.getRun(run.id)!.revision!), /等待状态已变化/)
  }
  assert.deepEqual(taskAttention(store, {}), [])
})
