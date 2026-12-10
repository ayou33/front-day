import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { defaultPreferences } from '../shared/preferences.ts'
import { dispatchSchema } from '../shared/schemas.ts'
import { readOnlyOutputs } from '../server/run/continuation-context.ts'
import { Store } from '../server/storage/index.ts'
import { Workflow } from '../server/run/workflow.ts'

test('交接旧的只读流水线原稿，保留完整长稿并显式切换写入模式', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => 'http://127.0.0.1:4317')
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: '示例项目', directory: process.cwd(), description: '', testCommand: null })
  const engine = store.saveConfig('engines', { name: '本机引擎', provider: 'codex', executable: '', model: '', mode: 'ask' })
  const input = { projectId: project.id, engineId: engine.id, taskType: 'requirements', brief: '', start: false } as const
  const parent = await workflow.dispatch({ ...input, requestId: randomUUID(), templateId: 'requirements-brief', goal: '整理需求' })
  const shortDraft = '已确认的报名规则'
  const longDraft = `# 开发文档\n${'完整需求正文'.repeat(2400)}\n## 验收步骤`
  parent.stages[1].engine!.mode = 'ask'
  parent.stageIndex = 1
  parent.status = 'succeeded'
  parent.started = true
  parent.attempts = [
    [{ number: 1, status: 'succeeded', startedAt: parent.createdAt, output: shortDraft }],
    [{ number: 1, status: 'succeeded', startedAt: parent.createdAt, output: longDraft, sessionId: 'native-session',
      handoff: { changes: '已完成需求预览', constraints: '', files: '', verification: '' } }],
  ]
  store.saveRun(parent)
  const continuation = { parentId: parent.id, mode: 'handoff', write: true } as const
  const followup = { ...input, goal: '按原稿写入 docs/requirements/signup.md' }
  const resumed = await workflow.dispatch({ ...followup, requestId: randomUUID(), continuation: { parentId: parent.id, mode: 'resume' } })
  assert.equal(resumed.stages[0].engine?.mode, 'ask')
  assert.equal(dispatchSchema.safeParse({ ...followup, requestId: randomUUID(), continuation: { ...continuation, mode: 'resume' } }).success, false)
  const write = await workflow.dispatch(dispatchSchema.parse({ ...followup, requestId: randomUUID(), continuation }))
  assert.equal(write.stages[0].engine?.mode, 'agent')
  const { text: prompt, context } = await workflow.previewPrompt(write.id, 0)
  assert.equal(context.items.find(item => item.id === 'output:0:1')?.status, 'on-demand')
  assert.equal(context.items.find(item => item.id === 'output:1:1')?.status, 'excerpt')
  assert.match(prompt, /已完成需求预览/)
  assert.match(prompt, /全文入口（按需读取）.*output%3A0%3A1/)
  assert.match(prompt, /全文入口（下方为节选）/)
  assert.match(prompt, /output%3A1%3A1\?stage=0/)
  assert.doesNotMatch(prompt, /## 验收步骤/)
  assert.deepEqual(await workflow.readContext(write.id, 0, 'output:1:1'), {
    id: 'output:1:1', label: '只读产出 · 写入 Agent 开发文档 · 第 1 次尝试', value: longDraft,
  })
  const index = await workflow.readContext(write.id, 0)
  assert.ok(Array.isArray(index) && index.some(item => item.id === 'output:1:1'))
  const earlier = await workflow.readContext(write.id, 0, 'output:0:1')
  assert.ok('value' in earlier && earlier.value === shortDraft)
  await assert.rejects(workflow.readContext(write.id, 0, 'output:1:2'), /找不到关联的上下文条目/)

  const unlinked = await workflow.dispatch({ ...followup, requestId: randomUUID() })
  await assert.rejects(workflow.readContext(unlinked.id, 0, 'output:1:1'), /找不到关联的上下文条目/)

  const turn = store.append(parent, 'turn', 'started', { text: '补充需求' })
  store.append(parent, 'turn', 'finished', { turn: turn.seq, status: 'succeeded', text: '第一轮草稿' })
  const correction = store.append(parent, 'turn', 'started', { text: '补充验收条件' })
  store.append(parent, 'turn', 'finished', { turn: correction.seq, status: 'succeeded', text: '补充的验收条件' })
  assert.deepEqual(readOnlyOutputs(parent, store.conversationEvents(parent.id)).map(item => item.value),
    [shortDraft, '第一轮草稿', '补充的验收条件'])
  assert.match((await workflow.previewPrompt(write.id, 0)).text, /已确认的报名规则[\s\S]*第一轮草稿[\s\S]*补充的验收条件/)
})
