import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { parse } from 'jsonc-parser'
import type { Iteration, Project, Resource, Run } from '../shared/contracts.ts'
import type { WorkspaceSharing } from '../shared/workspaces.ts'
import type { listWorkspaceTasks, readWorkspaceTask } from '../server/workspace/tasks.ts'
import type { workspaceOverview } from '../server/workspace/context.ts'
import { harness, root, serve, waitForRun } from './support.ts'

type Connection = { config: { mcpServers: Record<string, { url: string; headers: Record<string, string> }> } }
const exec = promisify(execFile)

test('工作区通过 MCP 共享最新要素，Front Day 使用同一个 worktree 和迭代', async t => {
  const h = await harness()
  const worktree = join(h.dir, '报名 worktree')
  const git = (...args: string[]) => exec('git', args, { cwd: h.project, windowsHide: true })
  await git('init', '-b', 'main')
  await git('-c', 'user.name=Front Day Test', '-c', 'user.email=fixture@example.com', 'commit', '--allow-empty', '-m', 'fixture workspace')
  await git('worktree', 'add', '-b', 'registration', worktree)
  const selected = await realpath(worktree)
  const primary = await realpath(h.project)
  const app = await serve(h.dir, { FRONT_DAY_FIXTURE_PROJECT_CWD: selected })
  t.after(async () => { await app.stop(); await h.cleanup() })
  await app.api('/config/engines/cursor-default', 'PUT',
    { name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent' })
  const project = await app.api<Project>('/config/projects', 'POST',
    { name: '共享项目', directory: primary, context: { conventions: '复用公共组件', validation: '验证约定'.repeat(500) },
      testCommand: { program: process.execPath, args: ['-e',
        "process.exit(require('node:fs').readFileSync('contracts.md', 'utf8') === 'GUI 保存的代码内容' ? 0 : 1)"] } })
  const makeIteration = (name: string) => app.api<Iteration>('/config/iterations', 'POST', { name, projectId: project.id })
  const baseIteration = await makeIteration('主工作区迭代')
  const activeIteration = await makeIteration('报名功能迭代')
  const resource = (properties: Partial<Resource>) => app.api<Resource>('/config/resources', 'POST', {
    projectId: project.id, kind: 'text', category: '接口', prompt: '', fetch: false, accountId: '', ...properties,
  })
  const base = await resource({ name: '主工作区接口', iterationId: baseIteration.id, value: '主接口正文' })
  const active = await resource({ name: '报名接口', iterationId: activeIteration.id, value: '报名接口旧规则' })
  const common = await resource({ name: '通用规则', value: '共用要素规则' })
  const sensitive = await resource({ name: '内部要素', value: '敏感正文标记', apiShare: 'excluded' })
  const file = await resource({ name: '工作区接口文件', kind: 'file', value: 'contracts.md' })

  const route = `/workspaces/${project.id}`
  const initial = await app.api<WorkspaceSharing>(route)
  assert.equal(initial.enabled, false)
  assert.deepEqual(new Set(initial.workspaces.map(item => item.directory)), new Set([primary, selected]))
  await app.api(route, 'PUT', { directory: primary, iterationId: baseIteration.id })
  const binding = await app.api<WorkspaceSharing>(route, 'PUT', { directory: selected, iterationId: activeIteration.id })
  assert.equal(binding.directory, selected)
  assert.equal(binding.workspaces.find(item => item.directory === selected)?.iterationId, activeIteration.id)
  assert.deepEqual(await app.api(`${route}/default`), { directory: selected, iterationId: activeIteration.id })
  const provision = await app.api<Connection>(`${route}/connection`, 'POST', { directory: selected })
  const [settings] = Object.values(provision.config.mcpServers)
  const url = new URL(settings.url)
  const denied = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
  assert.equal(denied.status, 401)
  const crossOrigin = await fetch(url, { method: 'POST', headers: { ...settings.headers, Origin: 'https://example.test',
    'Content-Type': 'application/json' }, body: '{}' })
  assert.equal(crossOrigin.status, 403)

  const connect = async (name: string) => {
    const client = new Client({ name, version: '1.0.0' })
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: settings.headers } }))
    t.after(() => client.close())
    return client
  }
  const gui = await connect('new-gui')
  const anotherGui = await connect('another-gui')
  const getContext = async (client: Client, workspace?: string) => {
    const response = await client.callTool({ name: 'get_workspace_context', arguments: workspace ? { workspace } : {} })
    assert.equal(response.isError === true, false)
    return response.structuredContent as ReturnType<typeof workspaceOverview>
  }
  assert.match(gui.getInstructions() ?? '', /get_workspace_context/)
  assert.deepEqual((await gui.listTools()).tools.map(tool => tool.name).sort(),
    ['get_workspace_context', 'list_workspace_elements', 'list_workspace_tasks', 'read_workspace_element', 'read_workspace_task'])
  const initialContext = await getContext(gui)
  assert.equal(initialContext.iteration?.id, activeIteration.id)
  assert.deepEqual(new Set(initialContext.elements.map(item => item.id)), new Set([active.id, common.id, sensitive.id, file.id]))
  assert.equal(initialContext.background.find(item => item.id === 'project:validation')?.truncated, true)
  const mainContext = await getContext(anotherGui, primary)
  assert.equal(mainContext.iteration?.id, baseIteration.id)
  assert.ok(mainContext.elements.some(item => item.id === base.id))
  assert.ok(!mainContext.elements.some(item => item.id === active.id))
  const read = async (id: string) => {
    const response = await gui.callTool({ name: 'read_workspace_element', arguments: { id } })
    return { isError: response.isError === true, structuredContent: response.structuredContent as Record<string, unknown> | undefined }
  }
  assert.equal((await read(active.id)).structuredContent?.content, '报名接口旧规则')
  assert.equal((await read(base.id)).isError, true)
  assert.equal((await read(sensitive.id)).structuredContent?.status, 'restricted')
  assert.doesNotMatch(JSON.stringify(await read(sensitive.id)), /敏感正文标记/)
  assert.equal((await read(file.id)).structuredContent?.path, 'contracts.md')
  assert.equal((await read('project:validation')).structuredContent?.content, '验证约定'.repeat(500))
  const arbitrary = await gui.callTool({ name: 'get_workspace_context', arguments: { workspace: h.dir } })
  assert.equal(arbitrary.isError, true)
  await app.api(`/config/resources/${active.id}`, 'PUT', { ...active, value: '报名接口新规则' })
  assert.equal((await read(active.id)).structuredContent?.content, '报名接口新规则')
  assert.notEqual((await getContext(gui)).revision, initialContext.revision)

  for (const workspace of [primary, selected]) {
    const cursorConfig = join(workspace, '.cursor')
    await mkdir(cursorConfig, { recursive: true })
    await writeFile(join(cursorConfig, 'mcp.json'), JSON.stringify(provision.config))
  }
  const hook = spawn(process.execPath, ['server/cursor-workspace-hook.ts', project.id], { cwd: root, windowsHide: true, stdio: 'pipe' })
  let stdout = ''
  hook.stdout.setEncoding('utf8').on('data', text => { stdout += text })
  hook.stdin.end(JSON.stringify({ workspace_roots: [primary, selected], cwd: selected }))
  const [code] = await once(hook, 'close')
  assert.equal(code, 0)
  assert.match(JSON.parse(stdout).additional_context, /报名功能迭代/)
  assert.doesNotMatch(stdout, /敏感正文标记|Bearer /)

  await writeFile(join(selected, 'contracts.md'), 'GUI 保存的代码内容')
  const saved = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, workspaceDirectory: selected,
    engineId: 'cursor-default', goal: '检查 GUI 保存的报名接口\nCONTINUATION_SUMMARY', acceptance: 'test', start: false })
  assert.equal(saved.iteration?.id, activeIteration.id)
  assert.equal(saved.project.directory, selected)
  await app.api(`/runs/${saved.id}/start`, 'POST', {})
  const finished = await waitForRun(app.api, saved.id, 'succeeded')
  assert.equal(finished.project.directory, selected)
  assert.equal(finished.attempts[0][0].test?.code, 0)
  const prompt = await app.api<{ text: string }>(`/runs/${saved.id}/desktop-prompt?stage=0`)
  assert.match(prompt.text, /报名接口新规则/)

  const createTask = (goal: string, workspaceDirectory: string, iterationId: string, parentId?: string) => app.api<Run>('/runs', 'POST', {
    requestId: randomUUID(), projectId: project.id, workspaceDirectory, iterationId, goal, start: false, engineId: 'cursor-default',
    continuation: parentId ? { parentId, mode: 'handoff' } : undefined,
  })
  const followUp = await createTask('补充错误提示', selected, activeIteration.id, saved.id)
  const another = await createTask('检查报名页排版', selected, activeIteration.id)
  const wrongWorkspace = await createTask('其他工作区的报名任务', primary, activeIteration.id)
  const wrongIteration = await createTask('其他迭代的报名任务', selected, baseIteration.id)
  const otherProject = await app.api<Project>('/config/projects', 'POST', { name: '其他项目', directory: selected })
  const wrongProject = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: otherProject.id,
    goal: '其他项目任务', start: false, engineId: 'cursor-default' })
  const listTasks = async (query?: string) => {
    const response = await gui.callTool({ name: 'list_workspace_tasks', arguments: query ? { query } : {} })
    assert.equal(response.isError === true, false)
    return response.structuredContent as ReturnType<typeof listWorkspaceTasks>
  }
  const readTask = (id: string) => gui.callTool({ name: 'read_workspace_task', arguments: { id } })
  assert.deepEqual(new Set((await listTasks()).tasks.map(task => task.id)), new Set([followUp.id, another.id]))
  const matches = await listTasks('报名')
  assert.equal(matches.hasMore, false)
  assert.equal(matches.tasks.length, 2)
  assert.equal(matches.tasks.find(task => task.id === followUp.id)?.roundCount, 2)
  assert.deepEqual((await listTasks('GUI 保存')).tasks.map(task => task.id), [followUp.id])
  assert.deepEqual((await listTasks('补充错误')).tasks.map(task => task.id), [followUp.id])
  const handoff = await readTask(followUp.id)
  assert.equal(handoff.isError === true, false)
  const task = handoff.structuredContent as ReturnType<typeof readWorkspaceTask>
  assert.equal(task.task.goal, followUp.goal)
  assert.equal(task.originalTask?.goal, saved.goal)
  assert.equal(task.nextStep?.action, 'start')
  const previous = task.previousRounds[0].stages[0].result
  assert.equal(previous?.handoff && previous.handoff.changes, '表单保存完成')
  assert.equal(previous?.test?.exitCode, 0)
  assert.doesNotMatch(JSON.stringify(handoff), /敏感正文标记|报名接口新规则|本地预览服务已结束/)
  for (const id of [wrongWorkspace.id, wrongIteration.id, wrongProject.id]) {
    assert.equal((await readTask(id)).isError, true)
  }
  await app.api(route, 'PUT', { directory: selected, iterationId: null })
  const projectTask = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id,
    workspaceDirectory: selected, goal: '项目通用任务', start: false, engineId: 'cursor-default' })
  assert.deepEqual((await listTasks()).tasks.map(task => task.id), [projectTask.id])
  assert.equal((await readTask(followUp.id)).isError, true)
  await app.api(route, 'PUT', { directory: selected, iterationId: activeIteration.id })
  await app.api(`/runs/${followUp.id}/start`, 'POST', {})
  await waitForRun(app.api, followUp.id, 'succeeded')
  const updated = (await readTask(followUp.id)).structuredContent as ReturnType<typeof readWorkspaceTask>
  assert.equal(updated.status, 'succeeded')
  assert.equal(updated.nextStep?.action, 'none')
  await app.api(`/runs/${saved.id}/archive`, 'POST', {})
  assert.deepEqual((await listTasks()).tasks.map(task => task.id), [another.id])
  assert.equal((await readTask(followUp.id)).isError, true)
  await app.api(`/config/iterations/${activeIteration.id}`, 'PATCH', { action: 'archive' })
  assert.deepEqual((await listTasks()).tasks.map(task => task.id), [projectTask.id])
  assert.equal((await readTask(another.id)).isError, true)

  await app.api(`${route}/connection`, 'DELETE')
  const revoked = await fetch(url, { method: 'POST', headers: { ...settings.headers, 'Content-Type': 'application/json' }, body: '{}' })
  assert.equal(revoked.status, 401)
})

test('登记项目和新增 worktree 自动配置 MCP，保留现有配置并通过本机连接读取实时上下文', { timeout: 35_000 }, async t => {
  const h = await harness()
  const git = (...args: string[]) => exec('git', args, { cwd: h.project, windowsHide: true })
  await git('init', '-b', 'main')
  await git('-c', 'user.name=Front Day Test', '-c', 'user.email=fixture@example.com', 'commit', '--allow-empty', '-m', 'workspace')
  const cursor = join(h.project, '.cursor')
  await mkdir(cursor)
  const cursorFile = join(cursor, 'mcp.json')
  await writeFile(cursorFile, '{\n  // Existing tool\n  "mcpServers": { "existing": { "command": "existing-tool" } }\n}\n')
  const hooksFile = join(cursor, 'hooks.json')
  await writeFile(hooksFile, '{\n  // Existing startup hook\n  "version": 1, "hooks": {"sessionStart": [{"command": "existing-hook"}]}\n}\n')
  let app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '自动共享项目', directory: h.project })
  const main = await realpath(h.project)
  const route = `/workspaces/${project.id}`
  const results = async () => (await app.api<WorkspaceSharing>(route)).automatic?.results ?? []
  assert.equal((await results()).filter(item => item.directory === main && !item.issue).length, 4)
  const initial = await readFile(cursorFile, 'utf8')
  assert.match(initial, /Existing tool/)
  assert.doesNotMatch(initial, /Authorization|Bearer |"secret"/)
  assert.equal(parse(initial).mcpServers.existing.command, 'existing-tool')
  const hooks = await readFile(hooksFile, 'utf8')
  assert.match(hooks, /Existing startup hook/)
  assert.deepEqual(parse(hooks).hooks.sessionStart.map((item: { command: string }) => item.command).slice(0, 1), ['existing-hook'])

  const active = await app.api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: '活动迭代' })
  const alternate = await app.api<Iteration>('/config/iterations', 'POST', { projectId: project.id, name: '联调迭代' })
  await app.api(route, 'PUT', { directory: main, iterationId: active.id })
  const resource = await app.api<Resource>('/config/resources', 'POST', { projectId: project.id, iterationId: active.id,
    name: '报名接口', kind: 'text', category: '接口', value: '版本一', prompt: '', fetch: false, accountId: '' })

  const connect = async (config: string, directory: string) => {
    const entry = parse(await readFile(config, 'utf8')).mcpServers['front-day']
    assert.equal(entry.type, 'stdio')
    const client = new Client({ name: 'workspace-test', version: '1.0.0' })
    await client.connect(new StdioClientTransport({ command: entry.command, args: entry.args, cwd: directory, stderr: 'ignore' }))
    return client
  }
  const mainClient = await connect(cursorFile, main)
  const get = async (client: Client, workspace?: string) => {
    const result = await client.callTool({ name: 'get_workspace_context', arguments: workspace ? { workspace } : {} })
    assert.equal(result.isError === true, false, JSON.stringify(result.content))
    return result.structuredContent as ReturnType<typeof workspaceOverview>
  }
  try {
    assert.equal((await get(mainClient)).iteration?.id, active.id)
    const saved = await app.api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id, workspaceDirectory: main,
      engineId: 'cursor-default', goal: '通过自动接入继续的任务', start: false })
    const tasks = await mainClient.callTool({ name: 'list_workspace_tasks', arguments: { query: '继续的任务' } })
    assert.deepEqual((tasks.structuredContent as ReturnType<typeof listWorkspaceTasks>).tasks.map(task => task.id), [saved.id])
    const summary = await mainClient.callTool({ name: 'read_workspace_task', arguments: { id: saved.id } })
    assert.equal((summary.structuredContent as ReturnType<typeof readWorkspaceTask>).task.goal, saved.goal)
    const linked = join(h.dir, '联调 worktree')
    await git('worktree', 'add', '-b', 'integration', linked)
    const directory = await realpath(linked)
    await app.api(route, 'PUT', { directory, iterationId: alternate.id })
    let detected = false
    for (let tries = 0; tries < 50; tries++) {
      detected = (await results()).filter(item => item.directory === directory && !item.issue).length === 4
      if (detected) break
      await new Promise(resolve => setTimeout(resolve, 150))
    }
    assert.ok(detected)
    const claudeMcp = join(directory, '.mcp.json')
    const alternateClient = await connect(claudeMcp, directory)
    try {
      assert.equal((await get(alternateClient)).iteration?.id, alternate.id)
      assert.equal((await get(alternateClient, main)).iteration?.id, alternate.id)
    } finally { await alternateClient.close() }

    async function runHook(command: string, directory: string) {
      const child = spawn(command, { cwd: directory, shell: true, windowsHide: true, stdio: 'pipe' })
      let output = ''
      child.stdout.setEncoding('utf8').on('data', text => { output += text })
      child.stdin.end(JSON.stringify({ cwd: directory, workspace_roots: [directory] }))
      const [code] = await once(child, 'close')
      assert.equal(code, 0)
      return JSON.parse(output)
    }
    const cursorOutput = await runHook(parse(hooks).hooks.sessionStart[1].command, main)
    assert.match(cursorOutput.additional_context, /活动迭代/)
    assert.doesNotMatch(cursorOutput.additional_context, /通过自动接入继续的任务/)
    const claude = parse(await readFile(join(directory, '.claude', 'settings.local.json'), 'utf8'))
    const claudeOutput = await runHook(claude.hooks.SessionStart[0].hooks[0].command, directory)
    assert.match(claudeOutput.hookSpecificOutput.additionalContext, /联调迭代/)

    const incomplete = '{"mcpServers": {"work in progress":'
    await writeFile(claudeMcp, incomplete)
    const recheck = await app.api<NonNullable<WorkspaceSharing['automatic']>>(`${route}/automatic`, 'PUT', { enabled: true })
    assert.match(recheck.results.find(item => item.directory === directory && item.file === '.mcp.json')?.issue ?? '', /配置格式有误/)
    assert.equal(await readFile(claudeMcp, 'utf8'), incomplete)

    await app.api(`/config/resources/${resource.id}`, 'PUT', { ...resource, value: '版本二' })
    const read = await mainClient.callTool({ name: 'read_workspace_element', arguments: { id: resource.id } })
    assert.match(JSON.stringify(read.structuredContent), /版本二/)
    await app.stop()
    app = await serve(h.dir)
    for (let tries = 0; !(await results()).length && tries < 30; tries++) await new Promise(resolve => setTimeout(resolve, 150))
    assert.equal((await get(mainClient)).iteration?.id, active.id)
    assert.equal(await readFile(cursorFile, 'utf8'), initial)
    await app.api(`${route}/automatic`, 'PUT', { enabled: false })
    const disabled = await mainClient.callTool({ name: 'get_workspace_context', arguments: {} })
    assert.equal(disabled.isError, true)
  } finally { await mainClient.close() }
})
