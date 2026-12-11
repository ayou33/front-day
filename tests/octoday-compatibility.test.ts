import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { loadPreferences, savePreferences, workbenchPaths } from '../server/preferences.ts'
import { Store } from '../server/storage/index.ts'
import { AutomaticWorkspaceMcp } from '../server/workspace/mcp-setup.ts'
import { defaultPreferences } from '../shared/preferences.ts'

test('原地升级复用旧数据库、加密凭据和保存的偏好，新安装使用 OctoDay 路径', async t => {
  const root = await mkdtemp(join(tmpdir(), 'octoday-compatibility-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const fresh = workbenchPaths(root, {})
  assert.equal(fresh.defaultDataDirectory, join(root, '.octoday'))
  assert.equal(fresh.preferencesFile, join(root, '.octoday.preferences.json'))

  const legacyData = join(root, '.front-day')
  const legacyPreferences = join(root, '.front-day.preferences.json')
  await mkdir(legacyData)
  const legacy = new Store(join(legacyData, 'workbench.sqlite'))
  const account = legacy.saveAccount({ name: '测试账户', origin: 'https://example.test', type: 'bearer',
    username: '', header: '', usage: '', secretEnv: '', credentialSource: 'saved' }, 'test-only-value')
  legacy.close()
  assert.equal(workbenchPaths(root, {}).preferencesFile, legacyPreferences)
  savePreferences(legacyPreferences, { ...defaultPreferences, dataDirectory: legacyData, theme: 'dark' })

  const paths = workbenchPaths(root, {})
  assert.deepEqual(paths, { defaultDataDirectory: legacyData, preferencesFile: legacyPreferences })
  const preferences = loadPreferences(paths.preferencesFile, paths.defaultDataDirectory)
  assert.equal(preferences.theme, 'dark')
  const upgraded = new Store(join(preferences.dataDirectory, 'workbench.sqlite'))
  try {
    assert.equal(upgraded.readAccountPassword(upgraded.getConfig('accounts', account.id)!), 'test-only-value')
  } finally { upgraded.close() }
  assert.deepEqual(workbenchPaths(root, { FRONT_DAY_DATA_DIR: legacyData, FRONT_DAY_PREFERENCES_FILE: legacyPreferences }), paths)
  assert.deepEqual(workbenchPaths(root, { OCTODAY_DATA_DIR: fresh.defaultDataDirectory, OCTODAY_PREFERENCES_FILE: fresh.preferencesFile,
    FRONT_DAY_DATA_DIR: legacyData, FRONT_DAY_PREFERENCES_FILE: legacyPreferences }), fresh)
})

test('自动 MCP 保留已经受信的旧连接 ID，先前的 hook 原位更新，新工作区使用 octoday', async t => {
  const root = await mkdtemp(join(tmpdir(), 'octoday-mcp-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const existing = join(root, 'existing')
  const fresh = join(root, 'fresh')
  await mkdir(join(existing, '.cursor'), { recursive: true })
  await mkdir(fresh)
  const existingMcp = join(existing, '.cursor', 'mcp.json')
  const hooks = join(existing, '.cursor', 'hooks.json')
  const other = { command: 'external-tool' }
  await writeFile(existingMcp, JSON.stringify({ mcpServers: {
    'front-day': { command: 'node', args: ['--front-day-managed'] }, other,
  } }))
  await writeFile(hooks, JSON.stringify({ version: 1, hooks: { sessionStart: [
    { command: 'node old-hook --front-day-managed' }, other,
  ] } }))
  const store = new Store(':memory:')
  const setup = new AutomaticWorkspaceMcp(join(root, '.front-day.preferences.json'), () => store)
  try {
    for (const directory of [existing, fresh]) store.saveConfig('projects', {
      name: directory.split(/[/\\]/).at(-1)!, directory, description: '', testCommand: null,
    })
    setup.start('http://127.0.0.1:4317')
    await setup.refresh(false)
    const { mcpServers } = JSON.parse(await readFile(existingMcp, 'utf8'))
    assert.deepEqual(Object.keys(mcpServers), ['front-day', 'other'])
    assert.deepEqual(mcpServers.other, other)
    assert.ok(mcpServers['front-day'].args.includes('--octoday-managed'))
    const { sessionStart } = JSON.parse(await readFile(hooks, 'utf8')).hooks
    assert.equal(sessionStart.length, 2)
    assert.match(sessionStart[0].command, /--octoday-managed/)
    assert.deepEqual(sessionStart[1], other)
    const newConfig = JSON.parse(await readFile(join(fresh, '.cursor', 'mcp.json'), 'utf8'))
    assert.deepEqual(Object.keys(newConfig.mcpServers), ['octoday'])
  } finally { setup.stop(); store.close() }
})
