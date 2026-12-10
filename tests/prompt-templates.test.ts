import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import { test } from 'node:test'
import { terminalStatuses } from '../shared/contracts.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { promptTemplateError, renderPromptTemplate } from '../shared/prompt-templates.ts'
import { dispatchSchema } from '../shared/schemas.ts'
import { promptTemplates } from '../server/prompts/catalog.ts'
import { promptTemplateDetail, savePromptTemplate } from '../server/prompts/templates.ts'
import { Workflow } from '../server/run/workflow.ts'
import { Store } from '../server/storage/index.ts'

const fresh = 'task-fresh'

test('内置正文和必需变量可用，插入的资料不被二次渲染', () => {
  for (const template of promptTemplates) assert.equal(promptTemplateError(template, template.body), undefined, template.id)
  const definition = promptTemplates.find(template => template.id === fresh)!
  assert.match(promptTemplateError(definition, '{{other}}')!, /没有变量/)
  assert.match(promptTemplateError(definition, '{{goal}}')!, /保留/)
  assert.match(promptTemplateError(definition, '{{goal}} {{goal}}')!, /只能插入一次/)
  assert.equal(renderPromptTemplate('{{goal}}\n\n{{missing}}\n\n{{execution}}',
    { goal: '输入包含 {{execution}}', execution: '$& 保持原样' }), '输入包含 {{execution}}\n\n$& 保持原样')
})

test('项目覆盖和全局版本独立保存，可恢复旧版本及继承，过期写入失败', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = store.saveConfig('projects', { name: '项目', directory: process.cwd(), description: '', testCommand: null })
  const builtin = promptTemplateDetail(store, 'task-guidance')
  const first = savePromptTemplate(store, 'task-guidance', undefined, { expected: builtin.effective.id, body: '第一版' })
  const override = savePromptTemplate(store, 'task-guidance', project.id, { expected: first.effective.id, body: '项目版' })
  const second = savePromptTemplate(store, 'task-guidance', undefined, { expected: first.effective.id, body: '第二版' })
  assert.equal(promptTemplateDetail(store, 'task-guidance', project.id).effective.id, override.effective.id)
  assert.equal(savePromptTemplate(store, 'task-guidance', project.id,
    { expected: override.effective.id, activate: null }).effective.id, second.effective.id)
  assert.throws(() => savePromptTemplate(store, 'task-guidance', project.id,
    { expected: override.effective.id, body: '过期写入' }), /已更新/)
  assert.equal(savePromptTemplate(store, 'task-guidance', undefined,
    { expected: second.effective.id, activate: first.effective.id }).effective.id, first.effective.id)
  assert.throws(() => promptTemplateDetail(store, 'plan-summary', project.id), /没有对应/)
})

test('提示词记录逐阶段区分在线资料预览、实发节选、读取失败、排除与自定义正文', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => 'http://localhost')
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: '资料演示', directory: process.cwd(), description: '现有背景', testCommand: null })
  const api = store.saveModelApi({ provider: 'deepseek', model: 'fixture' }, 'fixture-key')
  const resources = Object.fromEntries(['ready', 'blocked', 'private', 'on-demand'].map(key => [key, store.saveConfig('resources', {
    projectId: project.id, name: key, category: '需求', kind: 'url', value: `https://front-day.test/${key}`, prompt: '',
    fetch: true, accountId: '', apiShare: key === 'private' ? 'excluded' : key === 'on-demand' ? 'on-demand' : 'auto',
  })]))
  const reads: string[] = []
  const prompts: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    if (String(url) === 'https://api.deepseek.com/chat/completions') {
      prompts.push(JSON.parse(String(init.body)).messages[1].content)
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: '已核对' } }] })
    }
    reads.push(url.pathname)
    assert.ok(['/ready', '/blocked'].includes(url.pathname))
    return url.pathname === '/ready' ? new Response('资料正文'.repeat(1000), { headers: { 'Content-Type': 'text/plain' } })
      : new Response(null, { status: 503 })
  })
  const draft = () => workflow.dispatch(dispatchSchema.parse({
    requestId: randomUUID(), projectId: project.id, engineId: api.id, goal: '核对资料', start: false,
  }))
  const item = (context: Awaited<ReturnType<typeof workflow.previewPrompt>>['context'], key: string) =>
    context.items.find(item => item.id === `resource:${resources[key].id}`)
  const run = await draft()
  const preview = await workflow.previewPrompt(run.id, 0)
  assert.equal(item(preview.context, 'ready')?.status, 'pending')
  assert.equal(item(preview.context, 'private')?.link, undefined)
  assert.deepEqual(reads, [])
  await workflow.start(run.id, run.revision)
  await workflow.waitForCleanup()
  const attempt = store.getRun(run.id)?.attempts[0][0]
  const actual = attempt?.promptContext?.submitted
  assert.ok(actual)
  assert.equal(item(actual, 'ready')?.status, 'excerpt')
  assert.equal(item(actual, 'blocked')?.status, 'unavailable')
  assert.equal(item(actual, 'private')?.status, 'excluded')
  assert.equal(item(actual, 'on-demand')?.status, 'on-demand')
  assert.match(prompts[0], /资料正文/)
  assert.doesNotMatch(prompts[0], /front-day\.test\/private|disposition/)
  assert.deepEqual(reads.sort(), ['/blocked', '/ready'])

  const customDraft = await draft()
  const custom = workflow.updatePrompt(customDraft.id, 0, '仅使用自定义文字', customDraft.revision)
  const edited = await workflow.previewPrompt(custom.id, 0)
  assert.equal(edited.context.mode, 'custom')
  assert.equal(edited.text, '仅使用自定义文字')
  assert.equal(item(edited.context, 'ready')?.status, 'omitted')
  await workflow.start(custom.id, custom.revision)
  await workflow.waitForCleanup()
  assert.equal(store.getRun(custom.id)?.attempts[0][0].promptContext?.submitted.mode, 'custom')
  assert.equal(prompts[1], '仅使用自定义文字')
  assert.equal(reads.length, 2)
})

test('开始时确定版本，默认重试沿用，试用只应用一次，更新后旧尝试仍可回看', async t => {
  const store = new Store(':memory:')
  const origin = () => 'http://127.0.0.1:4317'
  const workflow = new Workflow(store, () => defaultPreferences, origin)
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: '项目', directory: process.cwd(), description: '', testCommand: null })
  const api = store.saveModelApi({ provider: 'deepseek', model: 'fixture', name: '模拟执行器', purpose: 'both' }, 'fixture-key')
  const sent: { system: string; user: string }[] = []
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    assert.equal(String(url), 'https://api.deepseek.com/chat/completions')
    const { messages } = JSON.parse(String(init.body))
    sent.push({ system: messages[0].content, user: messages[1].content })
    if (sent.length < 5) return new Response(null, { status: 500 })
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: '已完成' } }] })
  })
  const run = await workflow.dispatch(dispatchSchema.parse({
    requestId: randomUUID(), projectId: project.id, engineId: api.id, goal: '核对输出格式', start: false,
  }))
  const builtin = promptTemplateDetail(store, fresh, project.id)
  const layout = (label: string) => `${label}\n\n${builtin.definition.body}`
  const first = savePromptTemplate(store, fresh, project.id, { expected: builtin.effective.id, body: layout('项目第一版') })
  const agent = promptTemplateDetail(store, 'api-agent', project.id)
  savePromptTemplate(store, 'api-agent', project.id, { expected: agent.effective.id, body: '项目角色\n{{protocol}}' })
  assert.match((await workflow.previewPrompt(run.id, 0)).text, /项目第一版/)
  await workflow.start(run.id, run.revision)

  async function finished(number: number) {
    for (let check = 0; check < 100; check++) {
      const current = store.getRun(run.id)!
      if (terminalStatuses.has(current.status) && current.attempts[0].length === number) return current
      await setTimeout(20)
    }
    assert.fail('尝试未结束')
  }

  const started = await finished(1)
  assert.equal(started.status, 'failed')
  assert.match(sent[0].user, /^项目第一版/)
  assert.match(sent[0].system, /项目角色[\s\S]+list_context/)
  assert.equal(started.attempts[0][0].promptTemplates?.[fresh]?.id, first.effective.id)
  const preview = await workflow.previewTemplate(run.id, 0, 1, fresh, layout('任务草稿'))
  assert.match(preview.text, /^任务草稿[\s\S]+核对输出格式/)
  savePromptTemplate(store, fresh, project.id, { expected: first.effective.id, body: layout('项目第二版') })

  await workflow.retry(run.id, false)
  const retried = await finished(2)
  assert.match(sent[1].user, /^项目第一版/)
  await workflow.retry(run.id, false, undefined, false,
    { id: fresh, body: layout('这次试用'), revision: retried.revision!, attempt: 2 })
  const tried = await finished(3)
  assert.match(sent[2].user, /^这次试用/)
  assert.equal(tried.attempts[0][2].promptTemplates?.[fresh]?.source, 'trial')

  await workflow.retry(run.id, false)
  await finished(4)
  assert.match(sent[3].user, /^项目第一版/)
  await workflow.retry(run.id, false, undefined, true)
  const latest = await finished(5)
  assert.equal(latest.status, 'succeeded')
  assert.match(sent[4].user, /^项目第二版/)
  assert.equal(latest.attempts[0][0].promptTemplates?.[fresh]?.id, first.effective.id)
})
