import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { resolve } from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import type { Run } from '../shared/contracts.ts'
import type { StorageCleanupResult, StorageUsage } from '../shared/storage-management.ts'
import { api } from '../server/http/api.ts'
import type { ApiDeps } from '../server/http/api.ts'
import { Store } from '../server/storage/index.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { loadPreferences } from '../server/preferences.ts'
import { createBackup, prepareRestore } from '../server/storage/backup.ts'
import { harness } from './support.ts'

test('在线备份能在独立目录恢复项目、任务、模板、偏好和加密凭据，并拒绝损坏副本', async t => {
  const h = await harness()
  t.after(h.cleanup)
  const active = resolve(h.dir, 'active')
  const destination = resolve(h.dir, 'backup-output')
  await mkdir(destination)
  const store = new Store(resolve(active, 'workbench.sqlite'))
  try {
    const project = store.saveConfig('projects', { name: '备份项目', description: '', directory: h.project, testCommand: null })
    const profile = store.saveModelApi({ provider: 'openai', model: 'fixture' }, 'fixture-key')
    const account = store.saveAccount({ name: '资料账户', origin: 'https://example.test', type: 'bearer',
      credentialSource: 'saved', username: '', header: '', secretEnv: '', usage: '' }, 'fixture-password')
    const run: Run = { id: 'backup-task', title: '备份任务', brief: '', templateName: '', project,
      status: 'running', createdAt: '2026-12-10T00:00:00Z', updatedAt: '2026-12-10T00:00:00Z',
      stageIndex: 0, attempts: [], stages: [], pending: [], resources: [], accounts: [] }
    store.saveRun(run)
    store.appendOutput(run, 'agent_text', 'chunk', { text: '尚未写入批次的输出' })
    const backup = await createBackup(store, destination, { ...defaultPreferences, dataDirectory: active, theme: 'dark' })
    const restored = await prepareRestore(backup.directory, destination)
    assert.equal(restored.counts.projects, 1)
    assert.equal(restored.counts.runs, 1)
    assert.ok(restored.counts.templates > 0)
    assert.equal(restored.counts.credentials, 2)
    assert.notEqual(backup.directory, restored.directory)
    assert.deepEqual(loadPreferences(restored.preferencesFile, active), { ...defaultPreferences, dataDirectory: restored.directory, theme: 'dark' })
    const copy = new Store(resolve(restored.directory, 'workbench.sqlite'))
    try {
      assert.equal(copy.getConfig('projects', project.id)?.name, project.name)
      assert.equal(copy.getRun(run.id)?.title, run.title)
      assert.ok(copy.history(run.id, 0).some(event => event.kind === 'agent_text'))
      assert.equal(copy.modelApiKey(profile.id), 'fixture-key')
      assert.equal(copy.readAccountPassword(account), 'fixture-password')
    } finally { copy.close() }
    assert.equal(store.getRun(run.id)?.status, 'running')
    const contents = await readFile(backup.preferencesFile)
    await writeFile(backup.preferencesFile, Buffer.concat([contents, Buffer.from('corrupted')]))
    const before = await readdir(destination)
    await assert.rejects(prepareRestore(backup.directory, destination), /备份校验失败/)
    assert.deepEqual(await readdir(destination), before)
  } finally { store.close() }
})

test('存储管理仅清理已结束任务选中的类别，保留轮次、用量和变更列表', async t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const url = new URL('http://localhost/api/storage')
  const deps = { store: () => store, workflow: () => ({ hasWork: () => false }) } as ApiDeps
  const date = '2026-12-08T00:00:00Z'
  const path = 'src/example.ts'
  const fileChanges = { coverage: 'workspace', total: 1, files: [{ path, kind: 'modified' }] } as const
  const run: Run = { id: 'finished', title: '完成', brief: '', templateName: '', createdAt: date, updatedAt: date,
    status: 'succeeded', started: true, stageIndex: 0, stages: [], pending: [], resources: [], accounts: [],
    attempts: [[{ number: 1, startedAt: date, status: 'succeeded', fileChanges: { ...fileChanges, files: [...fileChanges.files] } }]],
    project: { id: 'project', name: '项目', description: '', directory: process.cwd(), testCommand: null } }
  const active = { ...run, id: 'active', status: 'running' } satisfies Run
  const draft = { ...run, id: 'draft', status: 'saved', started: false } satisfies Run
  for (const item of [run, active, draft]) store.saveRun(item)
  const preview = { lines: [{ kind: 'added', text: '新增内容' }] }
  const insertPreview = store.db.prepare('INSERT INTO run_file_previews (run_id, stage, attempt, path, json) VALUES (?, 0, 1, ?, ?)')
  for (const item of [run, active, draft]) {
    insertPreview.run(item.id, path, JSON.stringify(preview))
    store.append(item, 'native', 'session/update', { text: '调试信息' })
  }
  const output = store.append(run, 'agent_text', 'chunk', { text: '任务输出' })
  const usage = store.append(run, 'native', 'thread/tokenUsage/updated', {})
  const acpUsage = store.append(run, 'native', 'session/update', { update: { sessionUpdate: 'usage_update' } })
  const turn = store.append(run, 'native', 'turn/completed', { turn: { id: 'legacy' } })
  store.saveRun(run)
  const trailing = store.append(run, 'native', 'stderr', { text: '进程退出' })

  async function request<T>(method: string, body?: unknown) {
    const input = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : [])
    const req = Object.assign(input, { method, headers: { 'content-type': 'application/json' } }) as unknown as IncomingMessage
    let result: T | undefined
    const res = { writeHead() {}, end(json: string) { result = JSON.parse(json) } } as unknown as ServerResponse
    await api(deps, req, res, url, ['api', 'storage'])
    return result!
  }

  const dataDirectory = resolve(store.dataDirectory)
  const initial = await request<StorageUsage>('GET')
  assert.equal(initial.cleanup['native-events'].records, 2)
  assert.equal(initial.cleanup['file-previews'].records, 1)
  await assert.rejects(request('POST', { action: 'clean', dataDirectory, kinds: ['all'] }), /Invalid option/)
  await assert.rejects(request('POST', { action: 'clean', dataDirectory: resolve(dataDirectory, 'other'), kinds: ['native-events'] }), /数据目录已切换/)
  await assert.rejects(request('POST', { action: 'compact', dataDirectory }), /请等任务结束/)

  const raw = await request<StorageCleanupResult>('POST', { action: 'clean', dataDirectory, kinds: ['native-events'] })
  assert.equal(raw.deleted, 2)
  assert.equal(raw.usage.cleanup['native-events'].bytes, 0)
  assert.deepEqual(store.conversationEvents(run.id), [turn])
  const events = store.history(run.id, 0)
  assert.ok(!events.some(event => event.seq === trailing.seq))
  assert.deepEqual(events.filter(event => [output.seq, usage.seq, acpUsage.seq].includes(event.seq)), [output, usage, acpUsage])
  assert.deepEqual(store.filePreview(run.id, 0, 1, path), preview)

  const files = await request<StorageCleanupResult>('POST', { action: 'clean', dataDirectory, kinds: ['file-previews'] })
  assert.equal(files.deleted, 1)
  assert.equal(store.filePreview(run.id, 0, 1, path), null)
  assert.deepEqual(store.getRun(run.id)?.attempts[0][0].fileChanges, fileChanges)
  for (const item of [active, draft]) {
    assert.deepEqual(store.filePreview(item.id, 0, 1, path), preview)
    assert.ok(store.history(item.id, 0).some(event => event.kind === 'native'))
  }
  assert.equal((await request<StorageCleanupResult>('POST', { action: 'clean', dataDirectory, kinds: ['native-events', 'file-previews'] })).deleted, 0)
  store.saveRun({ ...active, status: 'succeeded' })
  const compacted = await request<{ usage: StorageUsage; checkpointPending: boolean }>('POST', { action: 'compact', dataDirectory })
  assert.equal(compacted.checkpointPending, false)
  assert.equal(compacted.usage.reusableBytes, 0)
})
