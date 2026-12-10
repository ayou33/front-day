import { runPromptTemplates } from '../prompts/templates.ts'
import type { PromptTemplateSnapshot } from '../../shared/prompt-templates.ts'
import type { PromptContextItem } from '../../shared/prompt-context.ts'
import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { canEditTask, isApiExecutor } from '../../shared/contracts.ts'
import type { Attempt, Executor, Run, StageSnapshot } from '../../shared/contracts.ts'
import { agentGuides, apiGuideSourceRestricted, hasHiddenGuides, resourceUse, sharedGuideScope, stageResourceIds } from '../../shared/agent-guides.ts'
import { taskElements } from '../../shared/context.ts'
import { applyApiRestrictions, sharing, usesProjectFiles } from '../../shared/task-context.ts'
import { resolveGuideScope } from '../resources/guide-files.ts'
import { HttpError, errorMessage } from '../errors.ts'
import { hasLocalExperienceContext, matchingExperiences } from '../project-experiences.ts'
import type { ReadLocalContext } from '../executors/api/session.ts'
import { resolveResource, resolveResourcePage } from '../resources/index.ts'
import type { Store } from '../storage/index.ts'
import { paginateUrlDocument } from '../resources/url-document.ts'
import { compatibleSession, projectEntries, readOnlyOutputs, resumeHistoryLimit } from './continuation-context.ts'
import { forkSource } from './conversation-branches.ts'
import { agentGuideEntries, buildPrompts, originalContext } from './prompt.ts'
import type { ContextSource } from './prompt.ts'
import { latestContext, requireRun } from './workflow-plan.ts'

export function effectiveApiRun<T extends Pick<Run, 'project' | 'iteration' | 'resources' | 'apiExcluded' | 'apiFiles'>>(store: Store, run: T): T {
  const project = store.getConfig('projects', run.project.id)
  const iteration = run.iteration && store.getConfig('iterations', run.iteration.id)
  const resources = taskElements(store.listConfig('resources'), run.project.id, run.iteration?.id)
  const snapshot = applyApiRestrictions(run, project, resources)
  return sharedGuideScope(snapshot, [...snapshot.resources, ...resources], resource => apiGuideSourceRestricted(resource, run),
    { project: project ?? { ...run.project, agentGuide: undefined }, iteration })
}

export function continuationOutputs(store: Store, run: Run, stage: StageSnapshot, parent: Run) {
  if (!stage.engine || parent.archivedAt || parent.project.id !== run.project.id || parent.iteration?.id !== run.iteration?.id) return []
  if (!parent.stages.some(item => item.kind === 'agent' && item.engine && item.engine.mode !== 'agent')) return []
  if (isApiExecutor(stage.engine)) {
    const source = effectiveApiRun(store, parent)
    if (hasLocalExperienceContext(parent) || !usesProjectFiles(run.project, run) || !usesProjectFiles(source.project, source) || hasHiddenGuides(parent, source)
      || run.resources.some(resource => sharing(resource, run, stage) === 'excluded')
      || source.resources.some(resource => sharing(resource, source) === 'excluded')) return []
  }
  return readOnlyOutputs(parent, store.conversationEvents(parent.id))
}

export function sessionHasNewerTurns(store: Store, run: Run, parent: Run, provider: Executor['provider'], source: Attempt) {
  return store.sessionHasNewerTurns(run.project.directory, parent.id, provider, source)
}

export async function readRunContext(store: Store, saved: Run, stageIndex: number, entryId?: string, signal = AbortSignal.timeout(15_000), readLocal?: ReadLocalContext, page?: number) {
  const snapshot = canEditTask(saved) ? { ...saved, ...latestContext(store, saved) } : saved
  const stage = snapshot.stages[stageIndex]
  if (!stage) throw new HttpError(404, '找不到任务阶段')
  const api = stage.engine && isApiExecutor(stage.engine)
  const effective = api ? effectiveApiRun(store, snapshot) : snapshot
  const { scope: run } = await resolveGuideScope(effective, effective.project.directory,
    api ? effective.resources.filter(resource => sharing(resource, effective, stage) === 'excluded') : [])
  const background = [...agentGuideEntries(run), ...projectEntries(run)]
  const ids = new Set(stageResourceIds(stage, run))
  const resources = run.resources.filter(resource => ids.has(resource.id)
    && (!stage.engine || !isApiExecutor(stage.engine) || sharing(resource, run, stage) !== 'excluded'))
  const parent = run.continuation && store.getRun(run.continuation.parentId)
  const outputs = (!entryId || entryId.startsWith('output:')) && parent && !hasHiddenGuides(snapshot, run)
    ? continuationOutputs(store, run, stage, parent) : []
  if (!entryId) return [...background.map(({ id, label }) => ({ id, label })), ...resources.map(resource => ({ id: `resource:${resource.id}`, label: resource.name })),
    ...outputs.map(({ id, label }) => ({ id, label }))]
  const output = outputs.find(item => item.id === entryId)
  if (output) return output
  const entry = background.find(item => item.id === entryId)
  const guide = agentGuides(run).find(item => item.id === entryId)
  if (entry && guide?.path) return { ...entry, ...(readLocal ? { local: await readLocal(guide.path) } : { path: guide.path }) }
  if (entry) return entry
  const resource = resources.find(item => `resource:${item.id}` === entryId)
  if (!resource) throw new HttpError(404, '找不到关联的上下文条目')
  try {
    const resolved = await resolveResourcePage(store, `run:${run.id}:${stageIndex}`, resource, run.accounts,
      run.project.directory, signal, account => store.readAccountPassword(account), page)
    if (resource.kind === 'file' && readLocal) return { ...resolved, local: await readLocal(resolved.content) }
    return resolved
  }
  catch (error) { throw error instanceof HttpError ? error : new HttpError(502, errorMessage(error)) }
}

export async function preparePrompts(store: Store, getOrigin: () => string, run: Run, stage: StageSnapshot, signal: AbortSignal, testLogs?: string, preview = false, desktop = false, templates?: PromptTemplateSnapshot) {
  const origin = getOrigin()
  const parent = run.continuation && requireRun(store, run.continuation.parentId)
  const fork = parent && run.continuation?.mode === 'fork'
    ? forkSource(store, parent, run.project.directory, stage, run.continuation.turn) : undefined
  const source = parent && run.stageIndex === 0 && !run.templateName && run.continuation?.mode !== 'handoff'
    ? run.continuation?.mode === 'fork' ? fork : compatibleSession(parent, run.project.directory, stage) : undefined
  const history = parent && source ? source.attempt.historyChars ?? store.attemptHistorySize(parent.id, source.index, source.attempt.number) : 0
  const canResume = parent && source && (fork || !sessionHasNewerTurns(store, run, parent, stage.engine!.provider, source.attempt))
  const scopeChanged = parent && !!run.details?.scope && run.details.scope !== parent.details?.scope
  const compareContext = !!canResume && (run.continuation?.mode === 'resume' || !!fork ||
    (history <= resumeHistoryLimit && !scopeChanged && run.taskType !== 'migration'))
  const sources: ContextSource[] = []
  const missing: string[] = []
  const apiExecutor = !!stage.engine && isApiExecutor(stage.engine)
  const snapshot = run
  if (apiExecutor) run = effectiveApiRun(store, run)
  const permittedGuides = new Set(agentGuides(run).map(guide => guide.id))
  const guideFiles = await resolveGuideScope(run, run.project.directory,
    apiExecutor ? run.resources.filter(resource => sharing(resource, run, stage) === 'excluded') : [])
  run = guideFiles.scope
  missing.push(...guideFiles.warnings)
  if (!preview) for (const warning of guideFiles.warnings) store.append(run, 'system', '资料暂不可用', { text: warning })
  const entries = [...agentGuideEntries(run, guideFiles.versions), ...projectEntries(run)]
  const experiences = !apiExecutor && !preview && !desktop && stage.engine && !stage.promptOverride ? matchingExperiences(store, run) : []
  entries.push(...experiences.map(({ id, text }) => ({ id: `experience:${id}`, label: `项目经验 · ${text.slice(0, 40)}`, value: text })))
  const hiddenGuides = apiExecutor && hasHiddenGuides(snapshot, run)
  const restricted = apiExecutor && (hiddenGuides || hasLocalExperienceContext(run) || run.resources.some(resource => sharing(resource, run) === 'excluded'))
  const parentHasPrivateContext = apiExecutor && parent && (hasLocalExperienceContext(parent) || hasHiddenGuides(parent, effectiveApiRun(store, parent)))
  const resources = new Map(run.resources.map(resource => [resource.id, resource]))
  const ordered = stageResourceIds(stage, run).flatMap(id => resources.get(id) ?? [])
  const resolvedGuides = new Set(agentGuides(run).map(guide => guide.id))
  const scopeItems: PromptContextItem[] = [
    ...agentGuides(snapshot).filter(guide => !resolvedGuides.has(guide.id)).map(({ id, label }): PromptContextItem => ({
      id, label, status: permittedGuides.has(id) ? 'unavailable' : 'excluded',
    })),
    ...ordered.flatMap((resource): PromptContextItem[] => {
      if (!apiExecutor || sharing(resource, run, stage) !== 'excluded') return []
      return [{ id: `resource:${resource.id}`, label: resource.name, status: 'excluded',
        detail: '资料发送范围已排除' }]
    }),
  ]
  if (run.resources.length > ordered.length) scopeItems.push({
    id: 'outside-stage', label: '未纳入本阶段的要素', status: 'excluded', detail: `${run.resources.length - ordered.length} 项`,
  })
  const deferUrl = preview || !!stage.promptOverride || (!!parent && !compareContext)
  const readResource = (resource: Run['resources'][number]) => resolveResource(resource, run.accounts,
    run.project.directory, signal, account => store.readAccountPassword(account))
  async function prepareResource(resource: Run['resources'][number], fetched?: PromiseSettledResult<Awaited<ReturnType<typeof readResource>> | undefined>) {
    const use = resourceUse(resource, run, stage, run)
    try {
      const level = resource.iterationId ? '迭代要素' : '项目要素'
      const entryId = `resource:${resource.id}`
      const detailUrl = `${origin}/api/runs/${encodeURIComponent(run.id)}/context/${encodeURIComponent(entryId)}?stage=${run.stageIndex}`
      const share = apiExecutor ? sharing(resource, run, stage) : 'auto'
      if (share === 'excluded') return
      if (share === 'on-demand' || use === 'on-demand') {
        const apiTool = apiExecutor && !desktop
        sources.push({ id: entryId, level, reference: true, name: resource.name, category: resource.category,
          source: apiTool ? '通过资料工具按需读取' : '通过任务资料索引按需读取', content: apiTool ? '' : detailUrl, prompt: '',
          disposition: 'on-demand' })
        entries.push({ id: entryId, label: resource.name, value: '' })
        return
      }
      const deferred = resource.kind === 'url' && resource.fetch && deferUrl
      if (fetched?.status === 'rejected') throw fetched.reason
      const resolved = preview && deferred
        ? { name: resource.name, category: resource.category, prompt: resource.prompt, source: '通过任务资料索引读取在线资料',
            content: apiExecutor && !desktop ? entryId : detailUrl }
        : fetched?.value ?? await readResource(deferred ? { ...resource, fetch: false } : resource)
      const readError = 'readError' in resolved ? resolved.readError : undefined
      if (readError) {
        missing.push(readError)
        if (!preview) store.append(run, 'system', '资料暂不可用', { text: readError })
      }
      const reference = resource.kind === 'file' || (resource.kind === 'url' && (!resource.fetch || deferred || !!readError))
      const pagination = resource.kind === 'url' && !reference ? paginateUrlDocument(resolved.content) : undefined
      const document = pagination && pagination.pages.length > 1
        ? { pageCount: pagination.pages.length, sections: pagination.sections.slice(0, 6) } : undefined
      const file = resource.kind === 'file' ? await stat(resolve(run.project.directory, resolved.content)) : undefined
      sources.push({ id: entryId, level, reference, ...resolved, document,
        disposition: deferred ? stage.promptOverride ? 'on-demand' : preview ? 'pending' : 'on-demand' : undefined })
      entries.push({ id: entryId, label: resource.name, value: JSON.stringify({ level, ...resolved }),
        version: file ? `${file.size}:${file.mtimeMs}:${file.ctimeMs}` : undefined })
    } catch (error) {
      signal.throwIfAborted()
      if (!preview && !run.goal && !stage.promptOverride) throw error
      const note = errorMessage(error)
      missing.push(note)
      scopeItems.push({ id: `resource:${resource.id}`, label: resource.name, status: 'unavailable' })
      if (!preview) store.append(run, 'system', '资料暂不可用', { text: note })
    }
  }
  for (let offset = 0; offset < ordered.length; offset += 4) {
    signal.throwIfAborted()
    const batch = ordered.slice(offset, offset + 4)
    const fetched = await Promise.allSettled(batch.map(resource => {
      const share = apiExecutor ? sharing(resource, run, stage) : 'auto'
      if (!deferUrl && resource.kind === 'url' && resource.fetch && share === 'auto' &&
        resourceUse(resource, run, stage, run) !== 'on-demand') return readResource(resource)
    }))
    for (const [index, resource] of batch.entries()) {
      await prepareResource(resource, fetched[index])
    }
  }
  signal.throwIfAborted()
  const previous = restricted ? undefined : run.attempts[run.stageIndex - 1]?.at(-1)
  const outgoingLogs = restricted && testLogs ? JSON.stringify({ code: run.attempts[run.stageIndex]?.at(-1)?.test?.code }) : testLogs
  const prompts = buildPrompts({
    run, stage, parent, source, previous, sources, entries, missing, scopeItems,
    outputs: parent && !hiddenGuides ? continuationOutputs(store, run, stage, parent) : undefined,
    testLogs: outgoingLogs, restrictDerived: restricted,
    origin, compareContext, preview, desktop,
    templates: templates ?? run.promptTemplates ?? runPromptTemplates(store, run.project.id, run.taskType),
    original: source?.attempt.contextStamps ?? (parent && source ? originalContext(parent, source.stage) : []),
  })
  return { ...prompts, parent, source, fork, history, entries, experiences, shareHandoff: !restricted && !parentHasPrivateContext }
}
