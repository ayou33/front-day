import { createHash } from 'node:crypto'
import { canEditTask } from '../../shared/contracts.ts'
import type { ContextDifference, ContextSnapshot, Dispatch, Engine, Project, Run, Stage, StageSnapshot, Template } from '../../shared/contracts.ts'
import { taskElements, taskTypeLabel } from '../../shared/context.ts'
import { continuationSession } from '../../shared/continuations.ts'
import type { Preferences } from '../../shared/preferences.ts'
import { checkEngine } from '../executors/local/connections.ts'
import { HttpError } from '../errors.ts'
import type { Store } from '../storage/index.ts'

export function requireRun(store: Store, id: string) {
  const run = store.getRun(id)
  if (!run) throw new HttpError(404, '找不到这条运行记录')
  return run
}

export function requireUnarchivedRun(store: Store, id: string) {
  const run = requireRun(store, id)
  if (run.archivedAt) throw new HttpError(409, '请先恢复归档任务')
  return run
}

export function requireActiveRun(store: Store, id: string) {
  const run = requireUnarchivedRun(store, id)
  const inherited = store.runArchiveParent(run)
  if (inherited) throw new HttpError(409, inherited.kind === 'project' ? '请先恢复归档项目' : '请先恢复归档迭代')
  return run
}

export function requireEditableRun(store: Store, id: string) {
  const run = requireActiveRun(store, id)
  if (!canEditTask(run)) throw new HttpError(409, '只有已保存且未开始的任务可以编辑')
  return run
}

export function taskIteration(store: Store, projectId: string, id?: string) {
  if (!id) return
  const iteration = store.getConfig('iterations', id)
  if (iteration?.projectId !== projectId) throw new HttpError(400, '请选择当前项目中的迭代')
  if (iteration.archivedAt) throw new HttpError(409, '请先恢复归档迭代')
  return iteration
}

export async function defaultEngine(engines: Engine[], cwd: string, excludeEnv: string[], probe = checkEngine) {
  const controller = new AbortController()
  const pending = engines.map(async engine => {
    try { return { engine, health: await probe(engine, cwd, excludeEnv, false, undefined, undefined, controller.signal) } }
    catch { return { engine, health: { installed: false, auth: 'unknown' as const, connected: false, sessionReady: false } } }
  })
  const checks: Awaited<(typeof pending)[number]>[] = []
  for (const result of pending) {
    const check = await result
    if (check.health.connected && check.health.auth === 'ready') {
      controller.abort()
      return check.engine
    }
    checks.push(check)
  }
  const connected = checks.find(({ health }) => health.sessionReady && health.auth === 'unknown')
  if (connected) return connected.engine
  const installed = checks.filter(({ health }) => health.installed)
  const names = installed.map(({ engine, health }) => `${engine.name}（${health.auth === 'required' ? '需要认证' : health.connected ? '认证待确认' : '连接失败'}）`).join('、')
  throw new HttpError(400, installed.length ? `暂无可自动使用的引擎。${names}。请在「引擎」检查连接。` : '本机未找到 Agent CLI，请在「引擎」查看安装指引或指定路径。')
}

export async function planRun(store: Store, preferences: Preferences, input: Dispatch, project: Project, template: Template | undefined, parent?: Run) {
  const catalog = store.catalog()
  const resources = taskElements(catalog.resources, project.id, input.iterationId ?? undefined)
  const taskType = input.taskType ?? preferences.defaultTaskType
  const previousExecutor = parent && (continuationSession(parent)?.engine ?? parent.stages[parent.stageIndex]?.engine)
  const reuseMode = input.continuation?.mode === 'resume' || input.continuation?.mode === 'fork'
  const configured = store.getExecutor(input.engineId || previousExecutor?.id || preferences.defaultEngineId)
  if (input.firstReadOnly && (!input.engineId || configured?.provider !== 'codex' || configured.id !== input.engineId
    || template || input.continuation || input.acceptance || input.start === false || input.extraResourceIds?.length)) {
    throw new HttpError(400, '首个只读任务需要选择本机 Codex，并直接启动只读检查')
  }
  const defaultMode = taskType === 'requirements' || taskType === 'feasibility' ? 'ask' : ''
  const resumeMode = parent?.status === 'interrupted' && parent.stages[parent.stageIndex]?.kind === 'test'
    ? 'ask' : (reuseMode || parent?.status === 'interrupted') ? previousExecutor?.mode : undefined
  const directStage: Stage = {
    name: taskType ? taskTypeLabel(taskType) : '任务执行', kind: 'agent', prompt: '', engineId: '',
    mode: input.firstReadOnly ? 'ask' : input.continuation?.write ? 'agent' : resumeMode ?? defaultMode,
    resourceIds: [], allResources: !input.firstReadOnly,
    advance: 'auto', testCommand: null, analyzeTest: false, acceptance: input.acceptance,
  }
  const planned = template?.stages ?? [directStage]
  const needsPrimary = planned.some(stage => (stage.kind === 'agent' || stage.analyzeTest) && !stage.engineId)
  const primary = configured ?? (input.engineId || !needsPrimary ? undefined : await defaultEngine(catalog.engines, project.directory, catalog.accounts.map(account => account.secretEnv)))
  const stages: StageSnapshot[] = planned.map(stage => {
    const usesEngine = stage.kind === 'agent' || stage.analyzeTest
    const engine = usesEngine ? (stage.engineId ? store.getExecutor(stage.engineId) : primary) : null
    const testCommand = stage.kind === 'test' || stage.acceptance === 'test' ? stage.testCommand ?? project.testCommand : null
    if (usesEngine && !engine) throw new HttpError(400, `阶段「${stage.name}」需要选择 Agent 配置`)
    if ((stage.kind === 'test' || stage.acceptance === 'test') && !testCommand) throw new HttpError(400, `请配置阶段「${stage.name}」或项目的测试命令`)
    const resourceIds = stage.allResources ? resources.map(resource => resource.id)
      : stage.resourceIds.filter(resourceId => resources.some(resource => resource.id === resourceId))
    return { ...stage, engine: engine ? { ...engine, mode: stage.mode || engine.mode,
      ...(input.firstReadOnly && { approvalMode: 'auto-deny' as const }) } : null, resourceIds, testCommand,
      projectTest: testCommand && !stage.testCommand ? true : undefined }
  })
  return { catalog, resources, taskType, stages }
}

export function contextSnapshot({ project, iteration, resources, accounts, stages }: Run): ContextSnapshot {
  return { project, iteration, resources, accounts, stages }
}

export function latestContext(store: Store, run: Run): ContextSnapshot {
  const catalog = store.catalog()
  const project = catalog.projects.find(item => item.id === run.project.id)
  if (!project) throw new HttpError(409, '所属项目已删除，无法读取最新资料')
  const iteration = catalog.iterations.find(item => item.id === run.iteration?.id && item.projectId === project.id)
  if (run.iteration && !iteration) throw new HttpError(409, '所属迭代已删除，无法读取最新资料')
  const resources = taskElements(catalog.resources, project.id, iteration?.id)
  const ids = resources.map(resource => resource.id)
  const stages = run.stages.map((stage, index) => index < run.stageIndex ? stage : {
    ...stage, resourceIds: stage.allResources ? ids : stage.resourceIds.filter(id => ids.includes(id)),
    testCommand: stage.projectTest ? project.testCommand : stage.testCommand,
  })
  const accounts = catalog.accounts.filter(account => resources.some(resource => resource.accountId === account.id))
  return { project: run.workspaceDirectory ? { ...project, directory: run.workspaceDirectory } : project, iteration, resources, accounts, stages }
}

export function contextDifference(store: Store, id: string): ContextDifference {
  const run = requireEditableRun(store, id)
  try {
    const latest = latestContext(store, run)
    const entries = (snapshot: ContextSnapshot) => new Map<string, { label: string; value: unknown }>([
      ['project', { label: '项目背景与配置', value: snapshot.project }],
      ['iteration', { label: '迭代说明', value: snapshot.iteration }],
      ...snapshot.resources.map(resource => [`resource:${resource.id}`,
        { label: `${resource.iterationId ? '迭代' : '项目'}要素 · ${resource.name}`, value: resource }] as const),
      ...snapshot.accounts.map(account => [`account:${account.id}`, { label: `资料账户 · ${account.name}`, value: account }] as const),
    ] as const)
    const before = entries(run)
    const after = entries(latest)
    const changes: ContextDifference['changes'] = []
    const display = (value: unknown) => {
      const text = JSON.stringify(value, null, 2)
      return text && (text.length > 2400 ? text.slice(0, 2400) + '\n… 已截取' : text)
    }
    for (const [id, item] of after) {
      const prior = before.get(id)
      if (!prior) changes.push({ label: item.label, kind: 'added', after: display(item.value) })
      else if (JSON.stringify(prior.value) !== JSON.stringify(item.value)) {
        changes.push({ label: item.label, kind: 'updated', before: display(prior.value), after: display(item.value) })
      }
    }
    for (const [id, item] of before) if (!after.has(id)) changes.push({ label: item.label, kind: 'removed', before: display(item.value) })
    return { changes, version: createHash('sha256').update(JSON.stringify(latest)).digest('hex') }
  } catch (error) {
    if (!(error instanceof HttpError)) throw error
    return { changes: [], unavailable: error.message }
  }
}
