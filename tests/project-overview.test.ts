import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Iteration, Project } from '../shared/contracts.ts'
import { landingProjectId, projectOverview } from '../src/catalog/project-overview.ts'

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
  assert.deepEqual(rows.map(({ project, iteration, deadline, pending }) => [project.id, iteration?.id, deadline, pending]), [
    ['task', undefined, '2026-12-15', 2],
    ['iteration', 'active', '2026-12-18', 0],
    ['no-date', undefined, undefined, 0],
  ])
})
