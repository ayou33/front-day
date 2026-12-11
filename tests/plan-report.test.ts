import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import ExcelJS from 'exceljs'
import type { PlanCalendarData, PlanItem, PlanTaskCandidatePage, Run, WorkspaceStatus } from '../shared/contracts.ts'
import { deliveryDates, localPlanDate, planReportDates, scheduledPlanStatus } from '../shared/plans.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { dispatchSchema, planReportSchema } from '../shared/schemas.ts'
import { buildPlanReport } from '../server/plan-report.ts'
import { Workflow } from '../server/run/workflow.ts'
import { Store } from '../server/storage/index.ts'
import { api } from '../server/http/api.ts'
import type { ApiDeps } from '../server/http/api.ts'
import { workspaceContext } from '../server/workspace/context.ts'
import { listWorkspaceTasks, readWorkspaceTask } from '../server/workspace/tasks.ts'

function planRequests(store: Store, workflow: Workflow) {
  const deps = { store: () => store, workflow: () => workflow } as ApiDeps
  return async <T = unknown>(path: string, method: string, value: object = {}): Promise<T> => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(value))]), {
      method, headers: { 'content-type': 'application/json' },
    }) as unknown as IncomingMessage
    let result: T | undefined
    const res = { writeHead() {}, end(body: string) { result = JSON.parse(body) } } as unknown as ServerResponse
    const url = new URL(path, 'http://localhost')
    await api(deps, req, res, url, url.pathname.split('/').filter(Boolean))
    return result!
  }
}

test('总结范围支持本周截至今天、上周和所选月份', () => {
  assert.deepEqual(planReportDates('week', '2026-01-02', '2025-12'), { startDate: '2025-12-29', endDate: '2026-01-02' })
  assert.deepEqual(planReportDates('previous-week', '2026-01-02', '2025-12'), { startDate: '2025-12-22', endDate: '2025-12-28' })
  assert.deepEqual(planReportDates('month', '2026-01-02', '2024-02'), { startDate: '2024-02-01', endDate: '2024-02-29' })
})

test('月历写回任务和迭代的计划属性，延期说明和混合排序可回读', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: '计划项目', directory: process.cwd(), description: '', testCommand: null })
  const today = localPlanDate()
  const tomorrow = deliveryDates(today).tomorrow
  const dates = { startDate: today, endDate: tomorrow }
  const iteration = store.saveIteration({ projectId: project.id, name: '旧迭代', description: '迭代内容', schedule: { ...dates, status: 'planned' } })
  const task = await workflow.dispatch(dispatchSchema.parse({
    requestId: randomUUID(), projectId: project.id, iterationId: null, engineId: 'codex-default', dueDate: tomorrow, goal: '原任务', start: false,
  }))
  const iterationTask = await workflow.dispatch(dispatchSchema.parse({
    requestId: randomUUID(), projectId: project.id, iterationId: iteration.id, engineId: 'codex-default', goal: '迭代任务', start: false,
  }))
  const historyEntry = (id: string) => store.runPage({ archived: false, limit: 10 }).records.find(group => group.source.id === id)
  assert.equal(historyEntry(task.id)?.planStatus, 'planned')
  assert.equal(historyEntry(iterationTask.id)?.planStatus, 'planned')
  assert.deepEqual(store.scheduledTaskBrief(), [{ projectId: project.id, endDate: tomorrow, status: 'planned' }])
  const request = planRequests(store, workflow)
  await request(`/api/plans/iterations/${iteration.id}`, 'PATCH', {
    name: '更名迭代', endDate: tomorrow, status: 'in-progress', postponementNote: '等待评审',
  })
  const updatedIteration = store.getConfig('iterations', iteration.id)!
  assert.equal(updatedIteration.name, '更名迭代')
  assert.equal(updatedIteration.description, '迭代内容')
  assert.equal(updatedIteration.schedule?.postponementNote, '等待评审')
  assert.equal(historyEntry(iterationTask.id)?.planStatus, 'in-progress')
  assert.equal(historyEntry(iterationTask.id)?.runs[0].status, 'saved')
  await request(`/api/plans/tasks/${task.id}`, 'PATCH', {
    startDate: today, name: '更名任务', status: 'done', postponementNote: '完成前补充验证',
  })
  const updated = workflow.requireRun(task.id)
  assert.equal(updated.title, '更名任务')
  assert.equal(updated.status, 'saved')
  assert.equal(updated.dueDate, tomorrow)
  assert.equal(updated.taskPlan?.postponementNote, '完成前补充验证')
  const scheduled = store.scheduledTasks({ startDate: today, endDate: today })[0]
  assert.equal(scheduledPlanStatus(scheduled), 'done')
  assert.deepEqual(store.scheduledTaskBrief(), [])
  assert.equal(scheduled.complete, false)
  assert.equal(historyEntry(task.id)?.planStatus, 'done')
  assert.equal(historyEntry(task.id)?.runs[0].status, 'saved')
  assert.equal(store.recentRunGroups(project.id, iteration.id, 5)[0]?.planStatus, 'in-progress')
  const manual = store.saveConfig('plan-items', { ...dates, name: '独立计划', status: 'in-progress', notes: '', postponementNote: '等待材料' })
  const second = store.saveConfig('plan-items', { startDate: today, endDate: today, name: '仅当天', status: 'planned', notes: '' })
  const marks = [{ label: '标记', style: 'border' as const, color: '#ffffff' }]
  store.saveConfig('plan-day-marks', { marks }, today)
  store.saveConfig('plan-day-marks', { marks }, tomorrow)
  const order = [`task:${task.id}`, manual.id, `iteration:${iteration.id}`, second.id]
  await request('/api/plans/order', 'POST', { date: today, ids: order })
  assert.deepEqual(store.calendarPlanOrder(dates)[today], order)
  assert.throws(() => store.saveCalendarPlanOrder(tomorrow, order), /日期已变化/)
  const view = await request<PlanCalendarData>(`/api/plans/calendar?startDate=${tomorrow}&endDate=${tomorrow}`, 'GET')
  assert.deepEqual(view.items.map(item => item.id), [manual.id])
  assert.deepEqual(view.iterations.map(item => item.id), [iteration.id])
  assert.deepEqual(view.tasks.map(item => item.rootId), [task.id])
  assert.deepEqual(view.marks.map(item => item.id), [tomorrow])
  assert.deepEqual(view.order[today], order)

  const legacy = await request<PlanItem[]>('/api/config/plan-items/reorder', 'POST', [second.id, manual.id])
  assert.deepEqual(legacy.map(item => [item.id, item.order]), [[second.id, 0], [manual.id, 1]])
  assert.deepEqual(store.calendarPlanOrder(dates)[today], [`task:${task.id}`, second.id, `iteration:${iteration.id}`, manual.id])
  const patched = await request<PlanItem>(`/api/config/plan-items/${second.id}`, 'PATCH', { order: 2 })
  assert.equal(patched.order, 2)
  const partial = await request<{ ids: string[] }>('/api/plans/order', 'POST', { date: today, ids: [manual.id, `task:${task.id}`] })
  assert.deepEqual(partial.ids, [manual.id, `task:${task.id}`, `iteration:${iteration.id}`, second.id])
})

test('月历首次关联只写回未排期的直属任务或迭代，并拒绝覆盖', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: '排期项目', directory: process.cwd(), description: '', testCommand: null })
  const other = store.saveConfig('projects', { ...project, name: '其他项目' })
  const iteration = store.saveIteration({ projectId: project.id, name: '尚未排期的迭代', description: '保留说明' })
  const archived = store.saveIteration({ projectId: project.id, name: '归档迭代', description: '' })
  store.changeIteration(archived.id, 'archive')
  const today = localPlanDate()
  const tomorrow = deliveryDates(today).tomorrow
  const dates = { startDate: '2000-01-01', endDate: '2000-01-02' }
  const input = { projectId: project.id, iterationId: null, engineId: 'codex-default', start: false } as const
  const create = (goal: string, overrides: object = {}) => workflow.dispatch(dispatchSchema.parse({
    ...input, ...overrides, goal, requestId: randomUUID(),
  }))
  const task = await create('待排期的项目任务')
  const iterationTask = await create('待排期的迭代任务', { iterationId: iteration.id })
  await create('已排期任务', { dueDate: tomorrow })
  await create('其他项目任务', { projectId: other.id })
  const archivedTask = await create('已归档任务')
  store.writeRun({ ...archivedTask, archivedAt: archivedTask.updatedAt })
  const continuation = { ...task, id: randomUUID(), title: '续改任务', continuation: { parentId: task.id, parentTitle: task.title, mode: 'handoff' as const } }
  store.writeRun(continuation)

  const request = planRequests(store, workflow)
  const candidates = `/api/plans/task-candidates?projectId=${project.id}`
  assert.deepEqual((await request<PlanTaskCandidatePage>(candidates, 'GET')).items.map(item => item.id), [task.id])
  for (let index = 0; index < 20; index++) await create(`普通草稿 ${index}`)
  const first = await request<PlanTaskCandidatePage>(candidates, 'GET')
  assert.equal(first.items.length, 20)
  assert.ok(first.next)
  const next = await request<PlanTaskCandidatePage>(`${candidates}&cursor=${encodeURIComponent(first.next)}`, 'GET')
  assert.equal(next.items.length, 1)
  assert.equal(new Set([...first.items, ...next.items].map(item => item.id)).size, 21)
  const matching = `${candidates}&query=${encodeURIComponent('待排期')}`
  assert.deepEqual((await request<PlanTaskCandidatePage>(matching, 'GET')).items, [{ id: task.id, title: task.title }])

  const schedule = { ...dates, projectId: project.id, status: 'in-progress', notes: '月历添加的备注' }
  await assert.rejects(request(`/api/plans/tasks/${iterationTask.id}`, 'POST', schedule), /原始会话/)
  await assert.rejects(request(`/api/plans/tasks/${continuation.id}`, 'POST', schedule), /原始会话/)
  await assert.rejects(request(`/api/plans/tasks/${task.id}`, 'POST', { ...schedule, projectId: other.id }), /所属项目/)
  await assert.rejects(request(`/api/plans/iterations/${archived.id}`, 'POST', schedule), /归档迭代/)
  await assert.rejects(request(`/api/plans/iterations/${iteration.id}`, 'POST', { ...schedule, startDate: today }), /早于开始日期/)
  await request(`/api/plans/tasks/${task.id}`, 'POST', schedule)
  await request(`/api/plans/iterations/${iteration.id}`, 'POST', schedule)
  for (const path of [`/api/plans/tasks/${task.id}`, `/api/plans/iterations/${iteration.id}`]) {
    await assert.rejects(request(path, 'POST', { ...schedule, endDate: tomorrow }), /已有排期/)
  }
  const { projectId: _projectId, ...expectedSchedule } = schedule
  assert.deepEqual(store.getConfig('iterations', iteration.id)?.schedule, expectedSchedule)
  assert.equal(store.getConfig('iterations', iteration.id)?.description, '保留说明')
  assert.deepEqual(store.getRun(task.id)?.taskPlan, { startDate: dates.startDate, status: schedule.status, notes: schedule.notes })
  assert.equal(store.getRun(task.id)?.status, 'saved')
  assert.equal(store.getRun(task.id)?.dueDate, dates.endDate)
  assert.equal(store.getRun(task.id)?.title, task.title)
  assert.equal(store.getRun(continuation.id)?.dueDate, undefined)
  assert.deepEqual((await request<PlanTaskCandidatePage>(matching, 'GET')).items, [])
  const calendar = store.calendar(dates)
  assert.deepEqual(calendar.items, [])
  assert.deepEqual(calendar.tasks.map(item => item.rootId), [task.id])
  assert.deepEqual(calendar.iterations.map(item => item.id), [iteration.id])

  const manual = await request<PlanItem>('/api/config/plan-items', 'POST', { ...dates, name: '历史独立计划', status: 'done' })
  const manualPath = `/api/config/plan-items/${manual.id}`
  const moved = await request<PlanItem>(manualPath, 'PATCH', { startDate: '1999-12-31' })
  assert.equal(moved.startDate, '1999-12-31')
  const edited = await request<PlanItem>(manualPath, 'PUT', { ...moved, endDate: dates.startDate })
  assert.equal(edited.endDate, dates.startDate)
  await assert.rejects(request(manualPath, 'PATCH', { endDate: '1999-12-30' }), /早于开始日期/)
})

test('报告以截止日前的复验为准，月历和 MCP 读取当前且已授权的交付结果', async t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = store.saveConfig('projects', { name: '样例', directory: process.cwd(), description: '', testCommand: null })
  const context = await workspaceContext(store, project.id, project.directory)
  const wednesday = new Date('2026-02-04T12:00:00').toISOString()
  const thursday = new Date('2026-02-05T12:00:00').toISOString()
  const item = { id: randomUUID(), text: '复验布局' }
  const root: Run = { id: 'review-root', title: '本周交付', project, dueDate: '2026-02-04', stageIndex: 0, templateName: '',
    stages: [], attempts: [], pending: [], resources: [], accounts: [], brief: '', status: 'succeeded',
    reviewItems: [{ ...item, review: { status: 'failed' } }], createdAt: wednesday, updatedAt: wednesday }
  const write = (run: Run, at: string) => {
    const event = store.writeRun(run)
    store.db.prepare("UPDATE run_events SET json = json_set(json, '$.at', ?) WHERE seq = ?").run(at, event.seq)
  }
  write(root, wednesday)
  const continuation = { parentId: root.id, parentTitle: root.title, mode: 'handoff', reviewItemId: item.id } as const
  const hidden = { ...root, id: 'other-workspace', project: { ...project, directory: `${project.directory}/other-worktree` },
    continuation, reviewItems: [{ ...item, review: { status: 'passed' as const } }] }
  write(hidden, wednesday)
  const scoped = readWorkspaceTask(store, context, root.id, 'http://127.0.0.1:4317')
  assert.equal(scoped.delivery?.remaining, 1)
  assert.equal(scoped.nextStep.action, 'review_acceptance')
  assert.equal(scoped.nextStep.href, `http://127.0.0.1:4317/#/runs/${root.id}?review=${item.id}`)
  assert.doesNotMatch(JSON.stringify(scoped), /other-workspace/)
  assert.throws(() => readWorkspaceTask(store, context, hidden.id), /没有可读取/)
  write({ ...hidden, archivedAt: wednesday }, wednesday)

  const fix = { ...root, id: 'visible-fix', continuation, reviewItems: [item] }
  const dates = { startDate: '2026-02-04', endDate: '2026-02-04' }
  write(fix, wednesday)
  assert.equal(store.scheduledTasks(dates)[0].complete, false)
  assert.equal(store.runPage({ archived: false, limit: 5 }).records[0]?.planStatus, 'in-progress')
  assert.equal(listWorkspaceTasks(store, context, undefined, 5).tasks[0].delivery?.remaining, 1)
  write({ ...fix, updatedAt: thursday, reviewItems: [{ ...item, review: { status: 'passed' } }] }, thursday)
  assert.equal(store.scheduledTasks(dates)[0].complete, true)
  assert.equal(store.runPage({ archived: false, limit: 5 }).records[0]?.planStatus, 'done')
  assert.equal(readWorkspaceTask(store, context, root.id).delivery?.remaining, 0)
  const template = '{{completed}}\n\n## 阻塞\n{{ongoing}}'
  const atWednesday = await buildPlanReport(store, planReportSchema.parse({ ...dates, template }), 'http://localhost')
  assert.match(atWednesday.markdown, /## 阻塞[\s\S]+本周交付.*1 项待处理/)
  assert.doesNotMatch(atWednesday.markdown, /人工验收全部通过/)
  const atThursday = await buildPlanReport(store, planReportSchema.parse({ ...dates, endDate: '2026-02-05', template }), 'http://localhost')
  assert.match(atThursday.markdown, /本周交付.*人工验收全部通过/)
})

test('交付快捷日期按日历周五和从明天起的五个工作日计算', () => {
  assert.deepEqual(deliveryDates('2026-12-04'), {
    today: '2026-12-04', tomorrow: '2026-12-05', friday: '2026-12-04', fifthWorkday: '2026-12-11',
  })
  assert.deepEqual(deliveryDates('2026-12-06'), {
    today: '2026-12-06', tomorrow: '2026-12-07', friday: '2026-12-04', fifthWorkday: '2026-12-11',
  })
})

test('仅归属项目的待开始任务可保存、保留和清空交付日期', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => 'http://127.0.0.1:4317')
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: '报名项目', directory: process.cwd(), description: '', testCommand: null })
  const iteration = store.saveIteration({ projectId: project.id, name: '当前迭代', description: '' })
  const input = { requestId: randomUUID(), projectId: project.id, workspaceDirectory: project.directory, iterationId: null,
    engineId: 'codex-default', goal: '项目直属交付', start: false }
  const today = localPlanDate()
  const tomorrow = deliveryDates(today).tomorrow
  const range = { startDate: today, endDate: tomorrow }
  const run = await workflow.dispatch(dispatchSchema.parse({ ...input, dueDate: tomorrow }))
  assert.equal(run.iteration, undefined)
  assert.equal(store.scheduledTasks(range)[0].dueDate, tomorrow)
  await workflow.update(run.id, dispatchSchema.parse(input))
  assert.equal(store.getRun(run.id)?.dueDate, tomorrow)
  await workflow.update(run.id, dispatchSchema.parse({ ...input, dueDate: null }))
  assert.equal(store.getRun(run.id)?.dueDate, undefined)
  assert.equal(store.runPage({ archived: false, limit: 10 }).records.find(group => group.source.id === run.id)?.planStatus, undefined)
  const iterationTask = await workflow.dispatch(dispatchSchema.parse({ ...input, requestId: randomUUID(), iterationId: iteration.id, dueDate: tomorrow }))
  assert.equal(iterationTask.dueDate, undefined)
  assert.deepEqual(store.scheduledTasks(range), [])
})

test('任务表单和月历共享日期校验，日期变更保留排期元数据', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: '排期项目', directory: process.cwd(), description: '', testCommand: null })
  const input = { requestId: randomUUID(), projectId: project.id, engineId: 'codex-default', goal: '安排验证', start: false }
  const today = localPlanDate()
  const tomorrow = deliveryDates(today).tomorrow
  const run = await workflow.dispatch(dispatchSchema.parse({ ...input, planStartDate: tomorrow, dueDate: tomorrow }))
  workflow.updateTaskPlan(run.id, { notes: '待测试', status: 'planned' })
  await assert.rejects(workflow.update(run.id, dispatchSchema.parse({ ...input, dueDate: today })), /结束日期不能早于开始日期/)
  assert.throws(() => workflow.updateTaskPlan(run.id, { endDate: today }), /结束日期不能早于开始日期/)
  assert.deepEqual(store.getRun(run.id)?.taskPlan, { startDate: tomorrow, notes: '待测试', status: 'planned' })
  await workflow.update(run.id, dispatchSchema.parse({ ...input, planStartDate: today, dueDate: today }))
  assert.equal(store.scheduledTasks({ startDate: today, endDate: today })[0]?.plan?.startDate, today)
  assert.equal(store.getRun(run.id)?.taskPlan?.notes, '待测试')
  const oldDate = '2000-01-01'
  const historicalInput = { ...input, requestId: randomUUID(), planStartDate: oldDate, dueDate: oldDate }
  const historical = await workflow.dispatch(dispatchSchema.parse(historicalInput))
  assert.equal(historical.dueDate, oldDate)
  await workflow.update(historical.id, dispatchSchema.parse({ ...historicalInput, planStartDate: '1999-12-31' }))
  const moved = workflow.updateTaskPlan(historical.id, { endDate: '2000-01-02' })
  assert.equal(moved.dueDate, '2000-01-02')
  assert.equal(moved.taskPlan?.startDate, '1999-12-31')
})

test('工作台状态读取失败的模块不会阻断其他模块', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close() })
  t.mock.method(store, 'scheduledTaskBrief', () => { throw new Error('排期查询失败') })
  t.mock.method(console, 'error', () => {})
  const deps = { store: () => store, workflow: () => workflow, preferences: () => defaultPreferences } as ApiDeps
  const req = { method: 'GET' } as IncomingMessage
  let response: WorkspaceStatus | undefined
  const res = { writeHead(status: number) { assert.equal(status, 200) }, end(body: string) { response = JSON.parse(body) } } as unknown as ServerResponse
  await api(deps, req, res, new URL('http://localhost/api/workspace-status'), ['api', 'workspace-status'])
  assert.deepEqual(response?.activity, { data: false })
  assert.deepEqual(response?.experiences, { data: 0 })
  assert.match(response?.plans.error ?? '', /暂时无法刷新/)
})

test('按日期汇总相交迭代及关联会话，保留跨周进展和确定的验收结果', async t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = store.saveConfig('projects', { name: '报名项目', directory: process.cwd(), description: '', testCommand: null })
  const iteration = store.saveIteration({ projectId: project.id, name: '跨周迭代', description: '',
    schedule: { startDate: '2026-03-01', endDate: '2026-03-13', status: 'in-progress' } })
  const unplanned = store.saveIteration({ projectId: project.id, name: '无排期迭代', description: '' })
  const stage = { ...store.getConfig('templates', 'requirements-brief')!.stages[0], engine: null }
  const before = new Date('2026-03-06T12:00:00').toISOString()
  const during = new Date('2026-03-10T12:00:00').toISOString()
  const after = new Date('2026-03-14T12:00:00').toISOString()
  const write = (id: string, title: string, overrides: Partial<Run> = {}) => {
    const run: Run = { id, title, brief: '', goal: title, project, iteration, templateName: '', stages: [stage], status: 'succeeded',
      stageIndex: 0, attempts: [[{ number: 1, status: 'succeeded', startedAt: before, endedAt: during,
        test: { code: 0, signal: null, ms: 50 }, acceptance: { status: 'passed', message: '' } }]], pending: [], resources: [], accounts: [],
      createdAt: before, updatedAt: during, ...overrides }
    store.writeRun(run)
    return run
  }
  write('root', '报名规则', { dueDate: '2026-03-10' })
  write('follow-up', '处理剩余边界', { createdAt: during, continuation: { parentId: 'root', mode: 'handoff', parentTitle: '报名规则' } })
  write('old', '上周已完成', { updatedAt: before, attempts: [[{ number: 1, status: 'succeeded', startedAt: before, endedAt: before }]] })
  write('without-schedule', '独立草稿', { iteration: unplanned })
  write('archived', '归档任务', { archivedAt: during })
  write('project-task', '项目直属交付', { iteration: undefined, dueDate: '2026-03-11' })
  write('overlapping', '跨区间直属任务', { iteration: undefined, status: 'running', dueDate: '2026-03-14',
    taskPlan: { startDate: '2026-03-11' }, attempts: [[{ number: 1, status: 'running', startedAt: during }]] })
  write('outside', '区间外直属任务', { iteration: undefined, status: 'running', dueDate: '2026-03-14', taskPlan: { startDate: '2026-03-12' } })
  write('after-deadline', '截止后才创建', { iteration: undefined, createdAt: after, updatedAt: after, dueDate: '2026-03-14',
    taskPlan: { startDate: '2026-03-11' } })
  write('ongoing', '等待接口确认', { status: 'waiting_input', attempts: [[{ number: 1, status: 'running', startedAt: before }]] })
  const later = write('later', '下周完成的事项', { updatedAt: after,
    attempts: [[{ number: 1, status: 'succeeded', startedAt: before, endedAt: after }]] })
  store.db.prepare('INSERT INTO run_events (run_id, json) VALUES (?, ?)').run(later.id, JSON.stringify({
    at: during, kind: 'state', data: { status: 'running' },
  }))

  const input = planReportSchema.parse({ startDate: '2026-03-09', endDate: '2026-03-11' })
  assert.deepEqual(Object.fromEntries(store.scheduledTasks(input).map(({ runId, dueDate }) => [runId, dueDate])), {
    'project-task': '2026-03-11', overlapping: '2026-03-14', 'after-deadline': '2026-03-14',
  })
  const origin = 'http://127.0.0.1:4317'
  const report = await buildPlanReport(store, input, origin)
  assert.match(report.markdown, /报名项目 \/ 跨周迭代/)
  assert.match(report.markdown, /已完成事项及验证结果[\s\S]*报名规则\].*follow-up\).*验收通过.*测试退出码 0/)
  assert.equal(report.markdown.split('报名规则').length, 2)
  assert.match(report.markdown, /项目直属交付\].*2026-03-11 交付/)
  const ongoing = report.markdown.split('## 进行中与阻塞事项')[1].split('## 下一步')[0]
  assert.match(ongoing, /等待接口确认/)
  assert.match(ongoing, /下周完成的事项/)
  assert.match(ongoing, /跨区间直属任务.*2026-03-14 交付/)
  assert.doesNotMatch(report.markdown, /上周已完成|独立草稿|归档任务|区间外直属任务|截止后才创建/)
  assert.equal(report.format, 'xlsx')
  assert.match(report.filename, /\.xlsx$/)
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(Uint8Array.from(Buffer.from(report.workbook, 'base64')).buffer)
  assert.equal(workbook.getWorksheet('任务总结')?.getCell('B5').value?.valueOf(), new Date('2026-03-09T00:00:00Z').valueOf())
  assert.equal(workbook.getWorksheet('任务总结')?.getCell('C8').value, 2)
  const taskSheet = workbook.getWorksheet('任务明细')!
  assert.ok(taskSheet.getColumn(2).values.some(value => value && typeof value === 'object' && 'hyperlink' in value && value.hyperlink.endsWith('/project-task')))

  const custom = await buildPlanReport(store, { ...input, template: '# 周报\n\n{{completed}}', executorId: 'unavailable' }, origin)
  assert.match(custom.markdown, /^# 周报\n\n- \[报名规则\]/)
  assert.equal(custom.format, 'markdown')
  assert.ok(custom.warning)
  const userTemplate = new ExcelJS.Workbook()
  const userSheet = userTemplate.addWorksheet('周报')
  userSheet.getCell('A1').value = '{{range}}'
  userSheet.getCell('A2').value = '{{completed}}'
  userSheet.getCell('A2').font = { bold: true }
  const workbookTemplate = Buffer.from(await userTemplate.xlsx.writeBuffer()).toString('base64')
  const customXlsx = await buildPlanReport(store, planReportSchema.parse({ ...input, workbookTemplate }), origin)
  assert.equal(customXlsx.format, 'xlsx')
  const reopened = new ExcelJS.Workbook()
  await reopened.xlsx.load(Uint8Array.from(Buffer.from(customXlsx.workbook, 'base64')).buffer)
  const week = reopened.getWorksheet('周报')!
  assert.equal(week.getCell('A1').value, '2026-03-09 至 2026-03-11')
  assert.match(String(week.getCell('A2').value), /报名规则.*验收通过/)
  assert.equal(week.getCell('A2').font.bold, true)
  await assert.rejects(() => buildPlanReport(store, { ...input, template: '没有占位符' }, origin), /内容占位符/)
  assert.match((await buildPlanReport(store, { ...input, iterationId: unplanned.id }, origin)).markdown, /本期没有迭代排期/)

  const model = store.saveModelApi({ provider: 'openai', model: 'fixture-model' }, 'fixture-key')
  const requests: { input: string; instructions: string }[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)))
    return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '按项目生成的摘要' }] }] })
  })
  const summaryPrompt = '按项目归纳成果，突出等待接口确认的阻塞。'
  const withSummary = await buildPlanReport(store, { ...input, executorId: model.id, summaryPrompt }, origin)
  assert.match(withSummary.markdown, /按项目生成的摘要/)
  assert.match(withSummary.markdown, /验收通过.*测试退出码 0/)
  assert.equal(JSON.parse(requests[0].input).summaryPrompt, summaryPrompt)
  assert.match(requests[0].instructions, /只根据所给事实归纳/)
  await buildPlanReport(store, { ...input, summaryPrompt }, origin)
  assert.equal(requests.length, 1)
})
