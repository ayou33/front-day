import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { RunEvent } from '../shared/contracts.ts'
import { classifyRawEvent, groupRawEvents } from '../src/run/raw-events.ts'

function native(seq: number, name: string, data: unknown, at = '2026-11-30T10:00:00Z'): RunEvent {
  return { seq, kind: 'native', name, data, stageIndex: 0, attempt: 1, at }
}

test('原始事件分类并提取摘要预览', () => {
  const acpTool = classifyRawEvent(native(1, 'session/update', {
    update: { sessionUpdate: 'tool_call', title: '读取配置', status: 'in_progress' },
  }))
  assert.equal(acpTool.category, 'tool')
  assert.equal(acpTool.subtype, 'tool_call')
  assert.equal(acpTool.summary, '读取配置 · in_progress')

  const acpCommands = classifyRawEvent(native(2, 'session/update', {
    update: { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'help' }, { name: 'plan' }] },
  }))
  assert.equal(acpCommands.category, 'meta')
  assert.equal(acpCommands.summary, '2 个可用命令')

  const codexTurn = classifyRawEvent(native(3, 'turn/completed', {
    turn: { id: 'turn-1', status: 'completed' },
  }))
  assert.equal(codexTurn.category, 'lifecycle')
  assert.equal(codexTurn.summary, 'completed · turn-1')
})

test('开启合并连续分片时折叠相邻同类型流式事件，保留逐条原始数据', () => {
  const events = [
    native(1, 'turn/started', { turn: { id: 't1', status: 'inProgress' } }),
    native(2, 'item/agentMessage/delta', { itemId: 'm1', delta: '你好，' }),
    native(3, 'item/agentMessage/delta', { itemId: 'm1', delta: '世界' }),
    native(4, 'item/completed', { item: { id: 'm1', type: 'agentMessage', text: '你好，世界' } }),
    native(5, 'stderr', { text: 'warn 1\n' }),
    native(6, 'stderr', { text: 'warn 2\n' }),
    native(7, 'session/update', { update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '单独一条' } } }),
  ]

  const folded = groupRawEvents(events, true)
  assert.equal(folded.length, 5)
  assert.equal(folded[0].kind, 'single')
  assert.equal(folded[1].kind, 'group')
  if (folded[1].kind === 'group') {
    assert.equal(folded[1].events.length, 2)
    assert.equal(folded[1].combinedText, '你好，世界')
    assert.equal(folded[1].firstSeq, 2)
    assert.equal(folded[1].lastSeq, 3)
  }
  assert.equal(folded[2].kind, 'single')
  assert.equal(folded[3].kind, 'group')
  if (folded[3].kind === 'group') {
    assert.equal(folded[3].combinedText, 'warn 1\nwarn 2\n')
  }
  assert.equal(folded[4].kind, 'single')

  const unfolded = groupRawEvents(events, false)
  assert.equal(unfolded.length, 7)
  assert.ok(unfolded.every(entry => entry.kind === 'single'))
})
