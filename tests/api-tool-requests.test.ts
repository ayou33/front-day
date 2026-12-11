import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import type { ApiExecutor } from '../shared/contracts.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { dispatchSchema } from '../shared/schemas.ts'
import { modelApiSettingsSchema } from '../server/executors/api/model.ts'
import { ModelApiSession } from '../server/executors/api/session.ts'
import type { EngineHooks } from '../server/executors/local/types.ts'
import { Workflow } from '../server/run/workflow.ts'
import { Store } from '../server/storage/index.ts'

function streamResponse(...deltas: string[]) {
  const events = deltas.map(content => ({ choices: [{ delta: { content } }] }))
  const finish = { choices: [{ delta: {}, finish_reason: 'stop' }] }
  const body = [...events, finish].map(event => `data: ${JSON.stringify(event)}\n\n`).join('')
  return new Response(body + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
}

function session(emit: EngineHooks['emit'], readContext: ConstructorParameters<typeof ModelApiSession>[4], config: Partial<ApiExecutor> = {}) {
  return new ModelApiSession({ id: 'api:deepseek', name: 'DeepSeek', kind: 'api',
    provider: 'deepseek', model: 'deepseek-flash', mode: 'ask', ...config }, 'test', process.cwd(),
  { emit, request: () => assert.fail('unexpected approval'), resolved: () => {} }, readContext,
  { files: true, excluded: [] })
}

test('DeepSeek 返回缺少开头包装的多个 DSML 调用时，按顺序执行并继续下一轮', async t => {
  const calls: string[] = []
  const agent = session((kind, name, data) => {
    if (kind === 'agent_item' && name === 'tool_call') calls.push((data as { title: string }).title)
  }, async () => ({ items: ['resource'] }))
  const send = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    if (!calls.length) return streamResponse('我先查看上下文索引和项目文件。\n\n<｜｜D', `SML｜｜ invoke name="list_context">

</｜｜DSML｜｜ invoke>
<｜｜DSML｜｜ invoke name="list_files">
<｜｜DSML｜｜ parameter name="path" string="true">.</｜｜DSML｜｜ parameter>
</｜｜DSML｜｜ invoke>
</｜｜DSML｜｜ calls>`)
    const request = JSON.parse(init.body as string)
    const { history } = JSON.parse(request.messages[1].content)
    assert.deepEqual(calls, ['list_context', 'list_files .'])
    assert.deepEqual(history[1].result, { items: ['resource'] })
    assert.ok(history[2].result && !history[2].result.error)
    return streamResponse('已查看资料和文件。')
  })
  assert.equal(await agent.prompt('查看资料'), '已查看资料和文件。')
  assert.equal(send.mock.callCount(), 2)
})

test('DeepSeek 混写 DSML 与 JSON 时提示重发，收到有效调用后继续', async t => {
  const responses = [
    '<｜DSML｜invoke name="list_context"></｜DSML｜invoke>',
    `我先查看上下文和项目文件，确认 activityRuleList 与 sort 的实际位置和约束。

<｜｜DSML｜｜ calls>
<｜｜DSML｜｜ invoke name="read_context","id":"project:name"}</｜｜DSML｜｜ parameter>
</｜｜DSML｜｜ invoke>
</｜｜DSML｜｜ calls>`,
    '{"tool":"read_context","id":"project:name"}',
    '已读取项目名称。',
  ]
  const calls: Array<string | undefined> = []
  const agent = session(() => {}, async (_signal, id) => {
    calls.push(id)
    return { received: id ?? 'index' }
  })
  const requests: Array<Array<{ agent?: string; result?: unknown }>> = []
  const send = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const { messages } = JSON.parse(init.body as string)
    if (messages[1].content !== '继续') requests.push(JSON.parse(messages[1].content).history)
    return streamResponse(responses.shift() ?? '')
  })
  assert.equal(await agent.prompt('继续'), '已读取项目名称。')
  assert.deepEqual(calls, [undefined, 'project:name'])
  assert.match((requests[1].at(-1)?.result as { error: string }).error, /上一轮工具请求均未执行/)
  assert.deepEqual(requests[2].at(-1)?.result, { received: 'project:name' })
  assert.equal(send.mock.callCount(), 4)
})

test('兼容带完整包装的 DSML、数字参数及原有 JSON 工具请求', async t => {
  const pages: Array<[string | undefined, number | undefined]> = []
  const agent = session(() => {}, async (_signal, id, _readLocal, page) => {
    pages.push([id, page])
    return {}
  })
  const responses = [
    `<｜DSML｜function_calls>
<｜DSML｜invoke name="read_context">
<｜DSML｜parameter name="id" string="true">001</｜DSML｜parameter>
<｜DSML｜parameter name="page" string="false">2</｜DSML｜parameter>
</｜DSML｜invoke>
</｜DSML｜function_calls>`,
    '```json\n{"tool":"read_context","id":"001","page":3}\n```',
    '已读取资料。',
  ]
  const send = t.mock.method(globalThis, 'fetch', async () => streamResponse(responses.shift() ?? ''))
  assert.equal(await agent.prompt('读取资料'), '已读取资料。')
  assert.deepEqual(pages, [['001', 2], ['001', 3]])
  assert.equal(send.mock.callCount(), 3)
})

test('无法识别的工具请求重发失败时，整个无效批次不执行', async t => {
  const responses = [
    ['<｜DSML｜invoke name="list_context"></｜DSML｜invoke><｜DSML｜invoke name="missing_tool"></｜DSML｜invoke>', /未知工具/],
    ['<｜DSML｜function_calls><｜DSML｜invoke name="list_context"></｜DSML｜invoke>', /无法识别的工具请求/],
    ['{"tool":"read_file"}', /无效参数/],
    ['{"tool": "list_context"', /无法识别的工具请求/],
    ['<tool_call>list_context</tool_call>', /无法识别的工具请求/],
  ] as const
  let reply = ''
  const send = t.mock.method(globalThis, 'fetch', async () => streamResponse(reply))
  for (const [response, error] of responses) {
    reply = response
    const agent = session((kind, name) => {
      assert.notEqual(kind, 'agent_item')
      assert.notEqual(name, 'api/answer')
    }, async () => assert.fail('unexpected tool call'))
    await assert.rejects(agent.prompt('查看资料'), error)
  }
  assert.equal(send.mock.callCount(), responses.length * 2)
})

test('工具请求重发后只收到普通答复时，任务仍报错', async t => {
  const replies = ['{"tool":"list_files"', '已完成。']
  const agent = session((_kind, name) => assert.notEqual(name, 'api/answer'), async () => assert.fail('unexpected tool call'))
  const send = t.mock.method(globalThis, 'fetch', async () => streamResponse(replies.shift() ?? ''))
  await assert.rejects(agent.prompt('列出项目文件'), /无法识别的工具请求/)
  assert.equal(send.mock.callCount(), 2)
})

test('留空的任务 API 可以超过原来的轮次、总用量和输入上限，并省略单轮输出参数', async t => {
  let reads = 0
  const agent = session(() => {}, async () => { reads++; return {} })
  const send = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    assert.equal(Object.hasOwn(body, 'max_tokens'), false)
    return Response.json({ choices: [{ message: { content: reads < 17 ? '{"tool":"list_context"}' : '已完成。' }, finish_reason: 'stop' }],
      usage: { total_tokens: 120_001 } })
  })
  assert.equal(await agent.prompt('核对资料'.repeat(75_000)), '已完成。')
  assert.equal(send.mock.callCount(), 18)
  assert.deepEqual(agent.metrics.executionLimits, {})
})

test('每次请求应用单轮输出限制，达到累计用量后停止，输入超限时不发送请求', async t => {
  const send = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    assert.equal(JSON.parse(String(init.body)).max_tokens, 25)
    return Response.json({ choices: [{ message: { content: '{"tool":"list_context"}' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 4, completion_tokens: 6 } })
  })
  const agent = session(() => {}, async () => ({}), { executionLimits: { totalTokens: 10, inputChars: 9, outputTokens: 25 } })
  await assert.rejects(agent.prompt('123456789'), /累计预算/)
  assert.equal(agent.metrics.totalTokens, 10)
  const oversized = session(() => {}, async () => ({}), { executionLimits: { inputChars: 9 } })
  await assert.rejects(oversized.prompt('1234567890'), /单轮输入超过 9 字符/)
  assert.equal(send.mock.callCount(), 1)
})

test('API 限制独立保存，重试采用更新或清空后的配置，原尝试保留历史限制', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => 'http://127.0.0.1:4317')
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: '测试项目', directory: process.cwd(), description: '', testCommand: null })
  const draft = { provider: 'deepseek' as const, model: 'fixture' }
  const api = store.saveModelApi(draft, 'fixture-key')
  const other = store.saveModelApi({ ...draft, executionLimits: { rounds: 7 } }, 'other-key', 'api:other')
  const input = dispatchSchema.parse({ requestId: randomUUID(), projectId: project.id, engineId: api.id, goal: '核对资料', start: false })
  const saved = await workflow.dispatch(input)
  const limits = { rounds: 1, outputTokens: 95 }
  const edit = modelApiSettingsSchema.parse({ model: draft.model, executionLimits: limits })
  store.saveModelApi({ ...edit, provider: draft.provider }, undefined, api.id)
  assert.equal(modelApiSettingsSchema.safeParse({ model: draft.model, executionLimits: { rounds: 0 } }).success, false)
  assert.equal(modelApiSettingsSchema.safeParse({ model: draft.model, executionLimits: { inputChars: 1.5 } }).success, false)
  let final = false
  const send = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    assert.equal(JSON.parse(String(init.body)).max_tokens, final ? undefined : 95)
    return Response.json({ choices: [{ message: { content: final ? '已核对。' : '{"tool":"list_context"}' }, finish_reason: 'stop' }] })
  })
  await workflow.start(saved.id, saved.revision)
  await workflow.waitForCleanup()
  assert.match(store.getRun(saved.id)?.error ?? '', /达到 1 轮上限/)
  assert.deepEqual(store.getRun(saved.id)?.attempts[0][0].apiMetrics?.executionLimits, limits)
  store.saveModelApi({ ...draft, executionLimits: {} }, undefined, api.id)
  assert.deepEqual(store.modelApis().find(profile => profile.id === other.id)?.executionLimits, { rounds: 7 })
  final = true
  await workflow.retry(saved.id, false)
  await workflow.waitForCleanup()
  const retried = store.getRun(saved.id)
  assert.equal(retried?.status, 'succeeded')
  assert.deepEqual(retried?.attempts[0].map(attempt => attempt.apiMetrics?.executionLimits), [limits, {}])
  assert.equal(send.mock.callCount(), 2)
})

test('Anthropic 未配置单轮输出上限时，每次尝试只查询一次模型上限', async t => {
  let reads = 0
  const agent = session(() => {}, async () => { reads++; return {} }, { provider: 'anthropic', model: 'claude-fixture' })
  const send = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/models/claude-fixture')) return Response.json({ max_tokens: 46_000 })
    assert.equal(JSON.parse(String(init.body)).max_tokens, 46_000)
    return Response.json({ content: [{ type: 'text', text: reads < 1 ? '{"tool":"list_context"}' : '已核对。' }], stop_reason: 'end_turn' })
  })
  assert.equal(await agent.prompt('核对资料'), '已核对。')
  assert.equal(send.mock.callCount(), 3)
  assert.equal(agent.metrics.rounds, 2)
})
