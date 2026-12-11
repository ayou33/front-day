import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { defaultPreferences } from '../shared/preferences.ts'
import { api } from '../server/http/api.ts'
import type { ApiDeps } from '../server/http/api.ts'
import { experienceSettings } from '../server/experience-learning.ts'
import { Workflow } from '../server/run/workflow.ts'
import { Store } from '../server/storage/index.ts'

test('删除项目要求归档和名称确认，失败会回滚，成功会清理项目数据', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close() })
  const config = { directory: process.cwd(), description: '', testCommand: null }
  const project = store.saveConfig('projects', { ...config, name: '待删除项目' })
  const other = store.saveConfig('projects', { ...config, name: '另一个项目' })
  const iteration = store.saveIteration({ projectId: project.id, name: '已登记迭代', description: '' })
  const resource = store.saveConfig('resources', { projectId: project.id, iterationId: iteration.id, name: '项目资料',
    kind: 'text', category: '需求', value: '项目内容', prompt: '', fetch: false, accountId: '' })
  const savedTask = (projectId: string, iterationId?: string) => workflow.dispatch({
    requestId: randomUUID(), projectId, iterationId, engineId: 'codex-default', goal: '保存测试任务', brief: '', start: false,
  })
  const task = await savedTask(project.id, iteration.id)
  const direct = await savedTask(project.id)
  const unrelated = await savedTask(other.id)
  store.saveWorkspaceSettings(project.id, { iterations: { [process.cwd()]: iteration.id }, tokenHashes: ['fixture-hash'] })
  store.saveWorkspaceSettings(other.id, { iterations: {}, tokenHashes: ['unrelated-hash'] })

  const db = store.db
  db.prepare("INSERT INTO goal_images VALUES (?, 'attachment', 'image/png', ?)").run(task.id, Buffer.from([1]))
  db.prepare("INSERT INTO run_file_previews VALUES (?, 0, 1, 'project.txt', '{}')").run(task.id)
  db.prepare('INSERT INTO run_native_event_blocks VALUES (?, 10, ?)').run(task.id, Buffer.from([1]))
  db.prepare('INSERT INTO run_display_event_blocks VALUES (?, 11, ?)').run(task.id, Buffer.from([1]))
  db.prepare('INSERT INTO run_display_event_sizes VALUES (?, 0, 1, 40)').run(task.id)
  db.prepare("INSERT INTO task_notices (run_id, notice_key, actionable, json) VALUES (?, 'test', 0, '{}')").run(task.id)
  db.prepare("INSERT INTO task_attention_item_resolutions VALUES (?, 'fixture', 1)").run(task.id)
  const saveExperience = (id: string, projectId: string, sources: string[]) => {
    db.prepare('INSERT INTO project_experiences VALUES (?, ?, NULL, ?, ?, ?)')
      .run(id, projectId, id, task.updatedAt, JSON.stringify({ id, projectId, sources: sources.map(runId => ({ runId })) }))
  }
  saveExperience('owned', project.id, [task.id])
  saveExperience('only-source', '', [task.id])
  saveExperience('shared', '', [task.id, unrelated.id])
  const feedback = db.prepare("INSERT INTO project_experience_feedback VALUES ('shared', ?, 1, 'helpful')")
  feedback.run(direct.id)
  feedback.run(unrelated.id)
  const saveSetting = (key: string, value: unknown) => db.prepare('INSERT INTO settings VALUES (?, ?)').run(key, JSON.stringify(value))
  const setting = (key: string) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)
  saveSetting(`prompt-template:${project.id}:task-fresh`, { archived: true })
  saveSetting(`prompt-template:${other.id}:task-fresh`, { other: true })
  saveSetting(`experience-cursor:${project.id}:${iteration.id}`, { id: task.id })
  saveSetting('experience-learning', { ...experienceSettings(store), enabled: true, projects: [{ projectId: project.id, allowApi: true }] })
  saveSetting('calendar-plan-order:2026-12-11', [`task:${direct.id}`, 'manual-a', `iteration:${iteration.id}`, 'manual-b'])
  saveSetting('calendar-plan-order:2026-12-12', [`task:${direct.id}`, 'manual-a'])

  let refreshed = 0
  const deps = { store: () => store, workflow: () => workflow, refreshWorkspaceMcp: async () => { refreshed++ } } as ApiDeps
  const deleteFromApi = async (body?: { name: string; archivedAt: string }) => {
    const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), {
      method: 'DELETE', headers: body ? { 'content-type': 'application/json' } : {},
    }) as unknown as IncomingMessage
    const res = { writeHead() {}, end() {} } as unknown as ServerResponse
    const url = new URL(`/api/config/projects/${project.id}`, 'http://localhost')
    await api(deps, req, res, url, url.pathname.split('/').filter(Boolean))
  }
  await assert.rejects(deleteFromApi({ name: project.name, archivedAt: task.createdAt }), /仅可删除已归档的项目/)
  assert.throws(() => store.deleteConfig('projects', project.id), /二次确认/)
  const archived = store.changeProject(project.id, 'archive')
  const confirmation = { name: archived.name, archivedAt: archived.archivedAt! }
  await assert.rejects(deleteFromApi(), /请使用 JSON 请求/)
  await assert.rejects(deleteFromApi({ ...confirmation, name: other.name }), /名称不匹配/)
  await assert.rejects(deleteFromApi({ ...confirmation, archivedAt: '2020-01-01T00:00:00Z' }), /项目已变更/)

  db.exec(`CREATE TRIGGER reject_project_deletion BEFORE DELETE ON configs
    WHEN OLD.kind = 'projects' BEGIN SELECT RAISE(ABORT, '模拟删除失败'); END`)
  await assert.rejects(deleteFromApi(confirmation), /模拟删除失败/)
  assert.ok(store.getRun(task.id))
  assert.ok(store.getConfig('resources', resource.id))
  assert.ok(db.prepare('SELECT 1 FROM goal_images WHERE run_id = ?').get(task.id))
  assert.equal(refreshed, 0)
  db.exec('DROP TRIGGER reject_project_deletion')

  await deleteFromApi(confirmation)
  assert.equal(refreshed, 1)
  assert.equal(store.getConfig('projects', project.id), undefined)
  assert.equal(store.getConfig('iterations', iteration.id), undefined)
  assert.equal(store.getConfig('resources', resource.id), undefined)
  assert.equal(store.getRun(task.id), undefined)
  assert.equal(store.getRun(direct.id), undefined)
  assert.ok(store.getRun(unrelated.id))
  assert.deepEqual(store.workspaceSettings(project.id).tokenHashes, [])
  assert.deepEqual(store.workspaceSettings(other.id).tokenHashes, ['unrelated-hash'])
  assert.equal(setting(`prompt-template:${project.id}:task-fresh`), undefined)
  assert.ok(setting(`prompt-template:${other.id}:task-fresh`))
  assert.equal(setting(`experience-cursor:${project.id}:${iteration.id}`), undefined)
  assert.equal(experienceSettings(store).enabled, false)
  assert.deepEqual(experienceSettings(store).projects, [])
  assert.deepEqual(store.calendarPlanOrder({ startDate: '2026-12-11', endDate: '2026-12-12' }), { '2026-12-11': ['manual-a', 'manual-b'] })
  assert.deepEqual(db.prepare('SELECT id, json FROM project_experiences ORDER BY id').all().map(row =>
    [row.id, JSON.parse(String(row.json)).sources]), [['shared', [{ runId: unrelated.id }]]])
  assert.deepEqual(db.prepare('SELECT run_id FROM project_experience_feedback').all().map(row => row.run_id), [unrelated.id])
  for (const table of ['run_events', 'run_file_previews', 'goal_images', 'task_notices', 'run_native_event_blocks',
    'run_display_event_blocks', 'run_display_event_sizes', 'task_attention_item_resolutions']) {
    assert.equal(db.prepare(`SELECT 1 FROM ${table} WHERE run_id IN (?, ?)`).get(task.id, direct.id), undefined, table)
  }
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
})
