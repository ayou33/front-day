import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Engine } from '../shared/contracts.ts'
import { checkEngine } from '../server/executors/local/connections.ts'
import { EngineSession } from '../server/executors/local/session.ts'
import { Store } from '../server/storage/index.ts'
import { initializeStorage } from '../server/storage/migrations.ts'
import { harness } from './support.ts'

test('Antigravity 默认配置会补入既有数据库，已删除的配置不会被重复创建', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const id = 'antigravity-default'
  assert.equal(store.getConfig('engines', id)?.provider, 'antigravity')
  store.db.prepare('DELETE FROM configs WHERE kind = ? AND id = ?').run('engines', id)
  store.db.prepare('DELETE FROM settings WHERE key = ?').run('antigravity-engine-v1')
  const existing = store.listConfig('engines')

  initializeStorage(store)
  assert.equal(store.getConfig('engines', id)?.provider, 'antigravity')
  assert.deepEqual(store.listConfig('engines').filter(engine => engine.id !== id), existing)

  store.db.prepare('DELETE FROM configs WHERE kind = ? AND id = ?').run('engines', id)
  initializeStorage(store)
  assert.equal(store.getConfig('engines', id), undefined)
})

test('Antigravity 检查 ACP 登录，使用开发与规划模式，并恢复已有会话', async t => {
  const h = await harness()
  t.after(h.cleanup)
  const engine: Engine = { id: 'antigravity-default', name: 'Antigravity', provider: 'antigravity',
    executable: h.wrappers.antigravity, model: '', mode: 'agent' }
  const health = await checkEngine(engine, h.project)
  assert.equal(health.sessionReady, true, health.message)
  const hooks = { emit() {}, request() {}, resolved() {} }
  const signal = AbortSignal.timeout(10_000)
  const session = new EngineSession(engine, engine.executable, h.project, [], hooks)
  try {
    await session.start(signal)
    assert.equal(await session.prompt('开发任务'), 'Antigravity 结果 · 已处理 · default')
  } finally { await session.close() }

  const resumed = new EngineSession({ ...engine, mode: 'ask' }, engine.executable, h.project, [], hooks)
  try {
    await resumed.start(signal, session.sessionId)
    assert.equal(resumed.sessionId, session.sessionId)
    assert.equal(await resumed.prompt('梳理需求'), 'Antigravity 结果 · 已处理 · plan')
  } finally { await resumed.close() }

  await writeFile(join(h.project, 'antigravity-signed-out.flag'), '')
  const signedOut = await checkEngine(engine, h.project)
  assert.equal(signedOut.auth, 'required')
  assert.match(signedOut.message ?? '', /agy acp --login/)
})
