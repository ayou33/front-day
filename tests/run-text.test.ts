import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { RunEvent } from '../shared/contracts.ts'
import { createRunLog, stageLogKey, turnLogKey } from '../src/run/run-log.ts'
import { createTimeline, timeline, transcriptMessages } from '../src/run/run-text.ts'

function event(seq: number, kind: RunEvent['kind'], data: unknown, name = ''): RunEvent {
  return { seq, kind, data, stageIndex: 0, attempt: 1, at: '', name }
}

test('当前轮按事件切换思考和输出信号，轮次结束后清除', () => {
  const log = createRunLog()
  const key = stageLogKey(0, 1)
  const append = (update: RunEvent) => log.append([update]).logs.get(key)?.activity

  assert.equal(append(event(1, 'turn', {}, 'started')), 'thinking')
  assert.equal(append(event(2, 'agent_text', { id: 'message', text: '开始检查' }, 'api/delta')), 'output')
  assert.equal(append(event(3, 'agent_item', { type: 'reasoning' }, 'item/started')), 'thinking')
  assert.equal(append(event(4, 'agent_item', { status: 'in_progress' }, 'tool_call')), 'executing')
  assert.equal(append(event(5, 'agent_item', { content: { text: '核对结果' } }, 'agent_thought_chunk')), 'thinking')
  assert.equal(append(event(6, 'agent_text', { id: 'result', text: '已完成' }, 'agent_message_chunk')), 'output')
  assert.equal(append(event(7, 'agent_item', {}, 'usage_update')), 'output')
  assert.equal(append(event(8, 'turn', { turn: 1 }, 'finished')), undefined)
  assert.equal(append(event(9, 'agent_text', { id: 'result', text: '迟到的事件' })), undefined)
  assert.equal(append(event(10, 'turn', {}, 'started')), 'thinking')
  assert.equal(append(event(11, 'agent_text', { text: '新一轮' })), 'output')
  assert.equal(append({ ...event(12, 'turn', {}, 'started'), attempt: 2 }), 'output')
  assert.equal(log.append([]).logs.get(stageLogKey(0, 2))?.activity, 'thinking')
})

test('Cursor 审批里的方案在回复后仍可按轮回看', () => {
  const log = createRunLog()
  const first = { id: 'number:5', type: 'approval', title: '实现方案', detail: '# 原始方案正文',
    choices: [{ id: 'accepted' }, { id: 'rejected' }] }
  const second = { ...first, id: 'number:6', title: '补充方案', detail: '# 补充内容' }
  const ordinary = { ...first, id: 'number:4', title: '普通授权', choices: [{ id: 'allow_once' }] }
  log.append([event(1, 'turn', {}, 'started'), event(2, 'state', { pending: [ordinary, first] })])
  const recorded = log.append([
    event(3, 'state', { pending: [ordinary, first] }),
    event(4, 'state', { pending: [first, second] }),
    event(5, 'state', { pending: [] }),
    event(6, 'turn', { turn: 1 }, 'finished'),
    event(7, 'turn', {}, 'started'),
    event(8, 'agent_text', { text: '后续执行' }),
  ])
  for (const key of [stageLogKey(0, 1), turnLogKey(1)]) {
    const messages = transcriptMessages(recorded.logs.get(key)?.frames ?? [])
    assert.deepEqual(messages.filter(frame => frame.kind === 'cursor_plan').map(({ id, title, text }) => [id, title, text]), [
      [2, '实现方案', '# 原始方案正文'], [4, '补充方案', '# 补充内容'],
    ])
  }
  assert.deepEqual(recorded.logs.get(turnLogKey(7))?.frames.map(frame => frame.kind), ['agent_text'])
})

test('历史会话响应只展示原有摘要，保留事件中的分段诊断数据', () => {
  const data = {
    method: 'session/load', elapsedMs: 4935, historyUpdates: 421, lastUpdateMs: 4935,
    dispatchedMs: 4, stdinWrittenMs: 4, firstStdoutMs: 4851, firstUpdateMs: 4855,
    text: 'session/load · 4.93 秒 · 提交给进程管理器 4 ms · 确认写入 Agent stdin 4 ms',
  }
  const [frame] = timeline([event(1, 'system', data, 'Agent 会话请求已响应')])
  assert.equal(frame.text, 'session/load · 4.93 秒 · 历史回放 421 条更新 · 最后一条在第 4.93 秒')
  assert.equal(frame.data.historyUpdates, 421)
  assert.equal(frame.data.firstStdoutMs, undefined)
  assert.equal(frame.data.text, frame.text)
  assert.equal(data.firstStdoutMs, 4851)
})

test('流式片段按消息合并，最终消息替换同 id 的片段', () => {
  const frames = timeline([
    event(11, 'agent_text', { id: 'progress', text: '检查中' }),
    event(12, 'agent_text', { id: 'final', text: '报名表单' }),
    event(13, 'system', { text: '检查结束' }),
    event(14, 'agent_text', { id: 'final', text: '已完成' }),
    event(15, 'agent_text', { id: 'final', text: '报名表单已完成', replace: true }),
  ])
  assert.deepEqual(frames.map(frame => frame.id), [11, 12, 13, 14])
  assert.equal(frames[1].text, '报名表单')
  assert.equal(frames[3].text, '报名表单已完成')
})

test('自动授权记录保留在时间线中，同一条 Agent 正文保持连续', () => {
  const frames = timeline([
    event(1, 'agent_text', { id: 'turn-1', text: 'F' }, 'agent_message_chunk'),
    event(2, 'system', { text: 'Cursor 权限请求' }, '自动允许授权'),
    event(3, 'agent_text', { id: 'turn-1', text: 'igma' }, 'agent_message_chunk'),
    event(4, 'system', { text: 'Cursor 权限请求' }, '自动拒绝授权'),
    event(5, 'agent_text', { id: 'turn-1', text: ' MCP 已确认可用。' }, 'agent_message_chunk'),
    event(6, 'agent_item', { toolCallId: 't1' }, 'tool_call'),
    event(7, 'agent_text', { id: 'turn-1', text: '工具调用后的输出' }, 'agent_message_chunk'),
    event(8, 'turn', {}, 'started'),
    event(9, 'agent_text', { id: 'turn-1', text: '新一轮输出' }, 'agent_message_chunk'),
  ])
  assert.deepEqual(frames.map(frame => frame.id), [1, 2, 4, 6, 7, 9])
  assert.equal(frames[0].text, 'Figma MCP 已确认可用。')
  assert.equal(frames[1].title, '自动允许授权')
  assert.equal(frames[2].title, '自动拒绝授权')
})

test('执行过程把相同消息合并到首条，实时更新次数并保留不同消息', () => {
  const projection = createTimeline()
  const approval = (seq: number) => event(seq, 'system', { text: 'Cursor 权限请求', requestId: seq }, '自动允许授权')
  projection.append(approval(1))
  projection.append(event(2, 'agent_text', { id: 'first', text: '检查中' }))
  projection.append(approval(3))
  const before = transcriptMessages(projection.read())
  projection.append(event(4, 'system', { text: 'Codex 权限请求' }, '自动允许授权'))
  projection.append(event(5, 'system', { text: 'Cursor 权限请求' }, '自动拒绝授权'))
  projection.append(approval(6))
  projection.append(event(7, 'agent_text', { id: 'second', text: '检查' }))
  projection.append(event(8, 'agent_text', { id: 'second', text: '中' }))
  projection.append(event(9, 'test_result', { code: 0 }, '测试结果'))
  projection.append(event(10, 'test_result', { code: 1 }, '测试结果'))

  const original = projection.read()
  const messages = transcriptMessages(original)
  assert.deepEqual(messages.map(({ id, occurrences }) => [id, occurrences]), [
    [1, 3], [2, 2], [4, undefined], [5, undefined], [9, undefined], [10, undefined],
  ])
  assert.equal(before[0].occurrences, 2)
  assert.equal(original.length, 9)
  assert.ok(original.every(frame => frame.occurrences === undefined))
})

test('连续的思考分片会合并为一条思考摘要，跨工具调用时保持时序分段', () => {
  const frames = timeline([
    event(1, 'agent_item', { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '先查看' } }, 'agent_thought_chunk'),
    event(2, 'agent_item', { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '目录结构' } }, 'agent_thought_chunk'),
    event(3, 'agent_item', { sessionUpdate: 'tool_call', toolCallId: 't1', title: '列出文件', status: 'in_progress' }, 'tool_call'),
    event(4, 'agent_item', { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' }, 'tool_call_update'),
    event(5, 'agent_item', { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '再检查测试' } }, 'agent_thought_chunk'),
  ])
  assert.equal(frames.length, 3)
  assert.equal(frames[0].text, '先查看目录结构')
  assert.equal(frames[1].data.title, '列出文件')
  assert.equal(frames[1].data.status, 'completed')
  assert.equal(frames[1].data.sessionUpdate, 'tool_call')
  assert.equal(frames[2].text, '再检查测试')
})

test('命令输出流式分片并入对应工具项，不重复生成实时输出卡片', () => {
  const frames = timeline([
    event(1, 'agent_item', { id: 'cmd-1', type: 'commandExecution', command: 'pnpm build', status: 'inProgress' }, 'item/started'),
    event(2, 'agent_item', { itemId: 'cmd-1', delta: 'tsc ' }, 'item/commandExecution/outputDelta'),
    event(3, 'agent_item', { itemId: 'cmd-1', delta: 'ok\n' }, 'item/commandExecution/outputDelta'),
    event(4, 'agent_item', { id: 'cmd-1', type: 'commandExecution', status: 'completed', aggregatedOutput: 'tsc ok\n' }, 'item/completed'),
  ])
  assert.equal(frames.length, 1)
  assert.equal(frames[0].text, 'tsc ok\n')
  assert.equal(frames[0].data.command, 'pnpm build')
  assert.equal(frames[0].data.status, 'completed')
})

test('过滤无操作意义的 ACP 会话元信息更新，并合并重复的计划与差异快照', () => {
  const frames = timeline([
    event(1, 'agent_item', { sessionUpdate: 'available_commands_update', availableCommands: [] }, 'available_commands_update'),
    event(2, 'agent_item', { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'echo' } }, 'user_message_chunk'),
    event(3, 'agent_item', { sessionUpdate: 'plan', entries: [{ content: '第一步', status: 'in_progress' }] }, 'plan'),
    event(4, 'agent_item', { sessionUpdate: 'plan', entries: [{ content: '第一步', status: 'completed' }] }, 'plan'),
    event(5, 'agent_item', { diff: 'diff v1' }, 'turn/diff/updated'),
    event(6, 'agent_item', { diff: 'diff v2' }, 'turn/diff/updated'),
    event(7, 'agent_item', { sessionUpdate: 'tool_call_update', toolCallId: 't-only', status: 'completed' }, 'tool_call_update'),
  ])
  assert.equal(frames.length, 3)
  assert.deepEqual(frames[0].data.entries, [{ content: '第一步', status: 'completed' }])
  assert.equal(frames[1].data.diff, 'diff v2')
  assert.equal(frames[2].title, 'tool_call_update')
})
