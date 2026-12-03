import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { join } from 'node:path'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import type { Account, Catalog, Engine, EngineHealth, Iteration, Project, Resource, Run, RunSummary, Template } from '../shared/contracts.ts'
import type { Preferences } from '../shared/preferences.ts'
import { engineGuides, engineProviders } from '../shared/engines.ts'
import { Store } from '../server/storage/index.ts'
import { AccountSecrets } from '../server/secrets.ts'
import { optimizePrompt } from '../server/executors/api/model.ts'
import { defaultPromptOptimizer, optimizerProviderOptions, promptOptimizerProviders } from '../shared/prompt-optimizer.ts'
import { harness, serve, stage, waitForRun } from './support.ts'

test('统一使用项目和迭代要素，旧迭代信息迁移一次且保留原内容', async t => {
  const h = await harness()
  const database = join(h.dir, 'data', 'workbench.sqlite')
  const store = new Store(database)
  const project = store.saveConfig('projects', { name: '项目 A', directory: h.project, description: '项目通用背景', testCommand: null })
  const legacy = store.saveConfig('resources', { name: '旧项目资料', projectId: project.id, kind: 'text', value: '旧背景', category: '说明', prompt: '', fetch: false, accountId: '' })
  const previous = store.saveConfig('iterations', { name: '当前迭代', projectId: project.id, description: '迭代说明' })
  store.close()
  const legacyDb = new DatabaseSync(database)
  try {
    legacyDb.prepare('DELETE FROM settings WHERE key = ?').run('iteration-elements-v1')
    legacyDb.prepare('DELETE FROM settings WHERE key = ?').run('iteration-activation-v1')
    legacyDb.prepare("UPDATE configs SET json = ? WHERE kind = 'iterations' AND id = ?").run(
      JSON.stringify({ ...previous, scope: '当前迭代的范围', context: { requirements: '保留原有报名需求', validation: '校验订单号' } }), previous.id)
  } finally { legacyDb.close() }
  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const { api } = app
  await api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const migrated = await api<Catalog>('/catalog')
  assert.ok(migrated.resources.some(resource => resource.id === legacy.id))
  assert.deepEqual(migrated.iterations.find(iteration => iteration.id === previous.id), { ...previous, active: true })
  const converted = migrated.resources.filter(resource => resource.iterationId === previous.id)
  assert.deepEqual(converted.map(({ name, category, value }) => ({ name, category, value })), [
    { name: '迭代范围', category: '需求', value: '当前迭代的范围' },
    { name: '迭代需求', category: '需求', value: '保留原有报名需求' },
    { name: '迭代验收', category: '验收', value: '校验订单号' },
  ])
  const otherProject = await api<Project>('/config/projects', 'POST', { name: '项目 B', directory: h.project })
  const sibling = await api<Iteration>('/config/iterations', 'POST', { name: '其他迭代', projectId: project.id })
  const addResource = (name: string, iterationId?: string, projectId = project.id) => api<Resource>('/config/resources', 'POST', {
    projectId, iterationId, name, kind: 'text', value: name, category: '说明', prompt: '', fetch: false, accountId: '',
  })
  await assert.rejects(() => addResource('错误资料', previous.id, otherProject.id), /400/)
  await addResource('项目级新要素')
  await addResource('当前迭代资料', previous.id)
  await addResource('其他迭代资料', sibling.id)
  const dispatch = (projectId: string, iterationId?: string) => api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId, iterationId, goal: '完成目标',
  })
  await assert.rejects(() => dispatch(otherProject.id, previous.id), /400/)
  const run = await dispatch(project.id, previous.id)
  const completed = await waitForRun(api, run.id, 'succeeded')
  assert.equal(completed.iteration?.description, '迭代说明')
  assert.equal(completed.project.description, '项目通用背景')
  assert.deepEqual(completed.resources.map(resource => resource.name), ['旧项目资料', '迭代范围', '迭代需求', '迭代验收', '项目级新要素', '当前迭代资料'])
  const direct = await dispatch(project.id)
  assert.deepEqual(direct.resources.map(resource => resource.name), ['旧项目资料', '项目级新要素'])
  await waitForRun(api, direct.id, 'succeeded')
  await api(`/config/iterations/${previous.id}`, 'PUT', { ...previous, description: '新版说明' })
  assert.equal((await api<Run>(`/runs/${run.id}`)).iteration?.description, '迭代说明')
  await app.stop()
  const reopened = new Store(database)
  try {
    assert.deepEqual(reopened.getConfig('resources', legacy.id), legacy)
    assert.equal(reopened.listConfig('resources').filter(resource => resource.iterationId === previous.id).length, 4)
  }
  finally { reopened.close() }
})

test('迭代按项目独占激活，归档保留资料和任务，空缺时新建迭代自动激活', async t => {
  const h = await harness()
  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const { api } = app
  await api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await api<Project>('/config/projects', 'POST', { name: '项目 A', directory: h.project })
  const otherProject = await api<Project>('/config/projects', 'POST', { name: '项目 B', directory: h.project })
  const add = (name: string, projectId = project.id) => api<Iteration>('/config/iterations', 'POST', { name, projectId })
  const change = (id: string, action: string) => api<Iteration>(`/config/iterations/${id}`, 'PATCH', { action })
  const active = async (projectId = project.id) => (await api<Catalog>('/catalog')).iterations
    .filter(item => item.projectId === projectId && item.active).map(item => item.id)

  const [first, second] = await Promise.all([add('第一轮'), add('第二轮')])
  assert.equal([first, second].filter(item => item.active).length, 1)
  const other = await add('独立迭代', otherProject.id)
  assert.equal(other.active, true)
  await change(second.id, 'activate')
  assert.deepEqual(await active(), [second.id])
  assert.deepEqual(await active(otherProject.id), [other.id])
  const selected = () => api<{ iterationId?: string }>(`/workspaces/${project.id}/default`)
  assert.equal((await selected()).iterationId, second.id)
  const resource = await api<Resource>('/config/resources', 'POST', { projectId: project.id, iterationId: second.id,
    name: '保留的资料', category: '接口', kind: 'text', value: '资料正文', prompt: '', fetch: false, accountId: '' })
  const dispatch = () => api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, iterationId: second.id,
    goal: '归档前保存的任务', engineId: 'cursor-default', start: false })
  const saved = await dispatch()
  const archived = await change(second.id, 'archive')
  assert.ok(archived.archivedAt)
  assert.equal(archived.active, false)
  assert.deepEqual(await active(), [])
  assert.equal((await selected()).iterationId, undefined)
  assert.deepEqual((await api<Catalog>('/catalog')).resources.find(item => item.id === resource.id), resource)
  assert.equal((await api<Run>(`/runs/${saved.id}`)).iteration?.id, second.id)
  await assert.rejects(dispatch, /请先恢复归档迭代/)
  await assert.rejects(() => api(`/runs/${saved.id}/start`, 'POST', {}), /请先恢复归档迭代/)
  await assert.rejects(() => change(second.id, 'activate'), /请先恢复归档迭代/)

  const third = await add('第三轮')
  assert.equal(third.active, true)
  assert.equal((await selected()).iterationId, third.id)
  const restored = await change(second.id, 'restore')
  assert.equal(restored.archivedAt, undefined)
  assert.equal(restored.active, false)
  assert.deepEqual(await active(), [third.id])
  await api(`/runs/${saved.id}/start`, 'POST', {})
  assert.equal((await waitForRun(api, saved.id, 'succeeded')).iteration?.id, second.id)
})

test('项目归档冻结写入并保留资料，进行中的执行阻止归档，恢复后完整还原', { timeout: 30_000 }, async t => {
  const h = await harness()
  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const { api } = app
  await api('/config/engines/cursor-default', 'PUT', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await api<Project>('/config/projects', 'POST', { name: '待归档项目', directory: h.project })
  const iteration = await api<Iteration>('/config/iterations', 'POST', { name: '保留迭代', projectId: project.id })
  const resource = await api<Resource>('/config/resources', 'POST', { projectId: project.id, name: '保留要素',
    category: '接口', kind: 'text', value: '资料正文', prompt: '', fetch: false, accountId: '' })
  const saved = await api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, iterationId: iteration.id,
    goal: '待开始任务', engineId: 'cursor-default', start: false })
  const change = (action: string) => api<Project>(`/config/projects/${project.id}`, 'PATCH', { action })

  const active = await api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, goal: 'HOLD_FOR_CANCEL', engineId: 'cursor-default' })
  await waitForRun(api, active.id, 'running', current => !!current.attempts[0]?.[0]?.sessionId)
  await assert.rejects(() => change('archive'), /进行中的执行/)
  await api(`/runs/${active.id}/stop`, 'POST', {})
  await waitForRun(api, active.id, 'stopped')

  const archived = await change('archive')
  assert.ok(archived.archivedAt)
  const catalog = await api<Catalog>('/catalog')
  assert.deepEqual(catalog.iterations.find(item => item.id === iteration.id), iteration)
  assert.deepEqual(catalog.resources.find(item => item.id === resource.id), resource)
  assert.equal((await api<Run>(`/runs/${saved.id}`)).status, 'saved')
  assert.ok((await api<{ directory: string }>(`/workspaces/${project.id}`)).directory)

  const locked = /请先恢复归档项目/
  await assert.rejects(() => api('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, goal: '归档后新任务' }), locked)
  await assert.rejects(() => api(`/runs/${saved.id}/start`, 'POST', {}), locked)
  await assert.rejects(() => api(`/runs/${active.id}/retry`, 'POST', {}), locked)
  await assert.rejects(() => api(`/config/projects/${project.id}`, 'PUT', { name: '归档后改名', directory: h.project }), locked)
  await assert.rejects(() => api('/config/iterations', 'POST', { name: '归档后迭代', projectId: project.id }), locked)
  await assert.rejects(() => api(`/config/iterations/${iteration.id}`, 'PATCH', { action: 'archive' }), locked)
  await assert.rejects(() => api(`/config/iterations/${iteration.id}`, 'DELETE'), locked)
  await assert.rejects(() => api('/config/resources', 'POST', { projectId: project.id, name: '归档后要素',
    category: '接口', kind: 'text', value: '新正文', prompt: '', fetch: false, accountId: '' }), locked)
  await assert.rejects(() => api(`/config/resources/${resource.id}`, 'DELETE'), locked)
  await assert.rejects(() => api(`/workspaces/${project.id}`, 'PUT', { directory: h.project }), locked)
  await assert.rejects(() => api(`/workspaces/${project.id}/connection`, 'POST', { directory: h.project }), locked)

  const restored = await change('restore')
  assert.equal(restored.archivedAt, undefined)
  assert.equal((await api<Catalog>('/catalog')).iterations.find(item => item.id === iteration.id)?.active, true)
  const bypass = await api<Project>(`/config/projects/${project.id}`, 'PUT', { name: '待归档项目', directory: h.project, archivedAt: new Date().toISOString() })
  assert.equal(bypass.archivedAt, undefined)
  await api(`/runs/${saved.id}/start`, 'POST', {})
  assert.equal((await waitForRun(api, saved.id, 'succeeded')).iteration?.id, iteration.id)
})


test('切换数据目录保护已有数据和运行中的任务，并应用任务默认值', { timeout: 30_000 }, async t => {
  const h = await harness()
  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const { api } = app
  const defaults = await api<Preferences>('/preferences')
  assert.equal(defaults.recentTaskLimit, 5)
  assert.equal(defaults.followOutput, true)
  assert.equal(defaults.theme, 'auto')
  const engine = await api<Engine>('/config/engines/codex-default', 'PUT', { name: 'Codex', provider: 'codex', executable: h.wrappers.codex, model: '', mode: 'agent' })
  const prefs = { ...defaults, defaultEngineId: engine.id, defaultTaskType: 'requirements', recentTaskLimit: 8, followOutput: false, theme: 'dark' }
  await api('/preferences', 'PUT', prefs)
  const project = await api<Project>('/config/projects', 'POST', { name: '数据目录项目', directory: h.project })
  const run = await api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, goal: 'HOLD_FOR_CANCEL' })
  assert.equal(run.taskType, 'requirements')
  assert.equal(run.stages[0].engine?.id, engine.id)
  await waitForRun(api, run.id, 'running', current => !!current.attempts[0][0]?.sessionId)
  const target = join(h.dir, 'history')
  await mkdir(target)
  await assert.rejects(() => api('/preferences', 'PUT', { ...prefs, dataDirectory: target }), /请等任务/)
  await api(`/runs/${run.id}/stop`, 'POST', {})
  await waitForRun(api, run.id, 'stopped')
  const occupied = join(h.dir, 'occupied')
  await mkdir(occupied)
  const existing = join(occupied, 'workbench.sqlite')
  await writeFile(existing, 'existing database sentinel')
  await assert.rejects(() => api('/preferences', 'PUT', { ...prefs, dataDirectory: occupied }), /目标目录已有/)
  assert.equal(await readFile(existing, 'utf8'), 'existing database sentinel')
  const saved = await api<Preferences>('/preferences', 'PUT', { ...prefs, dataDirectory: target })
  assert.deepEqual(saved, { ...prefs, dataDirectory: target })
  assert.equal(saved.theme, 'dark')
  await assert.rejects(() => api('/preferences', 'PUT', { ...prefs, theme: 'blue' }), /400/)
  assert.equal((await api<Run>(`/runs/${run.id}`)).status, 'stopped')
  const db = new DatabaseSync(join(target, 'workbench.sqlite'), { readOnly: true })
  try { assert.ok(db.prepare('SELECT 1 FROM run_events WHERE run_id = ? LIMIT 1').get(run.id)) }
  finally { db.close() }
})

test('旧偏好文件缺少主题字段时按跟随系统处理', async t => {
  const h = await harness()
  await writeFile(join(h.dir, '.front-day.preferences.json'), JSON.stringify({
    dataDirectory: join(h.dir, 'data'), defaultEngineId: '', defaultTaskType: '', followOutput: true, recentTaskLimit: 5,
  }))
  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  assert.equal((await app.api<Preferences>('/preferences')).theme, 'auto')
})

test('内置流水线模板覆盖需求、Issue 与排查场景，重启不会重复写入', async t => {
  const h = await harness()
  let app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const templates = (await app.api<Catalog>('/catalog')).templates
  const names = templates.map(template => template.name)
  for (const name of ['前端交付', '需求整理', 'Issue 概览', 'Issue 修复', '问题分析', '实施计划']) assert.ok(names.includes(name), name)
  assert.equal(new Set(templates.map(template => template.id)).size, templates.length)
  const brief = templates.find(template => template.name === '需求整理')!
  assert.deepEqual(brief.stages.map(stage => stage.mode), ['ask', 'agent'])
  assert.equal(brief.stages[0].delegate, true)
  const fix = templates.find(template => template.name === 'Issue 修复')!
  assert.deepEqual(fix.stages.map(stage => stage.mode), ['ask', 'agent'])
  const plan = templates.find(template => template.name === '实施计划')!
  assert.deepEqual(plan.stages.map(stage => stage.mode), ['ask', 'plan'])
  await app.stop()
  app = await serve(h.dir)
  assert.equal((await app.api<Catalog>('/catalog')).templates.length, templates.length)
})
