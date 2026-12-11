import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, rmdir, utimes, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { promisify } from 'node:util'
import type { Account, Conversation, Engine, EngineHealth, Resource, Run, RunEvent, RunGroup, RunState } from '../shared/contracts.ts'
import { interruptedSession } from '../shared/continuations.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { api } from '../server/http/api.ts'
import type { ApiDeps } from '../server/http/api.ts'
import { inspectEngine, localEngines } from '../server/executors/local/connections.ts'
import { Workflow } from '../server/run/workflow.ts'
import { sessionContextUsage } from '../server/run/session-context-usage.ts'
import { taskAttention } from '../server/run/task-attention.ts'
import { compatibleSession, handoffText } from '../server/run/continuation-context.ts'
import { defaultEngine } from '../server/run/workflow-plan.ts'
import { changedWorkspaceFiles, workspaceContents } from '../server/run/file-acceptance.ts'
import { resolveResourcePage } from '../server/resources/index.ts'
import { Store } from '../server/storage/index.ts'
import { conversationEventFilter, initializeStorage } from '../server/storage/migrations.ts'
import { AutomaticWorkspaceMcp } from '../server/workspace/mcp-setup.ts'
import { workspaceDirectories } from '../server/workspace/directories.ts'
import type { WorktreeCache } from '../server/workspace/directories.ts'
import { createRunLog, rawLogEvents, stageLogKey, turnLogKey } from '../src/run/run-log.ts'
import { timeline } from '../src/run/run-text.ts'
import { attentionHash, readRoute, taskHistoryHash } from '../src/routes.ts'
import { harness } from './support.ts'

const date = '2026-12-03T06:00:00.000Z'
const project = { id: 'example', name: '项目', description: '', directory: process.cwd(), testCommand: null }

function run(id: string, fields: Partial<Run> = {}): Run {
  return { id, title: id, project, brief: '', templateName: '', stages: [], resources: [], accounts: [],
    status: 'succeeded', stageIndex: 0, attempts: [], pending: [], createdAt: date, updatedAt: date, started: true, ...fields }
}

test('调度查询只加载未归档的排队任务，同时间戳保留入库顺序', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  store.saveRun(run('queued-first', { status: 'queued' }))
  store.saveRun(run('old-run'))
  store.saveRun(run('queued-second', { status: 'queued' }))
  store.saveRun(run('archive', { status: 'queued', archivedAt: date }))
  store.saveRun(run('queued-older', { status: 'queued', createdAt: '2026-12-02T06:00:00.000Z' }))
  assert.deepEqual(store.queuedRuns().map(item => item.id), ['queued-older', 'queued-first', 'queued-second'])
  assert.equal(store.hasQueuedRuns(), true)
  for (const queued of store.queuedRuns()) store.saveRun({ ...queued, status: 'succeeded' })
  assert.equal(store.hasQueuedRuns(), false)
})

test('中断恢复保留排队补充与待确认发送，且只续接中断阶段的会话', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const engine: Engine = { id: 'codex', name: 'Codex', provider: 'codex', model: '', mode: 'agent', executable: '' }
  const stage = { name: '开发', kind: 'agent', engine, engineId: engine.id, mode: 'agent', prompt: '',
    resourceIds: [], allResources: true, testCommand: null, analyzeTest: false, advance: 'auto' } as const
  const drafts = [{ id: 'later', text: '下轮待发送' }]
  const sending = { id: 'claimed', text: '已领取，送达情况未知' }
  store.saveRun(run('in-progress', { status: 'waiting_approval', stageIndex: 1, goal: '实现任务目标',
    stages: [{ ...stage, resourceIds: [] }, { ...stage, resourceIds: [] }],
    attempts: [[{ number: 1, status: 'succeeded', startedAt: date, sessionId: 'older-session' }],
      [{ number: 1, status: 'running', startedAt: date, sessionId: 'current-session',
        fileChanges: { coverage: 'workspace', total: 1, files: [{ path: 'src/changed.ts', kind: 'modified' }] } }]],
    queuedFollowups: drafts, sendingFollowup: sending, pending: [{ id: 'approval', type: 'approval', title: '授权', detail: '等待确认' }] }))
  store.saveRun(run('already-saved', { status: 'saved', started: false }))

  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  workflow.recover()
  workflow.recover()
  const recovered = workflow.requireRun('in-progress')
  assert.equal(recovered.status, 'interrupted')
  assert.equal(recovered.attempts[1][0].status, 'interrupted')
  assert.deepEqual(recovered.recovery, { status: 'waiting_approval', followups: drafts, unconfirmed: [sending] })
  assert.deepEqual(recovered.pending, [])
  assert.equal(recovered.queuedFollowups, undefined)
  assert.equal(recovered.sendingFollowup, undefined)
  assert.equal(interruptedSession(recovered)?.attempt.sessionId, 'current-session')
  assert.equal(compatibleSession(recovered, project.directory, recovered.stages[1])?.attempt.sessionId, 'current-session')
  assert.equal(interruptedSession({ ...recovered, attempts: [recovered.attempts[0], []] }), undefined)
  assert.match(handoffText(recovered), /src\/changed\.ts/)
  assert.doesNotMatch(handoffText(recovered), /下轮待发送/)
  const state = store.history(recovered.id, 0).findLast(event => event.kind === 'state')?.data as RunState
  assert.deepEqual(state.recovery, recovered.recovery)
  assert.equal(workflow.requireRun('already-saved').status, 'saved')
})

test('启动检查使用实际阶段配置和最新资料，且不会派发任务', async t => {
  const h = await harness()
  t.after(h.cleanup)
  const store = new Store(':memory:')
  t.after(() => store.close())
  await writeFile(join(h.project, 'guide.md'), '# Agent 指引')
  const configured = store.saveConfig('projects', { name: '启动检查', directory: h.project, description: '',
    testCommand: { program: 'node', args: ['--test'] },
    agentGuide: { path: 'guide.md', mode: 'with-elements', share: 'local' } })
  const engine = store.saveConfig('engines', { name: 'Codex', provider: 'codex', executable: h.wrappers.codex, model: '', mode: 'agent' })
  store.saveConfig('resources', { projectId: configured.id, name: '遗失的设计', category: '设计', kind: 'file',
    value: 'missing.md', prompt: '', fetch: false, accountId: '' })
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  const input = { requestId: randomUUID(), projectId: configured.id, engineId: engine.id, brief: '', goal: '测试启动配置',
    acceptance: 'test', approvalMode: 'auto-deny', start: false } as const
  const report = await workflow.checkNewLaunch(input)
  assert.equal(report.directory, h.project)
  assert.equal(report.stages[0].executor, 'Codex')
  assert.equal(report.stages[0].approval, 'auto-deny')
  assert.match(report.stages[0].test ?? '', /--test/)
  assert.deepEqual(report.checked, ['项目 Agent 指引'])
  assert.match(report.warnings.join(), /遗失的设计/)
  assert.deepEqual(store.listRuns(), [])

  const saved = await workflow.dispatch(input)
  await rm(join(h.project, 'guide.md'))
  assert.match((await workflow.checkSavedLaunch(saved.id)).warnings.join(), /项目 Agent 指引/)
  assert.equal(workflow.requireRun(saved.id).revision, saved.revision)
  assert.equal(workflow.requireRun(saved.id).status, 'saved')

  store.saveConfig('projects', { ...configured, testCommand: null }, configured.id)
  const changed = await workflow.checkSavedLaunch(saved.id)
  assert.match(changed.blockers?.join() ?? '', /缺少测试命令/)
  await assert.rejects(workflow.start(saved.id, saved.revision), /缺少测试命令/)
  assert.equal(workflow.requireRun(saved.id).revision, saved.revision)
  assert.equal(workflow.requireRun(saved.id).status, 'saved')
})

test('开始任务遇到不可用执行器时保留草稿，不读取在线要素或派发任务', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: '启动验证', directory: process.cwd(), description: '', testCommand: null })
  const engine = store.saveConfig('engines', { name: '本机 Codex', provider: 'codex', model: '', mode: 'ask',
    executable: join(process.cwd(), 'missing-codex-cli.exe') })
  store.saveConfig('resources', { projectId: project.id, name: '试读链接', category: '需求', kind: 'url',
    value: 'https://example.invalid/', prompt: '', fetch: true, accountId: '' })
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('启动校验不应试读链接') })
  const input = { requestId: randomUUID(), projectId: project.id, goal: '保留任务目标', brief: '', engineId: engine.id }
  await assert.rejects(workflow.dispatch(input), /执行器「本机 Codex」不可用/)
  assert.equal(store.getRun(input.requestId), undefined)
  const saved = await workflow.dispatch({ ...input, start: false })
  await assert.rejects(workflow.start(saved.id, saved.revision), /执行器「本机 Codex」不可用/)
  assert.equal(store.getRun(saved.id)?.goal, input.goal)
  assert.equal(store.getRun(saved.id)?.status, 'saved')
  assert.equal(fetch.mock.callCount(), 0)
  assert.deepEqual(store.queuedRuns(), [])
})

test('续改记录设置、编辑和移除原任务排期，月历与总结随之更新', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close() })
  const configured = store.saveConfig('projects', project)
  const createdAt = '2024-04-01T00:00:00.000Z'
  const root = run('scheduled-root', { project: configured, createdAt })
  const child = run('scheduled-child', { project: configured, createdAt,
    continuation: { parentId: root.id, parentTitle: root.title, mode: 'handoff' } })
  store.saveRun(root)
  store.saveRun(child)
  const deps = { store: () => store, workflow: () => workflow } as ApiDeps

  async function call<T>(path: string, method = 'GET', body?: object) {
    const url = new URL(path, 'http://localhost')
    const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []),
      { method, headers: { 'content-type': 'application/json' } }) as unknown as IncomingMessage
    let result: T | undefined
    const res = { writeHead() {}, end(body: string) { result = JSON.parse(body) } } as unknown as ServerResponse
    await api(deps, req, res, url, url.pathname.slice(1).split('/'))
    assert.ok(result)
    return result
  }

  const conversationUrl = '/api/runs/scheduled-child/conversation?compact=1'
  const before = await call<Conversation>(conversationUrl)
  assert.equal(before.id, root.id)
  assert.equal(before.taskSchedule, null)
  const scheduleUrl = `/api/plans/tasks/${before.id}`
  const initial = { startDate: '2024-04-08', endDate: '2024-04-08' }
  await call(scheduleUrl, 'POST', { ...initial, projectId: configured.id })
  assert.deepEqual((await call<Conversation>(conversationUrl)).taskSchedule, initial)
  await assert.rejects(call(scheduleUrl, 'POST', { ...initial, projectId: configured.id }), /已有排期/)
  const changes = { startDate: '2024-04-03', endDate: '2024-04-05' }
  await assert.rejects(call('/api/plans/tasks/scheduled-child', 'PATCH', changes), /原始会话/)
  await assert.rejects(call(scheduleUrl, 'PATCH', { ...changes, endDate: '2024-04-02' }), /日期/)
  await call(scheduleUrl, 'PATCH', { ...changes, expectedSchedule: initial })
  const metadata = { status: 'done', notes: '月历更新备注', postponementNote: '延期原因' }
  await call(scheduleUrl, 'PATCH', metadata)
  const after = await call<Conversation>(conversationUrl)
  assert.deepEqual(after.taskSchedule, { ...changes, ...metadata })
  await assert.rejects(call(scheduleUrl, 'PATCH', { endDate: '2024-04-09', expectedSchedule: changes }), /排期已变更/)
  await assert.rejects(call(scheduleUrl, 'DELETE', changes), /排期已变更/)
  assert.equal(store.getRun(child.id)?.dueDate, undefined)
  const range = { startDate: '2024-04-01', endDate: '2024-04-30' }
  const report = () => store.planReportRuns([], '2024-04-01T00:00:00.000Z', '2024-05-01T00:00:00.000Z', range)
  assert.deepEqual(store.scheduledTasks(range).map(task => task.rootId), [root.id])
  assert.ok(report().some(task => task.rootId === root.id))
  store.saveCalendarPlanOrder(changes.startDate, [`task:${root.id}`])
  await call(scheduleUrl, 'DELETE', after.taskSchedule!)
  await call(scheduleUrl, 'DELETE', after.taskSchedule!)
  assert.equal((await call<Conversation>(conversationUrl)).taskSchedule, null)
  assert.equal(store.getRun(root.id)?.dueDate, undefined)
  assert.equal(store.getRun(root.id)?.taskPlan, undefined)
  assert.equal(store.getRun(root.id)?.status, root.status)
  assert.equal(store.getRun(child.id)?.status, child.status)
  assert.deepEqual(store.scheduledTasks(range), [])
  assert.deepEqual(store.calendarPlanOrder(range)[changes.startDate], [])
  assert.deepEqual(report(), [])
  assert.deepEqual(store.unscheduledProjectTasks({ projectId: configured.id }).items.map(task => task.id), [root.id])
  await call(scheduleUrl, 'POST', { ...initial, projectId: configured.id })
  await assert.rejects(call(scheduleUrl, 'DELETE', after.taskSchedule!), /排期已变更/)
  assert.deepEqual((await call<Conversation>(conversationUrl)).taskSchedule, initial)
})

test('项目和迭代继承式归档，逐层恢复保留单独归档并保护任务历史', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close() })
  const owner = store.saveConfig('projects', project)
  const iteration = store.saveIteration({ projectId: owner.id, name: '同期', description: '' })
  const archivedIteration = store.saveIteration({ projectId: owner.id, name: '已归档迭代', description: '' })
  const direct = run('direct', { project: owner, dueDate: '2026-12-10', status: 'failed' })
  const manual = run('manual', { project: owner, archivedAt: date })
  const draft = run('draft', { project: owner, iteration, status: 'saved', started: false })
  const running = run('iterating', { project: owner, iteration, status: 'queued' })
  const old = run('older', { project: owner, iteration: archivedIteration })
  const child = run('direct-child', { project: owner,
    continuation: { parentId: direct.id, parentTitle: direct.title, mode: 'handoff' }, status: 'saved', started: false })
  for (const item of [direct, manual, draft, running, old, child]) store.saveRun(item)
  assert.throws(() => store.changeIteration(iteration.id, 'archive'), /迭代还有进行中的执行/)
  assert.throws(() => store.changeProject(owner.id, 'archive'), /项目还有进行中的执行/)
  store.saveRun({ ...running, status: 'succeeded' })
  store.changeIteration(archivedIteration.id, 'archive')

  const list = (archived: boolean, status?: string) => store.runPage({ archived, status, limit: 20 }).records
  const sources = (archived: boolean) => list(archived).map(group => group.source.id).sort()
  assert.deepEqual(sources(false), ['direct', 'draft', 'iterating'])
  assert.deepEqual(sources(true), ['manual', 'older'])
  assert.equal(list(true).find(group => group.source.id === old.id)?.inheritedArchive?.kind, 'iteration')
  assert.ok(taskAttention(store, { projectId: owner.id }).some(item => item.runId === direct.id))
  const scope = { startDate: '2026-12-01', endDate: '2026-12-31' }
  const report = () => store.planReportRuns([], '2026-12-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z', scope)
  const priorReport = report()
  const priorMcp = store.workspaceRunGroups(owner.id, undefined, owner.directory, '', 10)
  assert.ok(priorReport.some(item => item.rootId === direct.id))
  assert.equal(store.calendar(scope).tasks[0]?.rootId, direct.id)

  const archivedOwner = store.changeProject(owner.id, 'archive')
  assert.deepEqual(sources(false), [])
  assert.deepEqual(sources(true), ['direct', 'draft', 'iterating', 'manual', 'older'])
  const inherited = list(true, 'saved').find(group => group.source.id === direct.id)
  assert.deepEqual(inherited?.inheritedArchive, { kind: 'project', archivedAt: archivedOwner.archivedAt })
  assert.equal(inherited?.runs.length, 2)
  assert.equal(list(true).find(group => group.source.id === manual.id)?.inheritedArchive, undefined)
  assert.equal(store.getRun(direct.id)?.archivedAt, undefined)
  assert.equal(store.getConfig('iterations', iteration.id)?.archivedAt, undefined)
  assert.deepEqual(store.recentRunGroups(owner.id, undefined, 5), [])
  assert.deepEqual(taskAttention(store, { projectId: owner.id }), [])
  assert.deepEqual(store.calendar(scope).tasks, [])
  assert.deepEqual(report(), priorReport)
  assert.deepEqual(store.workspaceRunGroups(owner.id, undefined, owner.directory, '', 10), priorMcp)
  assert.throws(() => workflow.setArchived(direct.id, false), /请先恢复归档项目/)
  assert.throws(() => workflow.setArchived(direct.id, true), /请先恢复归档项目/)
  assert.throws(() => store.changeIteration(iteration.id, 'restore'), /请先恢复归档项目/)
  const inheritedSelection = { id: direct.id, archivedAt: archivedOwner.archivedAt! }
  assert.throws(() => workflow.deleteArchivedConversations([inheritedSelection]), /不能单独删除/)
  assert.throws(() => workflow.deleteArchivedConversations([{ id: manual.id, archivedAt: date }, inheritedSelection]), /不能单独删除/)
  assert.ok(store.getRun(manual.id))

  store.changeProject(owner.id, 'restore')
  assert.deepEqual(sources(false), ['direct', 'draft', 'iterating'])
  assert.deepEqual(sources(true), ['manual', 'older'])
  assert.equal(store.calendar(scope).tasks[0]?.rootId, direct.id)
  store.changeIteration(archivedIteration.id, 'restore')
  assert.deepEqual(sources(true), ['manual'])
  assert.equal(store.getRun(manual.id)?.archivedAt, date)
  assert.equal(store.getRun(draft.id)?.status, 'saved')
  assert.equal(store.getConfig('iterations', archivedIteration.id)?.active, false)
})

test('最近任务接口返回同范围内最新一轮，保留历史归并、排序与分支数', async t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const iteration = { id: 'sprint', projectId: project.id, name: '本期', description: '' }
  const older = run('source')
  const fork = { parentId: older.id, parentTitle: older.title, mode: 'fork', turn: 1 } as const
  const current = run('forked', { iteration, continuation: fork,
    attempts: [[{ number: 1, startedAt: date, status: 'succeeded', contextMode: 'fork' }]],
    updatedAt: '2026-12-03T06:02:00.000Z' })
  const saved = run('draft', { iteration, status: 'saved', started: false })
  for (const item of [older, current, saved, run('archived', { iteration, archivedAt: date })]) store.writeRun(item)
  const history = store.runPage({ projectId: project.id, iterationId: iteration.id, limit: 2, archived: false })
  assert.deepEqual(history.records.map(group => group.source.id), ['draft', 'source'])

  const url = new URL('http://localhost/api/runs/recent-groups?projectId=example&iterationId=sprint&limit=2')
  const req = { method: 'GET' } as IncomingMessage
  let status: number | undefined
  let result: RunGroup[] | undefined
  const res = { writeHead(code: number) { status = code }, end(body: string) { result = JSON.parse(body) } } as ServerResponse
  const deps = { store: () => store, workflow: () => new Workflow(store, () => defaultPreferences, () => '') } as ApiDeps
  await api(deps, req, res, url, ['api', 'runs', 'recent-groups'])
  assert.equal(status, 200)
  assert.deepEqual(result, history.records)
  assert.equal(result?.[1].forkCount, 1)
  assert.equal(result?.[1].runs[0].id, current.id)
  assert.deepEqual(store.recentRunGroups(project.id, undefined, 2), history.records)
  assert.equal(store.runPage({ projectId: project.id, limit: 2, archived: false }).records[1].runs.length, 2)
  await assert.rejects(api(deps, req, res, new URL('http://localhost/api/runs/recent-groups?limit=2'),
    ['api', 'runs', 'recent-groups']), /projectId/)
})

test('新项目的自动接入选择在首次工作区刷新前生效', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close() })
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ name: '首跑', directory: process.cwd(), autoMcp: false }))]),
    { method: 'POST', headers: { 'content-type': 'application/json' } }) as unknown as IncomingMessage
  let status: number | undefined
  let refreshed = false
  const res = { writeHead(code: number) { status = code }, end() {} } as unknown as ServerResponse
  const deps = { store: () => store, workflow: () => workflow, refreshWorkspaceMcp: async () => {
    const project = store.listConfig('projects').find(project => project.name === '首跑')
    assert.ok(project)
    assert.equal(store.workspaceSettings(project.id).autoMcp, false)
    refreshed = true
  } } as ApiDeps
  await api(deps, req, res, new URL('http://localhost/api/config/projects'), ['api', 'config', 'projects'])
  assert.equal(status, 201)
  assert.equal(refreshed, true)
})

test('历史关键字命中旧轮时仍用最新轮展示和筛选，空态依据当前范围', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const original = run('old-round', { title: '初次提交', status: 'failed' })
  const latest = run('fixed-round', { title: '修复完成', updatedAt: '2026-12-04T06:00:00.000Z',
    continuation: { parentId: original.id, parentTitle: original.title, mode: 'handoff' } })
  store.writeRun(original)
  store.writeRun(latest)
  const page = (filters: Partial<Parameters<Store['runPage']>[0]>) =>
    store.runPage({ archived: false, limit: 10, ...filters })
  assert.deepEqual(page({ query: '初次提交', status: 'succeeded' }).records[0].runs.map(item => item.id), [latest.id, original.id])
  assert.deepEqual(page({ status: 'failed' }).records, [])
  assert.equal(page({ status: 'failed' }).scopeHasRuns, true)
  assert.equal(page({ projectId: 'empty-project' }).scopeHasRuns, false)
  assert.equal(page({ projectId: project.id, iterationId: 'empty-iteration' }).scopeHasRuns, false)
})

test('待办筛选只在待办地址生效，明确的历史入口独立保留', () => {
  const original = { projectId: 'alpha', iterationId: 'first' }
  const global = readRoute(attentionHash({ projectId: 'beta', iterationId: 'second' }))
  assert.equal(global.historyScope, undefined)
  assert.equal(global.attention?.projectId, 'beta')
  const scoped = readRoute(attentionHash({ ...global.attention, returnScope: original }, '#/runs/run-1?review=1'))
  assert.deepEqual(scoped.historyScope, original)
  assert.equal(scoped.attention?.iterationId, 'second')
  assert.equal(scoped.focusReview, true)
  assert.equal(taskHistoryHash(scoped.historyScope!), '#/runs?projectId=alpha&iterationId=first')
})

test('已有事件可补建轮次部分索引，并保留旧版原生轮次事件', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const item = run('conversation')
  store.saveRun(item)
  store.db.exec('DROP INDEX run_conversation_events')
  const start = store.append(item, 'turn', 'started', { text: '开始' })
  store.append(item, 'agent_text', 'chunk', { text: '普通输出' })
  const legacy = store.append(item, 'native', 'turn/completed', { turn: { id: 'legacy' } })
  store.append(item, 'native', 'turn/started', {})
  initializeStorage(store)
  assert.deepEqual(store.conversationEvents(item.id), [start, legacy])
  const plan = store.db.prepare(`EXPLAIN QUERY PLAN SELECT seq, json FROM run_events
    WHERE run_id = ? AND (${conversationEventFilter}) ORDER BY seq`).all(item.id)
  assert.match(plan.map(row => row.detail).join('\n'), /run_conversation_events/)
})

test('会话上下文用量读取当前阶段和尝试中的最新有效会话上报', async t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const engine: Engine = { id: 'codex', name: 'Codex', provider: 'codex', executable: '', model: '', mode: 'agent' }
  const stage: Run['stages'][number] = { name: '开发', kind: 'agent', engineId: engine.id, engine, mode: '',
    prompt: '', resourceIds: [], allResources: true, advance: 'auto', testCommand: null, analyzeTest: false }
  const attempt = { number: 1, startedAt: date, status: 'succeeded', sessionId: 'thread', historyChars: 600 } as const
  const item = run('session-usage', { stages: [stage, stage], attempts: [[attempt], [attempt]], stageIndex: 1 })
  store.saveRun(item)
  const append = (target: Run, threadId: string, used: unknown) => store.append(target, 'native', 'thread/tokenUsage/updated', {
    threadId, tokenUsage: { last: { totalTokens: used }, total: { totalTokens: 200_000 }, modelContextWindow: 100_000 },
  })
  append(item, 'thread', 90_000)
  append(item, 'thread', 15_000)
  append(item, 'thread', null)
  append(item, 'child-thread', 99_000)
  append({ ...item, stageIndex: 0 }, 'thread', 99_000)
  append({ ...item, attempts: [[attempt], [attempt, { ...attempt, number: 2 }]] }, 'thread', 99_000)

  const url = new URL(`http://localhost/api/runs/${item.id}/session-context-usage`)
  const req = { method: 'GET' } as IncomingMessage
  let result: unknown
  const res = { writeHead() {}, end(body: string) { result = JSON.parse(body) } } as unknown as ServerResponse
  const deps = { store: () => store, workflow: () => new Workflow(store, () => defaultPreferences, () => '') } as ApiDeps
  await api(deps, req, res, url, ['api', 'runs', item.id, 'session-context-usage'])
  assert.deepEqual(result, { source: 'reported', used: 15_000, limit: 100_000 })

  const cursor = run('acp-usage', { stages: [{ ...stage, engine: { ...engine, provider: 'cursor' } }], attempts: [[attempt]] })
  store.saveRun(cursor)
  assert.deepEqual(sessionContextUsage(store, cursor), { source: 'estimated', used: 200 })
  store.append(cursor, 'native', 'session/update', { sessionId: 'thread', update: { sessionUpdate: 'usage_update', used: 95_000, size: 100_000 } })
  store.append(cursor, 'native', 'session/update', { sessionId: 'other', update: { sessionUpdate: 'usage_update', used: 1, size: 100 } })
  assert.deepEqual(sessionContextUsage(store, cursor), { source: 'reported', used: 95_000, limit: 100_000 })
  store.append(cursor, 'native', 'session/update', { sessionId: 'thread', update: { sessionUpdate: 'usage_update', used: 0, size: 0 } })
  assert.deepEqual(sessionContextUsage(store, cursor), { source: 'reported', used: 0 })
  assert.deepEqual(sessionContextUsage(store, { ...cursor, status: 'interrupted' }), { source: 'unavailable' })
})

test('目录复用 CLI 探测结果，过期和手动检查可发现文件变化', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'front-day-discovery-'))
  const executable = join(directory, 'example-cli.exe')
  t.after(async () => { await rm(executable, { force: true }); await rmdir(directory) })
  t.mock.timers.enable({ apis: ['Date'] })
  const engine: Engine = { id: 'test-discovery', name: '测试 CLI', provider: 'cursor', executable, model: '', mode: 'agent' }
  const [first, concurrent] = await Promise.all([localEngines([engine], []), localEngines([engine], [])])
  assert.equal(first[0].executable, null)
  assert.deepEqual(concurrent, first)
  await writeFile(executable, '', { mode: 0o755 })
  assert.equal((await localEngines([engine], []))[0].executable, null)
  t.mock.timers.tick(30_000)
  assert.equal((await localEngines([engine], []))[0].executable, executable)
  await rm(executable)
  assert.equal((await localEngines([engine], []))[0].executable, executable)
  assert.equal((await inspectEngine(engine, directory, [])).installed, false)
  assert.equal((await localEngines([engine], []))[0].executable, null)
})

test('日志在同一批中提交后才推送，状态事件前先提交已收到的输出', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const item = run('batched')
  store.saveRun(item)
  const seen: RunEvent[] = []
  store.subscribe(item.id, event => {
    assert.ok(store.history(item.id, 0).some(row => row.seq === event.seq))
    seen.push(event)
  })
  const data = { text: 'first' }
  store.appendOutput(item, 'agent_text', 'api/delta', data)
  data.text = 'mutated'
  store.appendOutput(item, 'test_output', 'stdout', { text: 'second' })
  assert.equal(seen.length, 0)
  t.mock.timers.tick(25)
  assert.deepEqual(seen.map(event => event.data), [{ text: 'first' }, { text: 'second' }])
  store.appendOutput(item, 'agent_text', 'api/delta', { text: 'third' })
  store.saveRun(item)
  assert.deepEqual(seen.map(event => event.kind), ['agent_text', 'test_output', 'agent_text', 'state'])
  assert.deepEqual(seen.map(event => event.seq), [2, 3, 4, 5])
})

test('增量日志投影保留阶段、单轮边界和原始事件，旧快照不被修改', () => {
  const makeEvent = (seq: number, kind: RunEvent['kind'], name: string, data: unknown, attempt = 1): RunEvent =>
    ({ seq, stageIndex: 0, attempt, at: date, kind, name, data })
  const events = [
    makeEvent(1, 'turn', 'started', {}),
    makeEvent(2, 'agent_text', 'api/delta', { id: 'a', text: 'first' }),
    makeEvent(3, 'native', 'chunk', { text: 'raw' }),
    makeEvent(4, 'agent_text', 'api/delta', { id: 'a', text: ' second' }),
    makeEvent(5, 'turn', 'finished', { turn: 1 }),
    makeEvent(6, 'turn', 'started', {}, 2),
    makeEvent(7, 'agent_text', 'api/delta', { id: 'a', text: 'another attempt' }, 2),
  ]
  const projection = createRunLog()
  const first = projection.append(events.slice(0, 3))
  const latest = projection.append(events.slice(3))
  const stage = stageLogKey(0, 1)
  assert.equal(first.logs.get(stage)?.frames[0].text, 'first')
  assert.deepEqual(latest.logs.get(stage)?.frames, timeline(events.slice(0, 5)))
  assert.deepEqual(latest.logs.get(turnLogKey(1))?.frames, timeline(events.slice(1, 4)))
  assert.deepEqual(rawLogEvents(latest.logs.get(turnLogKey(1))?.raw).map(item => item.seq), [3])
  assert.equal(latest.logs.get(stageLogKey(0, 2))?.frames[0].text, 'another attempt')
})

test('自动派发按原优先级选中就绪引擎并取消仍在等待的检查', async () => {
  const engine = (id: string): Engine => ({ id, name: id, provider: 'cursor', executable: '', model: '', mode: 'agent' })
  const engines = [engine('first'), engine('second'), engine('slow')]
  const first = Promise.withResolvers<EngineHealth>()
  const ready: EngineHealth = { provider: 'cursor', executable: 'cursor', installed: true, connected: true, auth: 'ready' }
  let cancelled = false
  const selection = defaultEngine(engines, process.cwd(), [], async (item, _cwd, _env, _version, _project, _lookup, signal) => {
    if (item.id === 'first') return first.promise
    if (item.id === 'second') return ready
    return new Promise((_resolve, reject) => signal?.addEventListener('abort', () => {
      cancelled = true
      reject(signal.reason)
    }, { once: true }))
  })
  first.resolve(ready)
  assert.equal((await selection).id, 'first')
  assert.equal(cancelled, true)
})

test('工作区查询只返回当前目录和迭代，按旧轮次搜索时保留最新一轮', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const original = run('root', { title: 'Éléments' })
  const engine = store.getConfig('engines', 'codex-default')!
  const followup = run('new', { createdAt: '2026-12-03T07:00:00Z', continuation: { parentId: original.id,
    parentTitle: original.title, mode: 'resume' },
    stages: [{ engine } as Run['stages'][number]],
    attempts: [[{ number: 1, startedAt: date, status: 'succeeded', contextMode: 'resume', sessionId: 'session' }]] })
  for (const item of [original, followup, run('outside', { project: { ...project, directory: join(project.directory, 'other') } })]) store.writeRun(item)
  const results = store.workspaceRunGroups(project.id, undefined, project.directory, 'éléments', 1)
  assert.deepEqual(results.records.map(({ title, latest, roundCount }) => [title, latest.id, roundCount]), [['Éléments', 'new', 2]])
  assert.equal(store.sessionHasNewerTurns(project.directory, original.id, engine.provider, followup.attempts[0][0]), true)
  assert.equal(store.sessionHasNewerTurns(project.directory, original.id, engine.provider,
    { ...followup.attempts[0][0], sessionId: 'another' }), false)
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  store.db.exec(`CREATE TRIGGER fail_archive BEFORE UPDATE ON runs WHEN new.id = 'root'
    BEGIN SELECT raise(ABORT, 'fixture archive failure'); END`)
  assert.throws(() => workflow.setArchived('root', true), /fixture archive failure/)
  assert.ok(!store.getRun('new')?.archivedAt)
  store.db.exec('DROP TRIGGER fail_archive')
  workflow.setArchived('root', true)
  assert.ok(store.getRun('root')?.archivedAt && store.getRun('new')?.archivedAt)
  assert.ok(!store.getRun('outside')?.archivedAt)
  workflow.setArchived('root', false)
  assert.equal(store.workspaceRunGroups(project.id, undefined, project.directory, '', 2).records.length, 1)
})

test('月历同日顺序整批保存，日期分组变化时保留已有排序', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const create = (id: string, day: string, order: number) => store.saveConfig('plan-items',
    { name: id, startDate: day, endDate: day, status: 'planned', notes: '', order }, id)
  const day = '2026-12-03'
  create('one', day, 0)
  create('two', day, 1)
  assert.deepEqual(store.reorderPlans(['two', 'one']).map(item => [item.id, item.order]), [['two', 0], ['one', 1]])
  create('three', day, 2)
  assert.throws(() => store.reorderPlans(['one', 'two']), /计划项已变更/)
  assert.equal(store.getConfig('plan-items', 'one')?.order, 1)
})

test('网页翻页复用授权范围内的文档快照，权限变化时重新读取', async t => {
  const owner = {}
  const account: Account = { id: 'account', name: '测试账户', origin: 'https://test.invalid',
    type: 'bearer', username: '', header: 'Authorization', secretEnv: '', credentialSource: 'saved', usage: '' }
  const resource: Resource = { id: 'r', name: '文档', value: 'https://test.invalid/doc', kind: 'url',
    category: '参考', prompt: '', fetch: true, accountId: account.id, projectId: project.id }
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    calls++
    return new Response('正文 '.repeat(5000), { headers: { 'Content-Type': 'text/plain' } })
  })
  const read = (page: number, token: string) => resolveResourcePage(owner, 'scope', resource, [account],
    process.cwd(), new AbortController().signal, () => token, page)
  await read(1, 'initial-test-token')
  await read(2, 'initial-test-token')
  assert.equal(calls, 1)
  await read(2, 'rotated-test-token')
  assert.equal(calls, 2)
  await read(1, 'rotated-test-token')
  assert.equal(calls, 3)
})

test('并发文件核对保留内容摘要和新建、修改、删除证据', async t => {
  const h = await harness()
  t.after(h.cleanup)
  for (let i = 0; i < 12; i++) await writeFile(join(h.project, `file-${i}.txt`), `line ${i}`)
  const signal = new AbortController().signal
  const before = await workspaceContents(h.project, signal)
  assert.equal(before.files?.size, 12)
  await writeFile(join(h.project, 'file-0.txt'), 'updated')
  await rm(join(h.project, 'file-1.txt'))
  await writeFile(join(h.project, 'new.txt'), 'new')
  const after = await workspaceContents(h.project, signal)
  assert.ok(before.files && after.files)
  assert.deepEqual(changedWorkspaceFiles(before.files, after.files), [
    { path: 'file-0.txt', kind: 'modified' }, { path: 'file-1.txt', kind: 'deleted' }, { path: 'new.txt', kind: 'added' },
  ])
  assert.deepEqual(await workspaceContents(join(h.project, 'missing'), signal), { reason: 'read-failed' })
})

test('Git 核对跳过忽略产物，保留已有改动并发现时间戳恢复后的同长度改写', async t => {
  const h = await harness()
  t.after(h.cleanup)
  const git = (...args: string[]) => promisify(execFile)('git', args, { cwd: h.project, windowsHide: true })
  await git('init', '-q')
  await writeFile(join(h.project, '.gitignore'), 'generated/\n')
  await mkdir(join(h.project, 'generated'))
  await writeFile(join(h.project, 'generated', 'ignored.txt'), 'ignored')
  await writeFile(join(h.project, 'tracked.txt'), 'index')
  await git('add', '.gitignore', 'tracked.txt')
  await writeFile(join(h.project, 'tracked.txt'), 'dirty')
  await writeFile(join(h.project, 'untracked.txt'), 'untracked')
  const child = join(h.project, 'nested')
  await mkdir(child)
  await promisify(execFile)('git', ['init', '-q'], { cwd: child, windowsHide: true })
  await writeFile(join(child, 'nested.txt'), 'before')
  const stamp = new Date('2026-01-01T00:00:00Z')
  await utimes(join(h.project, 'tracked.txt'), stamp, stamp)
  const signal = new AbortController().signal
  const before = await workspaceContents(h.project, signal)
  assert.ok(before.files)
  assert.equal(before.scope, 'git')
  assert.equal(before.files.get('tracked.txt')?.text, 'dirty')
  assert.equal(before.files.has('generated/ignored.txt'), false)
  assert.equal(before.files.get('nested/nested.txt')?.text, 'before')
  await writeFile(join(h.project, 'tracked.txt'), 'other')
  await utimes(join(h.project, 'tracked.txt'), stamp, stamp)
  await rm(join(h.project, 'untracked.txt'))
  await writeFile(join(h.project, 'new.txt'), 'new')
  await writeFile(join(child, 'nested.txt'), 'after')
  const after = await workspaceContents(h.project, signal, before)
  assert.ok(after.files)
  assert.deepEqual(changedWorkspaceFiles(before.files, after.files), [
    { path: 'nested/nested.txt', kind: 'modified' },
    { path: 'new.txt', kind: 'added' },
    { path: 'tracked.txt', kind: 'modified' },
    { path: 'untracked.txt', kind: 'deleted' },
  ])
})

test('后台 MCP 配置刷新识别外部修改与删除，并保留用户配置', async t => {
  const h = await harness()
  const store = new Store(':memory:')
  const automatic = new AutomaticWorkspaceMcp(join(h.dir, 'preferences.json'), () => store)
  t.after(async () => { automatic.stop(); store.close(); await h.cleanup() })
  const registered = store.saveConfig('projects', { ...project, directory: h.project }, 'mcp')
  const config = join(h.project, '.cursor', 'mcp.json')
  await mkdir(join(h.project, '.cursor'))
  await writeFile(config, '{"mcpServers":{"user":{"command":"custom"}}}')
  automatic.start('http://127.0.0.1:4317')
  await automatic.refresh(false)
  assert.equal(JSON.parse(await readFile(config, 'utf8')).mcpServers.user.command, 'custom')
  await writeFile(config, '{"mcpServers":{"custom":{"command":"external"}}}')
  await automatic.refresh(true)
  assert.ok(JSON.parse(await readFile(config, 'utf8')).mcpServers.octoday)
  assert.equal(JSON.parse(await readFile(config, 'utf8')).mcpServers.custom.command, 'external')
  await rm(config)
  await automatic.refresh(true)
  assert.ok(JSON.parse(await readFile(config, 'utf8')).mcpServers.octoday)
  store.saveWorkspaceSettings(registered.id, { tokenHashes: [], iterations: {}, autoMcp: false })
  await automatic.refresh(true)
  assert.deepEqual(automatic.status(registered.id), { enabled: false, results: [] })
})

test('同一 Git 仓库共用 worktree 探测，新增 worktree 会刷新缓存', async t => {
  const h = await harness()
  t.after(h.cleanup)
  const git = (...args: string[]) => promisify(execFile)('git', args, { cwd: h.project, windowsHide: true })
  await git('init', '--quiet')
  const child = join(h.project, 'subproject')
  await mkdir(child)
  await writeFile(join(child, 'file.txt'), 'fixture')
  await git('add', 'subproject')
  await git('-c', 'user.name=OctoDay Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture')
  const cache: WorktreeCache = new Map()
  const scan = { cache, pending: new Map<string, Promise<string>>(), background: true }
  const rootProject = { ...project, directory: h.project }
  const childProject = { ...project, directory: child }
  await Promise.all([workspaceDirectories(rootProject, scan), workspaceDirectories(childProject, scan)])
  assert.equal(scan.pending.size, 1)
  assert.equal(cache.size, 1)
  const worktree = join(h.dir, 'additional-worktree')
  await git('worktree', 'add', '--quiet', '--detach', worktree, 'HEAD')
  const refreshed = await workspaceDirectories(childProject, { ...scan, pending: new Map() })
  assert.ok(refreshed.includes(await realpath(join(worktree, 'subproject'))))
})
