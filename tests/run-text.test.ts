import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { RunEvent } from '../shared/contracts.ts'
import { timeline } from '../src/run/run-text.ts'

function event(seq: number, kind: RunEvent['kind'], data: unknown): RunEvent {
  return { seq, kind, data, stageIndex: 0, attempt: 1, at: '', name: '' }
}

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