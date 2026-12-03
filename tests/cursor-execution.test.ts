import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { conversationTurns } from '../server/run/conversation-branches.ts'
import { Store } from '../server/storage/index.ts'
import { Workflow } from '../server/run/workflow.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { harness } from './support.ts'

const cursorError = 'Error: RetriableError: [resource_exhausted] Error'

test('Cursor 以普通回复返回执行错误时，任务失败并可重试', async t => {
  const h = await harness()
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => {
    await workflow.close()
    store.close()
    await h.cleanup()
  })
  const project = store.saveConfig('projects', { name: '测试项目', directory: h.project, description: '', testCommand: null })
  const engine = store.saveConfig('engines', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const { id } = await workflow.dispatch({ requestId: randomUUID(), projectId: project.id, engineId: engine.id,
    goal: 'FIXTURE_CURSOR_RETRIABLE_ERROR', brief: '' })
  await workflow.waitForCleanup()

  const failed = workflow.requireRun(id)
  assert.equal(failed.status, 'failed', failed.error)
  assert.equal(failed.error, cursorError)
  assert.equal(failed.attempts[0][0].status, 'failed')
  assert.equal(failed.attempts[0][0].error, cursorError)
  assert.equal(failed.attempts[0][0].output, undefined)
  assert.ok(store.history(id, 0).some(event => event.kind === 'agent_text' && JSON.stringify(event.data).includes(cursorError)))
  assert.equal((store.conversationEvents(id).at(-1)?.data as { status?: string })?.status, 'failed')

  await writeFile(join(h.project, 'cursor-recovered.flag'), '')
  await workflow.retry(id)
  await workflow.waitForCleanup()

  const retried = workflow.requireRun(id)
  assert.equal(retried.status, 'succeeded', retried.error)
  assert.equal(retried.error, undefined)
  assert.deepEqual(retried.attempts[0].map(attempt => attempt.status), ['failed', 'succeeded'])
  assert.ok(retried.attempts[0][1].output?.includes(cursorError))
})

test('历史 Cursor 错误任务在打开数据库时修正状态并恢复重试', async t => {
  const h = await harness()
  const database = join(h.dir, 'workbench.sqlite')
  let store = new Store(database)
  let workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => {
    await workflow.close()
    store.close()
    await h.cleanup()
  })
  const project = store.saveConfig('projects', { name: '测试项目', directory: h.project, description: '', testCommand: null })
  const engine = store.saveConfig('engines', { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  async function legacyRun(output: string, engineId = engine.id) {
    const run = await workflow.dispatch({ requestId: randomUUID(), projectId: project.id, engineId,
      goal: 'FIXTURE_CURSOR_RETRIABLE_ERROR', brief: '', start: false })
    run.started = true
    run.attempts[0].push({ number: 1, status: 'succeeded', startedAt: run.createdAt, endedAt: run.createdAt, output,
      acceptance: { status: 'unchecked', message: '此阶段未配置自动验收' } })
    store.saveRun(run)
    const turn = store.append(run, 'turn', 'started', { text: run.goal }).seq
    store.append(run, 'agent_text', 'agent_message_chunk', { id: 'turn-1', text: `\n\n${output}` })
    store.append(run, 'native', 'session/prompt:result', { stopReason: 'end_turn' })
    store.append(run, 'turn', 'finished', { turn, text: output, status: 'succeeded' })
    run.status = 'succeeded'
    store.saveRun(run)
    return run
  }
  const erroneous = await legacyRun(cursorError)
  const quoted = await legacyRun(`已处理。此前的错误记录：\n\n\`\`\`text\n${cursorError}\n\`\`\``)
  const otherEngine = await legacyRun(cursorError, 'codex-default')
  store.close()
  const legacy = new DatabaseSync(database)
  try { legacy.prepare('DELETE FROM settings WHERE key = ?').run('cursor-execution-errors-v1') }
  finally { legacy.close() }

  store = new Store(database)
  const repaired = store.getRun(erroneous.id)!
  assert.equal(repaired.status, 'failed')
  assert.equal(repaired.error, cursorError)
  assert.equal(repaired.updatedAt, erroneous.updatedAt)
  assert.deepEqual(repaired.attempts[0][0], { number: 1, status: 'failed', startedAt: erroneous.createdAt,
    endedAt: erroneous.createdAt, error: cursorError })
  assert.equal(store.summaries().find(item => item.id === repaired.id)?.status, 'failed')
  assert.equal(conversationTurns(store, repaired).at(-1)?.status, 'failed')
  const events = store.history(repaired.id, 0)
  assert.ok(events.some(event => event.kind === 'agent_text' && JSON.stringify(event.data).includes(cursorError)))
  assert.equal(store.getRun(quoted.id)?.status, 'succeeded')
  assert.equal(store.getRun(otherEngine.id)?.status, 'succeeded')

  store.close()
  store = new Store(database)
  assert.deepEqual(store.history(repaired.id, 0), events)
  workflow = new Workflow(store, () => defaultPreferences, () => '')
  await writeFile(join(h.project, 'cursor-recovered.flag'), '')
  await workflow.retry(repaired.id)
  await workflow.waitForCleanup()
  const retried = workflow.requireRun(repaired.id)
  assert.equal(retried.status, 'succeeded', retried.error)
  assert.deepEqual(retried.attempts[0].map(attempt => attempt.status), ['failed', 'succeeded'])
})
