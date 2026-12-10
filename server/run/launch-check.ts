import { access } from 'node:fs/promises'
import { constants } from 'node:fs'
import { resolve } from 'node:path'
import { agentGuides, resourceUse, stageResourceIds } from '../../shared/agent-guides.ts'
import { isApiExecutor } from '../../shared/contracts.ts'
import type { LaunchCheckResult, Resource, Run } from '../../shared/contracts.ts'
import { sharing } from '../../shared/task-context.ts'
import { errorMessage } from '../errors.ts'
import { findExecutable } from '../executors/local/discovery.ts'
import { resolveGuideScope } from '../resources/guide-files.ts'
import { resolveResource } from '../resources/index.ts'
import type { Store } from '../storage/index.ts'
import { effectiveApiRun } from './workflow-context.ts'

type LaunchTarget = Pick<Run, 'project' | 'iteration' | 'accounts' | 'stages' | 'resources' | 'approvalMode' | 'apiFiles' | 'apiExcluded' | 'extraResourceIds'>
const resourceLimit = 4

export async function checkLaunch(store: Store, run: LaunchTarget): Promise<LaunchCheckResult> {
  const result: LaunchCheckResult = { directory: run.project.directory, stages: [], checked: [], skipped: 0, warnings: [] }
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
    if (acceptance === '运行测试命令' && !stage.testCommand) warnings.add(`阶段「${stage.name}」缺少测试命令。`)
    if (!engine) continue
    const api = isApiExecutor(engine)
    if (api ? !store.getExecutor(engine.id) : !await findExecutable(engine)) {
      warnings.add(`阶段「${stage.name}」的执行器「${engine.name}」不可用，请核对配置。`)
    }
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
