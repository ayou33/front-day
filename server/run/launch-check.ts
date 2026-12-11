import { access } from 'node:fs/promises'
import { constants } from 'node:fs'
import { extname, isAbsolute, resolve } from 'node:path'
import { agentGuides, resourceUse, stageResourceIds } from '../../shared/agent-guides.ts'
import { isApiExecutor } from '../../shared/contracts.ts'
import type { Executor, LaunchCheckResult, Resource, Run, StageSnapshot } from '../../shared/contracts.ts'
import { sharing } from '../../shared/task-context.ts'
import { errorMessage } from '../errors.ts'
import { findExecutable, locateExecutable } from '../executors/local/discovery.ts'
import { resolveGuideScope } from '../resources/guide-files.ts'
import { resolveResource } from '../resources/index.ts'
import type { Store } from '../storage/index.ts'
import { effectiveApiRun } from './workflow-context.ts'

type LaunchTarget = Pick<Run, 'project' | 'iteration' | 'accounts' | 'stages' | 'resources' | 'approvalMode' | 'apiFiles' | 'apiExcluded' | 'extraResourceIds'>
const resourceLimit = 4

export async function launchBlockers(store: Store, stages: StageSnapshot[]) {
  const engineChecks = new Map<string, Promise<boolean>>()
  function available(engine: Executor) {
    const key = JSON.stringify([engine.id, engine.provider, isApiExecutor(engine) ? undefined : engine.executable])
    let check = engineChecks.get(key)
    if (!check) {
      const configured = store.getExecutor(engine.id)
      check = configured?.provider !== engine.provider ? Promise.resolve(false)
        : isApiExecutor(engine) ? Promise.resolve(true) : findExecutable(engine).then(Boolean)
      engineChecks.set(key, check)
    }
    return check
  }
  const issues = await Promise.all(stages.map(async stage => {
    const prefix = `阶段「${stage.name}」`
    const blockers: string[] = []
    if (stage.kind === 'test' || stage.acceptance === 'test') {
      const program = stage.testCommand?.program
      if (!program?.trim()) blockers.push(`${prefix}缺少测试命令，请在项目或流水线模板中补充。`)
      else if (isAbsolute(program) && (process.platform !== 'win32' || extname(program)) && !await locateExecutable([program])) {
        blockers.push(`${prefix}的测试程序无法访问：${program}。`)
      }
    }
    if (stage.engine && !await available(stage.engine)) {
      blockers.push(`${prefix}的执行器「${stage.engine.name}」不可用，请在「配置 → 引擎与 API」核对本机 CLI 或厂商 API 配置。`)
    }
    if (!stage.engine && (stage.kind === 'agent' || stage.analyzeTest)) blockers.push(`${prefix}缺少执行器，请编辑任务重新选择。`)
    return blockers
  }))
  return issues.flat()
}

export async function checkLaunch(store: Store, run: LaunchTarget): Promise<LaunchCheckResult> {
  const blockers = await launchBlockers(store, run.stages)
  const result: LaunchCheckResult = { directory: run.project.directory, stages: [], checked: [], skipped: 0, warnings: [], blockers }
  const warnings = new Set<string>()
  const checked = new Set<string>()
  const eligible = new Map<string, Resource>()
  const signal = AbortSignal.timeout(12_000)
  const effective = run.stages.some(stage => stage.engine && isApiExecutor(stage.engine)) ? effectiveApiRun(store, run) : run

  for (const stage of run.stages) {
    const engine = stage.engine
    const acceptance = stage.kind === 'test' || stage.acceptance === 'test' ? '运行测试命令'
      : stage.acceptance === 'changes' ? '核对文件改动' : '手动验收'
    const check: LaunchCheckResult['stages'][number] = { name: stage.name, executor: engine?.name, mode: engine ? (stage.kind === 'test' ? 'ask' : engine.mode) : undefined,
      approval: engine ? run.approvalMode ?? engine.approvalMode ?? 'manual' : undefined, acceptance,
      test: stage.testCommand ? [stage.testCommand.program, ...stage.testCommand.args].map(arg => JSON.stringify(arg)).join(' ') : undefined }
    result.stages.push(check)
    if (!engine) continue
    const api = isApiExecutor(engine)
    const scope = api ? effective : run
    const excluded = new Set(api ? scope.resources.filter(resource => sharing(resource, scope, stage) === 'excluded') : [])
    const guides = await resolveGuideScope(scope, run.project.directory, [...excluded])
    for (const warning of guides.warnings) warnings.add(warning)
    for (const guide of agentGuides(guides.scope)) {
      try {
        if (guide.path) await access(resolve(run.project.directory, guide.path), constants.R_OK)
        checked.add(guide.label)
      } catch { warnings.add(`${guide.label}的文件无法读取。`) }
    }
    const resourceIds = new Set(stageResourceIds(stage, scope))
    if (api) check.apiScope = { automatic: 0, onDemand: 0, excluded: 0 }
    for (const resource of scope.resources) {
      if (!resourceIds.has(resource.id)) continue
      if (excluded.has(resource)) {
        if (check.apiScope) check.apiScope.excluded++
        continue
      }
      if (check.apiScope) {
        if (stage.promptOverride || sharing(resource, scope, stage) === 'on-demand' || resourceUse(resource, guides.scope, stage, scope) === 'on-demand') check.apiScope.onDemand++
        else check.apiScope.automatic++
      }
      if (resource.kind === 'file' || (resource.kind === 'url' && resource.fetch)) eligible.set(resource.id, resource)
    }
  }
  const resources = [...eligible.values()]
  result.skipped = Math.max(0, resources.length - resourceLimit)
  const checks = await Promise.all(resources.slice(0, resourceLimit).map(async resource => {
    try {
      const resolved = await resolveResource(resource, run.accounts, run.project.directory, signal, account => store.readAccountPassword(account))
      if (resource.kind === 'file') await access(resolve(run.project.directory, resolved.content), constants.R_OK)
      return { label: resource.name, warning: resolved.readError }
    } catch (error) {
      return { label: resource.name, warning: signal.aborted ? `资源「${resource.name}」检查超时。` : errorMessage(error) }
    }
  }))
  for (const { label, warning } of checks) {
    if (warning) warnings.add(warning)
    else checked.add(label)
  }
  return { ...result, checked: [...checked], warnings: [...warnings] }
}
