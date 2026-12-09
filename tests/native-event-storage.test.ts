import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Run } from '../shared/contracts.ts'
import { Store } from '../server/storage/index.ts'
import { initializeStorage } from '../server/storage/migrations.ts'

test('原始事件和展示事件独立迁移，历史分页、用量和旧版轮次保持一致', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const date = '2026-12-08T00:00:00.000Z'
  const run: Run = { id: 'old', title: '旧任务', brief: '', templateName: '', createdAt: date, updatedAt: date,
    status: 'succeeded', started: true, stageIndex: 0, stages: [], attempts: [], pending: [], resources: [], accounts: [],
    project: { id: 'project', name: '项目', description: '', directory: process.cwd(), testCommand: null } }
  const other = { ...run, id: 'active', status: 'running' } satisfies Run
  store.saveRun(run)
  store.saveRun(other)
  const data = { text: '多行输出\n'.repeat(230) }
  for (let i = 0; i < 310; i++) {
    store.append(run, 'native', 'session/update', data)
    if (i % 17 === 0) store.append(run, 'agent_text', 'chunk', { text: `第 ${i} 段 🧪` })
    if (i % 31 === 0) store.append(run, 'agent_item', 'tool_call_update', { text: '工具输出' })
  }
  const usage = store.append(run, 'native', 'session/update', { update: { sessionUpdate: 'usage_update' } })
  const codexUsage = store.append(run, 'native', 'thread/tokenUsage/updated', {})
  const completed = store.append(run, 'native', 'turn/completed', { turn: { id: 'legacy' } })
  const active = store.append(other, 'native', 'session/update', data)
  const activeOutput = store.append(other, 'agent_text', 'chunk', { text: '仍在运行' })
  const expected = store.history(run.id, 0)
  const expectedSize = store.attemptHistorySize(run.id, 0, 0)
  initializeStorage(store)
  initializeStorage(store)

  assert.ok(Number(store.db.prepare('SELECT count(*) AS count FROM run_native_event_blocks WHERE run_id = ?')
    .get(run.id)?.count) > 1)
  assert.ok(store.db.prepare('SELECT seq FROM run_events WHERE seq = ?').get(active.seq))
  assert.ok(store.db.prepare('SELECT seq FROM run_events WHERE seq = ?').get(activeOutput.seq))
  assert.ok(store.db.prepare('SELECT 1 FROM run_display_event_blocks WHERE run_id = ?').get(run.id))
  assert.equal(store.attemptHistorySize(run.id, 0, 0), expectedSize)
  assert.equal(store.attemptHistorySize(run.id, 0, 1), 0)
  assert.deepEqual(store.conversationEvents(run.id), [completed])
  const { seq: _acpSeq, ...acp } = usage
  const { seq: _codexSeq, ...codex } = codexUsage
  assert.deepEqual([...store.sessionUsageEvents(run.id, 0, 0)], [codex, acp])
  for (const limit of [1, 21, 100, 500, -1]) {
    const replayed = []
    for (let after = 0;;) {
      const page = store.history(run.id, after, limit)
      if (!page.length) break
      replayed.push(...page)
      after = page.at(-1)!.seq
    }
    assert.deepEqual(replayed, expected)
  }

  store.appendOutput(other, 'native', 'session/update', data)
  store.saveRun({ ...other, status: 'failed' })
  assert.equal(store.db.prepare('SELECT 1 FROM run_events WHERE seq = ?').get(active.seq), undefined)
  assert.deepEqual(store.history(other.id, 0).filter(event => event.kind === 'native').map(event => event.data), [data, data])
  store.saveRun(other)
  const retry = store.append(other, 'native', 'session/update', data)
  const firstSize = store.attemptHistorySize(other.id, 0, 0)
  const retryOutput = store.append(other, 'agent_item', 'tool_call_update', { text: '续改输出' })
  const retrySize = store.attemptHistorySize(other.id, 0, 0)
  assert.ok(retrySize > firstSize)
  assert.ok(retry.seq > completed.seq)
  store.saveRun({ ...other, status: 'succeeded' })
  assert.deepEqual(store.history(other.id, retry.seq - 1)[0], retry)
  assert.deepEqual(store.history(other.id, retry.seq, 1), [retryOutput])
  assert.equal(store.attemptHistorySize(other.id, 0, 0), retrySize)
})
