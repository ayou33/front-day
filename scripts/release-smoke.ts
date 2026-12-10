import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { terminalStatuses } from '../shared/contracts.ts'
import type { Catalog, EngineHealth, LaunchCheckResult, Project, Run, RunEvent, Template } from '../shared/contracts.ts'
import { supportsApiPurpose } from '../shared/prompt-optimizer.ts'
import type { ModelApiHealth } from '../shared/prompt-optimizer.ts'

const { values: options } = parseArgs({ options: {
  port: { type: 'string', default: '4317' }, execute: { type: 'boolean' },
  codex: { type: 'string', default: 'codex-default' }, cursor: { type: 'string', default: 'cursor-default' }, api: { type: 'string' },
} })
const port = Number(options.port)
if (!/^\d+$/.test(options.port) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('请指定有效的本机服务端口')
const origin = `http://127.0.0.1:${port}`

function request(path: string, method = 'GET', body?: object, signal = AbortSignal.timeout(25_000)) {
  return fetch(`${origin}/api${path}`, { method, signal, redirect: 'error',
    ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) })
}

async function json<T>(path: string, method = 'GET', body?: object): Promise<T> {
  const response = await request(path, method, body)
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`${method} ${path} 返回 HTTP ${response.status}`)
  }
  return await response.json() as T
}

async function waitForRun(id: string, expected: string, matches: (run: Run) => boolean) {
  const deadline = Date.now() + 120_000
  while (Date.now() < deadline) {
    const run = await json<Run>(`/runs/${id}`)
    if (matches(run)) return run
    if (terminalStatuses.has(run.status) || run.status === 'waiting_approval' || run.status === 'waiting_input') {
      throw new Error(`${expected}，实际状态 ${run.status} · 任务 ${id}`)
    }
    await delay(500)
  }
  throw new Error(`等待${expected}超时 · 任务 ${id}`)
}

async function readEvent(id: string, accept: (event: RunEvent) => boolean, after = 0) {
  const response = await fetch(`${origin}/api/runs/${id}/events`, {
    redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { 'Last-Event-ID': String(after) },
  })
  const reader = response.body?.getReader()
  if (!response.ok || !reader) {
    await reader?.cancel()
    throw new Error(`无法读取任务事件 · HTTP ${response.status}`)
  }
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let end = buffer.indexOf('\n\n')
      while (end >= 0) {
        const data = buffer.slice(0, end).split('\n').find(line => line.startsWith('data: '))
        buffer = buffer.slice(end + 2)
        if (data) {
          const event = JSON.parse(data.slice(6)) as RunEvent
          if (event.seq <= after) throw new Error('重连返回了断点之前的事件')
          if (accept(event)) return event
        }
        end = buffer.indexOf('\n\n')
      }
    }
  } finally { await reader.cancel().catch(() => {}) }
  throw new Error('任务事件流结束，未收到预期状态')
}

type CheckTarget = { id: string; label: string; api?: true }

async function exercise(target: CheckTarget, template: Template) {
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'front-day-release-'))
  const marker = randomUUID()
  const followupMarker = randomUUID()
  await writeFile(join(directory, 'fixture.md'), '# 发布回归\n只使用此任务的合成资料。\n')
  const project = await json<Project>('/config/projects', 'POST', {
    name: `发布回归 · ${target.label} · ${marker.slice(0, 8)}`, directory, testCommand: null, apiFiles: false,
    agentGuide: { path: 'fixture.md', share: 'shared', mode: 'with-elements' },
  })
  const runIds: string[] = []
  try {
    await json('/config/resources', 'POST', {
      projectId: project.id, name: '合成验收码', category: '发布回归', kind: 'text',
      value: marker, prompt: '', fetch: false, accountId: '',
    })
    const id = randomUUID()
    const dispatch = { projectId: project.id, engineId: target.id, requestId: id, templateId: template.id,
      approvalMode: 'auto-deny', taskType: '', apiFiles: false, brief: '', start: false,
      goal: '只回复要素「合成验收码」里的原始字符串。不要调用工具，不要修改文件。' }
    const preflight = await json<LaunchCheckResult>('/runs/launch-check', 'POST', dispatch)
    if (preflight.warnings.length || !preflight.checked.includes('项目 Agent 指引')) throw new Error('启动前检查未通过')
    runIds.push(id)
    const draft = await json<Run>('/runs', 'POST', dispatch)
    const savedCheck = await json<LaunchCheckResult>(`/runs/${id}/launch-check`, 'POST', {})
    if (savedCheck.warnings.length || savedCheck.directory !== preflight.directory) throw new Error('待开始任务的检查结果不一致')
    const checkpoint = await readEvent(id, event => event.kind === 'state')
    await json(`/runs/${id}/start`, 'POST', { revision: draft.revision })
    const gate = await waitForRun(id, '首阶段等待放行', run => run.status === 'waiting_stage')
    if (!gate.attempts[0]?.at(-1)?.output?.includes(marker)) throw new Error('首轮输出缺少合成验收码')
    await json(`/runs/${id}/followup`, 'POST', {
      delivery: 'next', text: `只回复以下字符串，不要执行任何操作：${followupMarker}`,
    })
    await waitForRun(id, '补充消息执行完成', run => run.status === 'waiting_stage' && !!run.attempts[0]?.at(-1)?.output?.includes(followupMarker))
    await json(`/runs/${id}/advance`, 'POST', {})
    const completed = await waitForRun(id, '项目测试通过', run => run.status === 'succeeded')
    const test = completed.attempts[1]?.at(-1)
    if (test?.test?.code !== 0 || test.acceptance?.status !== 'passed') throw new Error('测试阶段缺少通过的验收证据')
    const event = await readEvent(id, event => event.kind === 'state' && (event.data as Pick<Run, 'status'>).status === 'succeeded', checkpoint.seq)
    if (event.seq <= checkpoint.seq) throw new Error('事件流重连未从断点继续')

    const nextId = randomUUID()
    runIds.push(nextId)
    const mode = target.api ? 'handoff' : 'resume'
    await json('/runs', 'POST', { requestId: nextId, projectId: project.id, brief: '',
      goal: '只回复 RELEASE_CHECK_OK。不要调用工具，不要修改文件。', taskType: '',
      approvalMode: 'auto-deny', apiFiles: false, continuation: { parentId: id, mode } })
    const next = await waitForRun(nextId, '续改完成', run => run.status === 'succeeded')
    const attempt = next.attempts[0]?.at(-1)
    if (attempt?.contextMode !== mode || !attempt.output?.includes('RELEASE_CHECK_OK')
      || (!target.api && attempt.sessionId !== completed.attempts[0]?.at(-1)?.sessionId)) throw new Error('续改结果或会话模式不符')
    console.log(`${target.label} 通过 · 启动检查、资料、补充、测试证据、事件重连、${mode === 'resume' ? '原会话续接' : '交接续改'} · ${id}`)
    await json(`/config/projects/${project.id}`, 'PATCH', { action: 'archive' })
  } catch (error) {
    for (const id of runIds) {
      const run = await json<Run>(`/runs/${id}`).catch(() => undefined)
      if (run && run.status !== 'saved' && !terminalStatuses.has(run.status)) await json(`/runs/${id}/stop`, 'POST', {}).catch(() => {})
    }
    throw new Error(`${target.label} · ${error instanceof Error ? error.message : String(error)} · 项目 ${project.id}`)
  }
}

const catalog = await json<Catalog>('/catalog')
const targets: CheckTarget[] = [{ id: options.codex, label: 'Codex' }, { id: options.cursor, label: 'Cursor' }]
for (const target of targets) {
  if (!catalog.engines.some(engine => engine.id === target.id && engine.provider === target.label.toLowerCase())) {
    throw new Error(`找不到 ${target.label} 配置 ${target.id}`)
  }
}
if (options.api) {
  const profile = catalog.modelApis?.find(item => item.id === options.api && item.hasApiKey && supportsApiPurpose(item, 'execution'))
  if (!profile) throw new Error('指定的厂商 API 配置缺少密钥或未启用任务执行')
  targets.push({ id: profile.id, label: profile.provider, api: true })
}

const version = await request('/runs/launch-check', 'POST', {})
await version.body?.cancel()
console.log(version.status === 400 ? '启动检查接口已加载' : `启动检查接口不可用 · HTTP ${version.status}`)
if (options.execute) {
  if (version.status !== 400) throw new Error('请在已加载待验收代码的 Front Day 服务上运行完整回归')
  const stage = { mode: 'ask', engineId: '', prompt: '', allResources: true, resourceIds: [], analyzeTest: false }
  const template = await json<Template>('/config/templates', 'POST', {
    name: `发布回归 · ${randomUUID().slice(0, 8)}`, description: 'Front Day 发布检查生成的临时模板',
    stages: [{ ...stage, name: '读取合成资料', kind: 'agent', advance: 'manual', testCommand: null },
      { ...stage, name: '验证退出码', kind: 'test', advance: 'auto', testCommand: { program: process.execPath, args: ['-e', 'process.exit(0)'] } }],
  })
  try {
    const results = await Promise.allSettled(targets.map(target => exercise(target, template)))
    for (const result of results) {
      if (result.status === 'rejected') { console.error(result.reason.message); process.exitCode = 1 }
    }
  } finally { await json(`/config/templates/${template.id}`, 'DELETE') }
} else {
  const results = await Promise.all(targets.map(async target => {
    const path = encodeURIComponent(target.id)
    if (target.api) return { label: target.label, status: (await json<ModelApiHealth>(`/model-apis/${path}/health`, 'POST', {})).status }
    const health = await json<EngineHealth>(`/engines/${path}/health`)
    return { label: target.label, status: health.connected && health.auth === 'ready' ? 'ready' : health.connected ? health.auth : 'disconnected' }
  }))
  for (const result of results) console.log(`${result.label} · ${result.status}`)
  if (version.status !== 400 || results.some(result => result.status !== 'ready')) process.exitCode = 1
}
