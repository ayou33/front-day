import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { api } from '../server/http/api.ts'
import type { ApiDeps } from '../server/http/api.ts'
import { fileChangePreview, previewText } from '../server/run/file-preview.ts'
import { Workflow } from '../server/run/workflow.ts'
import { Store } from '../server/storage/index.ts'
import type { Attempt, Run } from '../shared/contracts.ts'
import { defaultPreferences } from '../shared/preferences.ts'

test('文本预览保留独立改动与行号，省略远处未修改文本', () => {
  const middle = Array.from({ length: 12 }, (_, index) => `context ${index}\n`).join('')
  const preview = fileChangePreview(`first\n${middle}last\n`, `first changed\n${middle}inserted\nlast\n`)
  assert.deepEqual(preview.lines.filter(line => line.kind !== 'context'), [
    { kind: 'deleted', text: 'first', before: 1, after: undefined },
    { kind: 'added', text: 'first changed', before: undefined, after: 1 },
    { kind: 'gap', text: '…' },
    { kind: 'added', text: 'inserted', before: undefined, after: 14 },
  ])
  assert.equal(preview.truncated, false)
  assert.deepEqual(fileChangePreview('', 'added\n').lines.map(line => line.kind), ['added'])
  assert.deepEqual(fileChangePreview('removed\n', '').lines.map(line => line.kind), ['deleted'])
  assert.equal(fileChangePreview('', 'text\n'.repeat(500)).truncated, true)
  assert.equal(previewText('project/.env.local', Buffer.from('protected')), undefined)
  assert.equal(previewText('binary.bin', Buffer.from([65, 0, 66])), undefined)
  assert.equal(previewText('large.txt', Buffer.alloc(32 * 1024 + 1, 65)), undefined)
})

test('预览按任务阶段和尝试读取，旧记录和重新核对后的空预览返回 null', async t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const date = '2026-12-03T00:00:00.000Z'
  const path = 'src/示例 #1.ts'
  const makeAttempt = (number: number): Attempt => ({
    number, status: 'succeeded', startedAt: date,
    fileChanges: { coverage: 'workspace', total: 1, files: [{ path, kind: 'modified' }] },
  })
  const first = makeAttempt(1)
  const second = makeAttempt(2)
  const run: Run = {
    id: 'preview-run', title: '预览', project: { id: 'project', name: '项目', description: '', directory: process.cwd(), testCommand: null },
    brief: '', templateName: '', stages: [], resources: [], accounts: [], status: 'succeeded', stageIndex: 0,
    attempts: [[first]], pending: [], createdAt: date, updatedAt: date, started: true,
  }
  const preview = fileChangePreview('before\n', 'after\n')
  store.recordFilePreviews(first, new Map([[path, preview]]))
  store.saveRun(run)
  run.attempts[0].push(second)
  store.saveRun(run)

  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  const deps = { store: () => store, workflow: () => workflow } as ApiDeps
  const getPreview = async (attempt: number, file = path) => {
    const query = new URLSearchParams({ stage: '0', attempt: String(attempt), path: file })
    const url = new URL(`http://localhost/api/runs/${run.id}/file-preview?${query}`)
    let body: unknown
    const req = { method: 'GET' } as IncomingMessage
    const res = { writeHead() {}, end(value: string) { body = JSON.parse(value) } } as unknown as ServerResponse
    await api(deps, req, res, url, ['api', 'runs', run.id, 'file-preview'])
    return body
  }
  assert.deepEqual(await getPreview(1), JSON.parse(JSON.stringify(preview)))
  assert.equal(await getPreview(2), null)
  await assert.rejects(getPreview(1, 'unlisted.txt'), /没有记录该文件/)

  store.recordFilePreviews(second, new Map([[path, preview]]))
  store.saveRun(run)
  assert.deepEqual(await getPreview(2), await getPreview(1))
  store.recordFilePreviews(second, new Map())
  store.saveRun(run)
  assert.equal(await getPreview(2), null)
  assert.deepEqual(await getPreview(1), JSON.parse(JSON.stringify(preview)))
  assert.ok(store.history(run.id, 0).every(event => !JSON.stringify(event.data).includes('before')))
})

test('大工作区也保存新增、修改和删除的预览，后续磁盘写入不影响记录', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'front-day-preview-'))
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => {
    await workflow.close()
    store.close()
    await rm(directory, { recursive: true, force: true })
  })
  await writeFile(join(directory, 'changed.txt'), 'before\n')
  await writeFile(join(directory, 'deleted.txt'), 'removed\n')
  const asset = join(directory, 'large.bin')
  const assetSize = 81 * 1024 * 1024
  await writeFile(asset, '')
  await truncate(asset, assetSize)
  const project = store.saveConfig('projects', { name: '项目', description: '', directory, testCommand: null })
  const template = store.saveConfig('templates', { name: '测试', description: '', stages: [{
    name: '生成文本', kind: 'test', prompt: '', engineId: '', mode: '', resourceIds: [], allResources: true,
    advance: 'auto', analyzeTest: false, testCommand: {
      program: process.execPath, args: ['-e', [
        "const fs = require('node:fs')",
        "fs.writeFileSync('changed.txt', 'after\\n')",
        "fs.writeFileSync('added.txt', 'new\\n')",
        "fs.unlinkSync('deleted.txt')",
        "const asset = fs.openSync('large.bin', 'r+')",
        `fs.writeSync(asset, Buffer.from([1]), 0, 1, ${assetSize - 1})`,
        "fs.closeSync(asset)",
      ].join('\n')],
    },
  }] })
  const run = await workflow.dispatch({ requestId: randomUUID(), projectId: project.id, templateId: template.id, brief: '', goal: '生成文本' })
  await workflow.waitForCleanup()
  const completed = workflow.requireRun(run.id)
  assert.equal(completed.status, 'succeeded', completed.error)
  assert.deepEqual(completed.attempts[0][0].fileChanges, { coverage: 'workspace', total: 4, files: [
    { path: 'added.txt', kind: 'added' },
    { path: 'changed.txt', kind: 'modified' },
    { path: 'deleted.txt', kind: 'deleted' },
    { path: 'large.bin', kind: 'modified' },
  ] })
  await writeFile(join(directory, 'changed.txt'), 'later\n')
  assert.deepEqual(store.filePreview(run.id, 0, 1, 'changed.txt')?.lines.map(line => line.text), ['before', 'after'])
  assert.deepEqual(store.filePreview(run.id, 0, 1, 'added.txt')?.lines.map(line => line.kind), ['added'])
  assert.deepEqual(store.filePreview(run.id, 0, 1, 'deleted.txt')?.lines.map(line => line.kind), ['deleted'])
  assert.equal(store.filePreview(run.id, 0, 1, 'large.bin'), null)
})
