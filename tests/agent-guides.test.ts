import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Dispatch } from '../shared/contracts.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { agentGuideWriteSchema, dispatchSchema } from '../shared/schemas.ts'
import { normalizeGuideFile } from '../server/resources/guide-files.ts'
import { Store } from '../server/storage/index.ts'
import { Workflow } from '../server/run/workflow.ts'
import { readWorkspaceElement, workspaceContext, workspaceOverview } from '../server/workspace/context.ts'

function fixture(directory = process.cwd()) {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => 'http://127.0.0.1:4317')
  const project = store.saveConfig('projects', { name: '报名项目', directory, description: '持续维护报名流程', testCommand: null,
    agentGuide: { text: '项目长期约定', mode: 'with-elements', share: 'shared' } })
  const iteration = store.saveIteration({ projectId: project.id, name: '报名迭代', description: '本期仅更新审核流程',
    agentGuide: { text: '迭代验收规则', mode: 'guide-first', share: 'shared' } })
  const saveElement = (name: string, value: string, iterationId?: string) => store.saveConfig('resources', {
    projectId: project.id, iterationId, name, value, category: '需求', kind: 'text', fetch: false, accountId: '', prompt: '原始资料解析说明',
  })
  const projectElement = saveElement('项目说明补充', '报名状态定义原文')
  const iterationElement = saveElement('迭代原稿', '审核流程原稿全文', iteration.id)
  const engine = store.getConfig('engines', 'codex-default')!
  const dispatch = (options: Partial<Dispatch> = {}) => workflow.dispatch({
    requestId: randomUUID(), projectId: project.id, iterationId: iteration.id, engineId: engine.id,
    goal: '核对报名流程', brief: '', start: false, ...options,
  })
  return { store, workflow, project, iteration, projectElement, iterationElement, dispatch,
    close: async () => { await workflow.close(); store.close() } }
}

test('任务按层级加载 Agent 指引，原稿按需读取或由任务和阶段明确追加', async t => {
  const f = fixture()
  t.after(f.close)
  const run = await f.dispatch()
  const prompt = (await f.workflow.previewPrompt(run.id, 0)).text
  assert.match(prompt, /项目长期约定[\s\S]+迭代验收规则[\s\S]+报名状态定义原文/)
  assert.match(prompt, /迭代原稿/)
  assert.doesNotMatch(prompt, /审核流程原稿全文/)
  const original = await f.workflow.readContext(run.id, 0, `resource:${f.iterationElement.id}`)
  assert.ok('content' in original && original.content === f.iterationElement.value)

  const added = await f.dispatch({ extraResourceIds: [f.iterationElement.id] })
  assert.match((await f.workflow.previewPrompt(added.id, 0)).text, /审核流程原稿全文/)
  const stage = f.store.getConfig('templates', 'requirements-brief')!.stages[0]
  const template = f.store.saveConfig('templates', { name: '核对原稿', description: '',
    stages: [{ ...stage, allResources: false, resourceIds: [f.iterationElement.id] }] })
  const staged = await f.dispatch({ templateId: template.id })
  const stagePrompt = (await f.workflow.previewPrompt(staged.id, 0)).text
  assert.match(stagePrompt, /审核流程原稿全文/)
  assert.doesNotMatch(stagePrompt, /报名状态定义原文/)

  const newGuide = agentGuideWriteSchema.parse({ text: ' 更新后的迭代验收规则 ', mode: 'guide-first' })
  f.store.saveAgentGuide('iterations', f.iteration.id, newGuide)
  f.store.saveIteration({ projectId: f.project.id, name: '更新迭代名', description: '' }, f.iteration.id)
  assert.match((await f.workflow.previewPrompt(run.id, 0)).text, /更新后的迭代验收规则/)
  assert.equal(f.workflow.contextDifference(run.id).changes.some(change => change.after?.includes('更新后的迭代验收规则')), true)
  f.store.saveAgentGuide('iterations', f.iteration.id, null)
  assert.doesNotMatch((await f.workflow.previewPrompt(run.id, 0)).text, /迭代 Agent 指引/)
  assert.match((await f.workflow.previewPrompt(run.id, 0)).text, /审核流程原稿全文/)
})

test('任务可以显式只归属项目，保留工作区并跳过默认迭代的资料', async t => {
  const f = fixture()
  t.after(f.close)
  const input = {
    workspaceDirectory: f.project.directory, projectId: f.project.id, engineId: 'codex-default',
    goal: '核对项目通用约定', start: false,
  }
  const inherited = await f.workflow.dispatch(dispatchSchema.parse({ ...input, requestId: randomUUID() }))
  assert.equal(inherited.iteration?.id, f.iteration.id)

  const projectOnly = await f.workflow.dispatch(dispatchSchema.parse({ ...input, requestId: randomUUID(), iterationId: null }))
  assert.equal(projectOnly.iteration, undefined)
  assert.equal(projectOnly.workspaceDirectory, inherited.workspaceDirectory)
  assert.deepEqual(projectOnly.resources.map(resource => resource.id), [f.projectElement.id])
  const prompt = (await f.workflow.previewPrompt(projectOnly.id, 0)).text
  assert.match(prompt, /项目长期约定/)
  assert.doesNotMatch(prompt, /迭代验收规则|审核流程原稿全文/)

  const edited = await f.workflow.update(projectOnly.id, dispatchSchema.parse({ ...input, requestId: projectOnly.id, goal: '改写项目任务目标' }))
  assert.equal(edited.iteration, undefined)
  assert.deepEqual(edited.resources.map(resource => resource.id), [f.projectElement.id])
})

test('厂商 API 的优先指引遵循同级资料权限，受限时回退到普通资料', async t => {
  const f = fixture()
  t.after(f.close)
  const api = f.store.saveModelApi({ provider: 'openai', model: 'test' }, 'test-key')
  const run = await f.dispatch({ engineId: api.id })
  assert.match((await f.workflow.previewPrompt(run.id, 0)).text, /迭代验收规则/)
  f.store.saveAgentGuide('projects', f.project.id, { ...f.project.agentGuide!, share: 'local' })
  f.store.saveConfig('resources', { ...f.iterationElement, apiShare: 'excluded' }, f.iterationElement.id)
  const another = f.store.saveConfig('resources', { ...f.iterationElement, name: '公开小结', value: '公开补充资料' })
  const prompt = (await f.workflow.previewPrompt(run.id, 0)).text
  assert.match(prompt, /公开补充资料/)
  assert.doesNotMatch(prompt, /项目长期约定|迭代验收规则|审核流程原稿全文/)
  await assert.rejects(f.workflow.readContext(run.id, 0, 'iteration:agent-guide'), /找不到关联/)
  await assert.rejects(f.workflow.readContext(run.id, 0, `resource:${f.iterationElement.id}`), /找不到关联/)
  const shared = await f.workflow.readContext(run.id, 0, `resource:${another.id}`)
  assert.ok('content' in shared && shared.content === another.value)
})

test('共享工作区暴露可分享指引及按需索引，并撤销敏感指引正文的读取', async t => {
  const f = fixture()
  t.after(f.close)
  const initial = await workspaceContext(f.store, f.project.id)
  const overview = workspaceOverview(initial)
  assert.deepEqual(overview.agentGuides.map(item => item.id), ['project:agent-guide', 'iteration:agent-guide'])
  assert.equal(overview.elements.find(item => item.id === f.iterationElement.id)?.defaultUse, 'on-demand')
  assert.equal((await readWorkspaceElement(initial, 'iteration:agent-guide', new AbortController().signal)).content, '迭代验收规则')
  f.store.saveConfig('resources', { ...f.iterationElement, apiShare: 'excluded' }, f.iterationElement.id)
  const latest = await workspaceContext(f.store, f.project.id)
  const restricted = workspaceOverview(latest)
  assert.notEqual(restricted.revision, overview.revision)
  assert.deepEqual(restricted.agentGuides.map(item => item.id), ['project:agent-guide'])
  await assert.rejects(readWorkspaceElement(latest, 'iteration:agent-guide', new AbortController().signal), /没有该要素/)
})

test('文件指引传递工作区相对路径，API 按需读新版，文件缺失时恢复使用同级资料', async t => {
  const root = await mkdtemp(join(tmpdir(), 'front-day-guide-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const directory = join(root, 'project')
  await mkdir(directory)
  const file = join(directory, 'AGENTS.md')
  const outside = join(root, 'outside.md')
  await writeFile(file, '初版文件正文')
  await writeFile(outside, '项目外文件')
  const f = fixture(directory)
  t.after(f.close)
  const guide = agentGuideWriteSchema.parse({ path: file, mode: 'guide-first', share: 'shared' })
  const normalized = await normalizeGuideFile(guide, directory)
  assert.deepEqual(normalized, { path: 'AGENTS.md', mode: 'guide-first', share: 'shared' })
  await assert.rejects(normalizeGuideFile({ ...normalized!, path: outside }, directory), /请选择工作区内/)
  f.store.saveAgentGuide('iterations', f.iteration.id, normalized!)

  const run = await f.dispatch()
  const prompt = (await f.workflow.previewPrompt(run.id, 0)).text
  assert.match(prompt, /从当前工作目录读取指引文件 "AGENTS.md"/)
  assert.doesNotMatch(prompt, /初版文件正文|审核流程原稿全文/)
  const api = f.store.saveModelApi({ provider: 'openai', model: 'test' }, 'test-key')
  const apiRun = await f.dispatch({ engineId: api.id })
  assert.match((await f.workflow.previewPrompt(apiRun.id, 0)).text, /使用 read_context 读取 iteration:agent-guide/)
  const before = workspaceOverview(await workspaceContext(f.store, f.project.id))
  assert.deepEqual(before.agentGuides.find(item => item.level === 'iteration'),
    { id: 'iteration:agent-guide', label: '迭代 Agent 指引', level: 'iteration', path: 'AGENTS.md', mode: 'guide-first' })

  await writeFile(file, '更新后的最新版文件正文')
  const content = await f.workflow.readContext(apiRun.id, 0, 'iteration:agent-guide', undefined,
    path => readFile(join(directory, path), 'utf8'))
  assert.ok('local' in content && content.local === '更新后的最新版文件正文')
  assert.notEqual(workspaceOverview(await workspaceContext(f.store, f.project.id)).revision, before.revision)
  await rm(file)
  const fallback = (await f.workflow.previewPrompt(run.id, 0)).text
  assert.match(fallback, /文件当前不可读取/)
  assert.match(fallback, /审核流程原稿全文/)
})
