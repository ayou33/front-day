import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Iteration, Project } from '../shared/contracts.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { Workflow } from '../server/run/workflow.ts'
import { Store } from '../server/storage/index.ts'
import { landingProjectId, projectDeadlineLabel, projectOverview } from '../src/catalog/project-overview.ts'

const project = (id: string, archivedAt?: string): Project =>
  ({ id, name: id, archivedAt, directory: '.', description: '', testCommand: null })
const iteration = (id: string, projectId: string, endDate: string, fields: Partial<Iteration> = {}): Iteration =>
  ({ id, name: id, projectId, description: '', schedule: { startDate: endDate, endDate, status: 'planned' }, ...fields })

test('项目入口只在恰有一个未归档项目时默认打开其详情，显式链接保留原项目', () => {
  const archived = project('archived', '2026-12-02T00:00:00Z')
  assert.equal(landingProjectId([], ''), '')
  assert.equal(landingProjectId([archived], ''), '')
  assert.equal(landingProjectId([project('one'), archived], ''), 'one')
  assert.equal(landingProjectId([project('one'), project('two')], ''), '')
  assert.equal(landingProjectId([project('one'), archived], 'archived'), 'archived')
})

test('项目总览按最早未完成的迭代或项目任务截止日期排序', () => {
  const archivedAt = '2026-12-01T00:00:00Z'
  const rows = projectOverview([project('no-date'), project('iteration'), project('task'), project('archived', archivedAt)], [
    iteration('active', 'iteration', '2026-12-22', { active: true }),
    iteration('upcoming', 'iteration', '2026-12-18'),
    iteration('archived', 'iteration', '2026-12-01', { archivedAt }),
    iteration('completed', 'no-date', '2026-12-01', { schedule: { startDate: '2026-12-01', endDate: '2026-12-01', status: 'done' } }),
  ], [
    { projectId: 'task', endDate: '2026-12-15', status: 'in-progress' },
    { projectId: 'task', endDate: '2026-12-21', status: 'planned' },
    { projectId: 'iteration', endDate: '2026-12-05', status: 'done' },
    { projectId: 'archived', endDate: '2026-12-03', status: 'planned' },
  ], [{ projectId: 'task' }, { projectId: 'task' }, { projectId: 'archived' }])
  assert.deepEqual(rows.map(({ project, iteration, deadline, pending }) => [project.id, iteration?.id, deadline?.endDate, pending]), [
    ['task', undefined, '2026-12-15', 2],
    ['iteration', 'active', '2026-12-18', 0],
    ['no-date', undefined, undefined, 0],
  ])
})

test('区分逾期天数、今天、明天和具体日期，沿用月历的逾期口径', () => {
  const today = '2027-01-01'
  assert.deepEqual(projectDeadlineLabel({ endDate: '2026-12-29', status: 'in-progress' }, today),
    { priority: 'overdue', label: '逾期+3' })
  assert.deepEqual(projectDeadlineLabel({ endDate: today, status: 'planned' }, today),
    { priority: 'today', label: '今日' })
  assert.deepEqual(projectDeadlineLabel({ endDate: '2027-01-02', status: 'planned' }, today),
    { priority: 'tomorrow', label: '明日' })
  assert.deepEqual(projectDeadlineLabel({ endDate: '2026-12-31', status: 'planned' }, today),
    { priority: 'date', label: '2026-12-31' })
  assert.deepEqual(projectDeadlineLabel({ endDate: '2026-12-31', status: 'done' }, today),
    { priority: 'done', label: '已完成' })
})

test('批量读取多项目活动，支持每个项目独立限额，查询口径和项目详情相同', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close() })
  const projects = Array.from({ length: 30 }, (_, index) => store.saveConfig('projects', {
    name: `项目 ${index}`, directory: process.cwd(), description: '', testCommand: null,
  }))
  const [first, second, archived, empty] = projects
  const stage = store.saveIteration({ projectId: first.id, name: '迭代', description: '' })
  const archivedStage = store.saveIteration({ projectId: first.id, name: '旧迭代', description: '' })
  async function saveRun(projectId: string, title: string, date: number, options: { iterationId?: string; parentId?: string; archived?: true; saved?: true } = {}) {
    const run = await workflow.dispatch({ requestId: randomUUID(), projectId, iterationId: options.iterationId,
      engineId: 'codex-default', goal: title, title, brief: '', start: false,
      ...(options.parentId && { continuation: { parentId: options.parentId, mode: 'handoff' } }) })
    run.status = options.saved ? 'saved' : 'succeeded'
    run.updatedAt = new Date(Date.UTC(2026, 11, date)).toISOString()
    if (options.archived) run.archivedAt = run.updatedAt
    store.transaction(() => store.writeRun(run))
    return run
  }
  const root = await saveRun(first.id, '首次执行', 12, { iterationId: stage.id })
  const latest = await saveRun(first.id, '续改', 15, { iterationId: stage.id, parentId: root.id })
  const saved = await saveRun(first.id, '待开始', 10, { saved: true })
  const other = await saveRun(second.id, '另一项目', 13)
  await saveRun(first.id, '已归档任务', 19, { archived: true })
  const archivedStageTask = await saveRun(first.id, '已归档迭代中的任务', 21, { iterationId: archivedStage.id })
  store.changeIteration(archivedStage.id, 'archive')
  await saveRun(first.id, '较早任务', 11)
  await saveRun(archived.id, '归档项目的任务', 20)
  store.changeProject(archived.id, 'archive')
  const batch = store.recentProjectTasks(2)
  assert.equal(Object.keys(batch).length, 29)
  assert.equal(batch[archived.id], undefined)
  assert.deepEqual(batch[empty.id], [])
  assert.deepEqual(batch[first.id], [{ runId: saved.id, title: saved.title }, { runId: latest.id, title: root.title }])
  assert.deepEqual(batch[second.id], [{ runId: other.id, title: other.title }])
  assert.deepEqual(batch[first.id], store.recentRunGroups(first.id, undefined, 2).map(({ source, runs }) =>
    ({ runId: runs[0].id, title: source.title })))
  assert.deepEqual(store.recentRunGroups(first.id, stage.id, 2).map(group => group.runs[0].id), [latest.id])
  assert.deepEqual(store.recentRunGroups(first.id, archivedStage.id, 2).map(group => group.runs[0].id), [archivedStageTask.id])
})
