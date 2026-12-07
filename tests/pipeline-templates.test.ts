import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { defaultPreferences } from '../shared/preferences.ts'
import { buildPrompts } from '../server/run/prompt.ts'
import { Store } from '../server/storage/index.ts'
import { Workflow } from '../server/run/workflow.ts'

test('内置模板升级只更新旧默认配置，保留用户修改和删除', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'front-day-templates-'))
  const filename = join(directory, 'workbench.sqlite')
  t.after(() => rm(directory, { recursive: true, force: true }))
  const store = new Store(filename)
  const custom = store.saveConfig('templates', {
    ...store.getConfig('templates', 'requirements-brief')!, description: '用户修改的需求模板',
  }, 'requirements-brief')
  store.deleteConfig('templates', 'issue-fix')
  store.saveConfig('templates', {
    name: '前端交付', description: '串联需求分析、实现和测试验证。',
    stages: [
      { name: '需求分析', kind: 'agent', prompt: '阅读提供的需求、设计和接口资料，列出实现步骤、验收条件和待确认问题。此阶段只分析。', engineId: '', mode: 'ask', resourceIds: [], allResources: true, advance: 'manual', testCommand: null, analyzeTest: false },
      { name: '前端开发', kind: 'agent', prompt: '结合上一阶段和资源完成前端开发。遵循项目约定，输出变更摘要和验证情况。', engineId: '', mode: '', resourceIds: [], allResources: true, advance: 'auto', testCommand: null, analyzeTest: false },
      { name: '测试验证', kind: 'test', prompt: '根据真实测试日志总结通过情况和失败原因。', engineId: '', mode: '', resourceIds: [], allResources: false, advance: 'auto', testCommand: null, analyzeTest: false },
    ],
  }, 'frontend-delivery')
  store.close()
  const database = new DatabaseSync(filename)
  try { database.prepare('DELETE FROM settings WHERE key = ?').run('builtin-templates-v2') }
  finally { database.close() }

  const reopened = new Store(filename)
  try {
    const frontend = reopened.getConfig('templates', 'frontend-delivery')!
    assert.deepEqual(frontend.stages.map(stage => stage.name), ['交付范围与验收', '实现与自检', '执行项目测试'])
    assert.equal(frontend.stages[0].advance, 'manual')
    assert.equal(frontend.stages[1].mode, 'agent')
    assert.deepEqual(reopened.getConfig('templates', custom.id), custom)
    assert.equal(reopened.getConfig('templates', 'issue-fix'), undefined)
  } finally { reopened.close() }
})

test('需求模板按阶段覆盖引擎模式，只向本机执行器提示委派子 Agent', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => 'http://127.0.0.1:4317')
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: '示例项目', directory: process.cwd(), description: '', testCommand: null })
  const engine = store.saveConfig('engines', { name: '本机引擎', provider: 'codex', executable: '', model: '', mode: 'ask' })
  const run = await workflow.dispatch({
    requestId: randomUUID(), projectId: project.id, templateId: 'requirements-brief', engineId: engine.id,
    goal: '整理报名需求', taskType: 'requirements', brief: '', start: false,
  })
  assert.deepEqual(run.stages.map(stage => stage.engine?.mode), ['ask', 'agent'])
  const analysis = await workflow.previewPrompt(run.id, 0)
  assert.match(analysis.text, /子 Agent 协作/)
  const document = await workflow.previewPrompt(run.id, 1)
  assert.match(document.text, /在任务工作区实际新建或更新 Markdown 开发文档/)
  assert.doesNotMatch(document.text, /子 Agent 协作/)

  const apiStage = { ...run.stages[0], engine: { kind: 'api', id: 'api:openai', name: '厂商 API', provider: 'openai', model: 'test', mode: 'ask' } } as const
  const apiPrompt = buildPrompts({
    run, stage: apiStage, sources: [], entries: [], missing: [], origin: '', compareContext: false, original: [],
  }).freshPrompt()
  assert.match(apiPrompt, /梳理需求与证据/)
  assert.doesNotMatch(apiPrompt, /子 Agent 协作/)
})

test('自动提示词把显式名称放在开头，完整目标和图片放在末尾', async t => {
  const store = new Store(':memory:')
  const origin = () => 'http://127.0.0.1:4317'
  const workflow = new Workflow(store, () => defaultPreferences, origin)
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: '示例项目', directory: process.cwd(), description: '', testCommand: null })
  const firstLine = `核对报名规则${'细节'.repeat(110)}`
  const goal = `${firstLine}\n给出验证步骤`
  const input = { requestId: randomUUID(), projectId: project.id, engineId: 'codex-default', goal, brief: '', start: false }
  const run = await workflow.dispatch(input)
  const automatic = (await workflow.previewPrompt(run.id, 0)).text
  assert.doesNotMatch(automatic, /^## 任务名称$/m)
  assert.ok(automatic.endsWith(`## 任务目标\n${goal}`))

  const title = run.title
  await workflow.update(run.id, { ...input, title })
  const named = store.getRun(run.id)!
  assert.equal(named.hasCustomTitle, true)
  assert.ok((await workflow.previewPrompt(run.id, 0)).text.startsWith(`## 任务名称\n${title}\n\n`))

  const stage = named.stages[0]
  const image = { id: randomUUID(), offset: firstLine.length }
  const withImage = { ...named, goalImages: [image] }
  const options = { run: withImage, stage, source: { stage, attempt: { number: 1, status: 'succeeded', startedAt: named.createdAt } } as const,
    sources: [], entries: [], missing: [], compareContext: true, original: [], origin: origin() }
  const resume = buildPrompts(options).resumePrompt!
  assert.ok(resume.startsWith(`## 任务名称\n${title}\n\n`))
  assert.ok(resume.endsWith(`## 任务目标\n${firstLine}[图片 1]\n给出验证步骤`))
  assert.equal(resume.split(firstLine).length, 2)
  assert.equal(buildPrompts({ ...options, stage: { ...stage, promptOverride: '手动提示词' } }).freshPrompt(), '手动提示词')

  await workflow.update(run.id, input)
  assert.doesNotMatch((await workflow.previewPrompt(run.id, 0)).text, /^## 任务名称$/m)
  workflow.rename(run.id, '复核报名')
  assert.ok((await workflow.previewPrompt(run.id, 0)).text.startsWith('## 任务名称\n复核报名\n\n'))
})
