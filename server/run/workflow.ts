import { randomUUID } from 'node:crypto'
import { apiAgentInstructions, requirePromptTemplate, runPromptTemplates } from '../prompts/templates.ts'
import { promptTemplateError } from '../../shared/prompt-templates.ts'
import type { PromptTemplateSnapshot, PromptTemplateTrial } from '../../shared/prompt-templates.ts'
import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import { canArchiveTask, canEditTask, isApiExecutor, terminalStatuses } from '../../shared/contracts.ts'
import type { ArchivedRun, Attempt, ContextDifference, ContextSnapshot, Dispatch, FileChange, FileChangePreview, QueuedRunFollowup, Run, RunFollowupDelivery, RunStatus, StageSnapshot } from '../../shared/contracts.ts'
import { reviewImageId } from '../../shared/task-review.ts'
import { maxGoalImages } from '../../shared/goal-images.ts'
import type { TaskReviewWrite } from '../../shared/schemas.ts'
import { defaultTaskTitle } from '../../shared/context.ts'
import { handoffRetrySource } from '../../shared/continuations.ts'
import { sharing, usesProjectFiles } from '../../shared/task-context.ts'
import { approvalLabels } from '../../shared/engines.ts'
import type { ApprovalMode } from '../../shared/engines.ts'
import type { Preferences } from '../../shared/preferences.ts'
import { planDateError, taskPlanDates, taskPlanSnapshot } from '../../shared/plans.ts'
import type { PlanScheduleChange, TaskPlanSnapshot } from '../../shared/plans.ts'
import { findExecutable } from '../executors/local/discovery.ts'
import { compatibleSession, saveHandoff, stamp } from './continuation-context.ts'
import { forkSource } from './conversation-branches.ts'
import { EngineSession } from '../executors/local/session.ts'
import type { EngineHooks } from '../executors/local/types.ts'
import { HttpError, errorMessage } from '../errors.ts'
import { changedWorkspaceFiles, workspaceContents } from './file-acceptance.ts'
import { fileChangePreview } from './file-preview.ts'
import { buildHandoffExport } from './handoff-export.ts'
import { checkLaunch, launchBlockers } from './launch-check.ts'
import { checkEngine } from '../executors/local/connections.ts'
import { attentionContinuations } from './task-attention.ts'
import { ModelApiSession } from '../executors/api/session.ts'
import type { ReadLocalContext } from '../executors/api/session.ts'
import { CommandProcess } from '../processes.ts'
import { projectDirectory, withinDirectory } from '../resources/index.ts'
import type { JsonObject } from '../rpc.ts'
import { object, string } from '../rpc.ts'
import { Store } from '../storage/index.ts'
import { resolveWorkspace } from '../workspace/directories.ts'
import { requireActiveProject, workspaceIteration } from '../workspace/sharing.ts'

import { contextDifference as storeContextDifference, contextSnapshot, latestContext, planRun, requireActiveRun as storeActiveRun, requireEditableRun as storeEditableRun, requireRun as storeRun, requireUnarchivedRun as storeUnarchivedRun, taskIteration as storeTaskIteration } from './workflow-plan.ts'
import { effectiveApiRun, preparePrompts, readRunContext } from './workflow-context.ts'
import { hasLocalExperienceContext } from '../project-experiences.ts'

type Followup = QueuedRunFollowup | { text: string; seq: number; delivered: Promise<boolean> }
type Control = {
  steering?: Set<Promise<void>>
  run: Run; abort: AbortController; followups: Followup[]; agent?: EngineSession | ModelApiSession; command?: CommandProcess
  gate?: ReturnType<typeof Promise.withResolvers<'next' | 'followup'>>; done?: Promise<void>; stopTimer?: NodeJS.Timeout; turn?: number
}

const runningStatuses = new Set<RunStatus>(['running', 'waiting_input', 'waiting_approval', 'waiting_stage'])
const time = () => new Date().toISOString()
const maxRecordedFiles = 200
const maxAttemptPreviewBytes = 512 * 1024
function validateTaskPlan(dueDate: string | undefined, startDate?: string | null) {
  if (!dueDate) {
    if (startDate) throw new HttpError(400, '请填写交付日期')
    return
  }
  const error = planDateError(taskPlanDates(startDate, dueDate))
  if (error) throw new HttpError(400, error)
}

export class Workflow {
  private active = new Map<string, Control>()
  private closing = false
  readonly store: Store
  private preferences: () => Preferences
  private origin: () => string

  constructor(store: Store, preferences: () => Preferences, origin: () => string) {
    this.store = store
    this.preferences = preferences
    this.origin = origin
  }

  hasWork() {
    return [...this.active.values()].some(control => !terminalStatuses.has(control.run.status)) || this.store.hasQueuedRuns()
  }

  async waitForCleanup() { await Promise.allSettled([...this.active.values()].map(control => control.done)) }

  hasProjectCleanup(projectId: string) {
    return [...this.active.values()].some(control => control.run.project.id === projectId)
  }

  hasIterationCleanup(iterationId: string) {
    return [...this.active.values()].some(control => control.run.iteration?.id === iterationId)
  }

  requireRun(id: string) {
    return storeRun(this.store, id)
  }

  requireUnarchivedRun(id: string) {
    return storeUnarchivedRun(this.store, id)
  }

  requireActiveRun(id: string) {
    return storeActiveRun(this.store, id)
  }

  private taskIteration(projectId: string, id?: string) {
    return storeTaskIteration(this.store, projectId, id)
  }

  private requireEditableRun(id: string) {
    return storeEditableRun(this.store, id)
  }

  private requireFailedReview(parent: Run, itemId: string) {
    const item = parent.reviewItems?.find(item => item.id === itemId)
    if (parent.status !== 'succeeded' || item?.review?.status !== 'failed') {
      throw new HttpError(409, '该验收项已变更，请重新查看任务结果')
    }
    if (attentionContinuations(this.store, parent.id).some(child => child.continuation?.reviewItemId === itemId)) {
      throw new HttpError(409, '该验收项已有续改任务，请在任务记录查看')
    }
    return { ...item, review: item.review }
  }

  rename(id: string, title: string) {
    const stored = this.requireUnarchivedRun(id)
    const run = this.active.get(id)?.run ?? stored
    if (this.store.getConfig('projects', run.project.id)?.archivedAt) throw new HttpError(409, '请先恢复归档项目')
    if (run.iteration && this.store.getConfig('iterations', run.iteration.id)?.archivedAt) throw new HttpError(409, '请先恢复归档迭代')
    if (title !== run.title) this.store.saveRunTitle(run, title)
  }

  private taskPlanOwner(id: string) {
    const stored = this.requireUnarchivedRun(id)
    const run = this.active.get(id)?.run ?? stored
    if (run.iteration || run.continuation || this.store.runRootId(id) !== id) throw new HttpError(409, '请选择项目直属任务的原始会话')
    const project = this.store.getConfig('projects', run.project.id)
    if (!project || project.archivedAt) throw new HttpError(409, '请先恢复任务所属项目')
    return run
  }

  private requireCurrentTaskPlan(run: Run, expected: TaskPlanSnapshot) {
    const current = taskPlanSnapshot(run)
    if (!current || current.startDate !== expected.startDate || current.endDate !== expected.endDate ||
      current.status !== expected.status || current.notes !== expected.notes || current.postponementNote !== expected.postponementNote) {
      throw new HttpError(409, '排期已变更，请关闭弹窗并重新查看')
    }
  }

  updateTaskPlan(id: string, patch: PlanScheduleChange, createForProject?: string, expected?: TaskPlanSnapshot) {
    const run = this.taskPlanOwner(id)
    if (expected) this.requireCurrentTaskPlan(run, expected)
    if (createForProject !== undefined) {
      if (run.project.id !== createForProject) throw new HttpError(409, '任务所属项目已变更，请重新选择')
      if (run.dueDate) throw new HttpError(409, '该任务已有排期，请重新查看后编辑')
    } else if (!run.dueDate) throw new HttpError(409, '任务没有可编辑的项目排期')
    const { name, startDate, endDate, ...metadata } = patch
    const selectedStart = startDate ?? run.taskPlan?.startDate ?? (endDate && endDate !== run.dueDate ? run.dueDate : undefined)
    const dueDate = endDate ?? run.dueDate
    if (!dueDate) throw new HttpError(400, '请填写交付日期')
    const dates = taskPlanDates(selectedStart, dueDate)
    validateTaskPlan(dates.endDate, dates.startDate)
    this.store.saveRunPlan(run, {
      title: name ?? run.title, hasCustomTitle: name ? true : run.hasCustomTitle, dueDate: dates.endDate,
      taskPlan: { ...(createForProject === undefined && run.taskPlan), ...metadata, startDate: selectedStart },
    })
    return run
  }

  removeTaskPlan(id: string, expected: TaskPlanSnapshot) {
    const run = this.taskPlanOwner(id)
    if (!run.dueDate && !run.taskPlan) return run
    this.requireCurrentTaskPlan(run, expected)
    this.store.saveRunPlan(run, { title: run.title, hasCustomTitle: run.hasCustomTitle, dueDate: undefined, taskPlan: undefined })
    return run
  }

  recover() {
    for (const run of this.store.unfinishedRuns()) {
      this.endRun(run, 'interrupted', '服务已重启，可手动重试当前阶段')
    }
  }

  private async dispatchTarget(input: Dispatch, parent?: Run) {
    const project = this.store.getConfig('projects', input.projectId)
    const template = input.templateId ? this.store.getConfig('templates', input.templateId) : undefined
    if (!project) throw new HttpError(404, '所选项目已删除')
    if (project.archivedAt) throw new HttpError(409, '请先恢复归档项目')
    if (input.templateId && !template) throw new HttpError(404, '所选流水线模板已删除')
    const selectedWorkspace = input.workspaceDirectory ?? parent?.workspaceDirectory
    project.directory = selectedWorkspace ? await resolveWorkspace(project, selectedWorkspace) : await projectDirectory(project.directory)
    const iterationId = input.iterationId === undefined && selectedWorkspace && !parent
      ? workspaceIteration(this.store, project.id, project.directory) : input.iterationId ?? undefined
    return { project, template, selectedWorkspace, iteration: this.taskIteration(project.id, iterationId), iterationId }
  }

  async checkNewLaunch(input: Dispatch) {
    const { project, template, iteration, iterationId } = await this.dispatchTarget(input)
    const { catalog, resources, stages } = await planRun(this.store, this.preferences(), { ...input, iterationId }, project, template)
    if (input.firstReadOnly) {
      const engine = stages[0].engine
      if (!engine || isApiExecutor(engine)) throw new HttpError(400, '请选择本机 Codex')
      const firstReadOnlyHealth = await checkEngine(engine, project.directory, catalog.accounts.map(account => account.secretEnv), false, project.id)
      return { directory: project.directory, firstReadOnlyHealth, checked: [], skipped: 0, warnings: [],
        stages: [{ name: stages[0].name, executor: engine.name, mode: engine.mode, approval: engine.approvalMode, acceptance: '查看输出' }] }
    }
    return checkLaunch(this.store, { ...input, project, iteration, stages, resources, accounts: catalog.accounts })
  }

  private async savedLaunchTarget(run: Run) {
    const latest = latestContext(this.store, run)
    if (latest.project.archivedAt) throw new HttpError(409, '请先恢复归档项目')
    if (latest.iteration?.archivedAt) throw new HttpError(409, '请先恢复归档迭代')
    const directory = run.workspaceDirectory ? await resolveWorkspace(this.store.getConfig('projects', run.project.id)!, run.workspaceDirectory)
      : await projectDirectory(latest.project.directory)
    return { latest, project: { ...latest.project, directory } }
  }

  private async requireLaunchReady(stages: StageSnapshot[]) {
    const blockers = await launchBlockers(this.store, stages)
    if (blockers.length) throw new HttpError(409, blockers.join(' '))
  }

  async checkSavedLaunch(id: string) {
    const run = this.requireEditableRun(id)
    const { latest, project } = await this.savedLaunchTarget(run)
    return checkLaunch(this.store, { ...run, ...latest, project })
  }

  async dispatch(input: Dispatch) {
    if (this.closing) throw new HttpError(503, '服务正在退出')
    const existing = this.store.getRun(input.requestId)
    if (existing) return existing
    const parent = input.continuation && this.requireUnarchivedRun(input.continuation.parentId)
    const { project, template, selectedWorkspace, iteration, iterationId } = await this.dispatchTarget(input, parent)
    if (input.continuation?.write && template) throw new HttpError(400, '切换为写入模式需要直接执行')
    input = { ...input, iterationId, ...(input.firstReadOnly && { approvalMode: 'auto-deny' as const }) }
    if (parent && (!['succeeded', 'interrupted'].includes(parent.status) || parent.project.id !== project.id || parent.iteration?.id !== iteration?.id)) {
      throw new HttpError(400, '请选择同项目和迭代中已完成或已中断的来源任务')
    }
    const { catalog, resources, taskType, stages } = await planRun(this.store, this.preferences(), input, project, template, parent)
    if (parent && input.continuation?.mode === 'resume' && (template || !compatibleSession(parent, project.directory, stages[0]))) {
      throw new HttpError(400, '续接原会话需要沿用工作目录、引擎、模型和运行模式，并直接执行。也可选择用交接摘要开启新会话。')
    }
    if (parent && input.continuation?.mode === 'fork' && (template || !forkSource(this.store, parent, project.directory, stages[0], input.continuation.turn))) {
      throw new HttpError(409, '无法从所选轮次创建分支，请核对项目目录和 Codex 引擎配置')
    }
    if (input.start !== false) await this.requireLaunchReady(stages)
    const duplicate = this.store.getRun(input.requestId)
    if (duplicate) return duplicate
    if (this.closing) throw new HttpError(503, '服务正在退出')
    requireActiveProject(this.store, project.id)
    const currentParent = parent && this.requireUnarchivedRun(parent.id)
    let reviewItems: Run['reviewItems'] = input.reviewItems
    let goalImages = input.goalImages
    const reviewItemId = input.continuation?.reviewItemId
    if (reviewItemId) {
      if (!currentParent) throw new HttpError(400, '请选择验收项来源任务')
      const item = this.requireFailedReview(currentParent, reviewItemId)
      reviewItems = [{ id: item.id, text: item.text }]
      if (input.continuation?.includeReviewScreenshot) {
        if (!item.review.screenshot) throw new HttpError(409, '该验收项的截图已变更')
        if ((goalImages?.length ?? 0) >= maxGoalImages) throw new HttpError(400, '本次任务图片已达到上限')
        const { mimeType, bytes } = this.store.goalImage(currentParent.id, reviewImageId(item.id))
        goalImages = [...goalImages ?? [], { id: randomUUID(), offset: input.goal?.length ?? 0, content: { mimeType, data: bytes.toString('base64') } }]
      }
    }
    const dueDate = parent || iterationId ? undefined : input.dueDate ?? undefined
    const planStartDate = parent || iterationId ? undefined : input.planStartDate ?? undefined
    validateTaskPlan(dueDate, planStartDate)
    const run: Run = {
      id: input.requestId, title: input.title || defaultTaskTitle(input.goal), hasCustomTitle: !!input.title, brief: input.brief,
      dueDate, taskPlan: planStartDate ? { startDate: planStartDate } : undefined,
      goalImages: goalImages?.map(({ id, offset }) => ({ id, offset })), reviewItems,
      goal: input.goal, taskType, details: input.details, approvalMode: input.approvalMode, project, firstReadOnly: input.firstReadOnly,
      iteration: this.taskIteration(project.id, iterationId), templateName: template?.name ?? '', templateId: template?.id, stages, resources,
      workspaceDirectory: selectedWorkspace ? project.directory : undefined,
      apiFiles: input.apiFiles ?? parent?.apiFiles, apiExcluded: input.apiExcluded ?? parent?.apiExcluded,
      extraResourceIds: input.extraResourceIds ?? parent?.extraResourceIds,
      continuation: parent && input.continuation ? { ...input.continuation, parentTitle: parent.title } : undefined,
      accounts: catalog.accounts.filter(account => resources.some(resource => resource.accountId === account.id)),
      started: input.start !== false,
      promptTemplates: input.start !== false ? runPromptTemplates(this.store, project.id, taskType) : undefined,
      status: input.start === false ? 'saved' : 'queued', stageIndex: 0, attempts: stages.map(() => []), pending: [], createdAt: time(), updatedAt: time(),
    }
    this.store.saveRun(run, false, false, goalImages)
    if (input.start === false) {
      this.store.append(run, 'system', '任务已保存', { text: '尚未开始执行，可在任务页开始' })
      return this.requireRun(run.id)
    }
    this.pump()
    return this.requireRun(run.id)
  }

  async update(id: string, input: Dispatch) {
    if (this.closing) throw new HttpError(503, '服务正在退出')
    const run = this.requireEditableRun(id)
    const project = this.store.getConfig('projects', input.projectId)
    if (!project) throw new HttpError(404, '所选项目已删除')
    if (project.archivedAt) throw new HttpError(409, '请先恢复归档项目')
    const template = input.templateId ? this.store.getConfig('templates', input.templateId) : undefined
    if (input.templateId && !template) throw new HttpError(404, '所选流水线模板已删除')
    const iterationId = input.iterationId ?? undefined
    this.taskIteration(project.id, iterationId)
    if (run.continuation && (input.projectId !== run.project.id || iterationId !== run.iteration?.id)) {
      throw new HttpError(400, '续改任务不能更换项目或迭代')
    }
    const selectedWorkspace = input.workspaceDirectory ?? (project.id === run.project.id ? run.workspaceDirectory : undefined)
    project.directory = selectedWorkspace ? await resolveWorkspace(project, selectedWorkspace) : await projectDirectory(project.directory)
    if (run.continuation?.write && template) throw new HttpError(400, '切换为写入模式需要直接执行')
    const parent = run.continuation?.write ? this.requireUnarchivedRun(run.continuation.parentId) : undefined
    const { catalog, resources, taskType, stages } = await planRun(this.store, this.preferences(), { ...input, continuation: parent ? run.continuation : undefined }, project, template, parent)
    if (this.requireEditableRun(id).revision !== run.revision) throw new HttpError(409, '任务状态已变更')
    requireActiveProject(this.store, project.id)
    const sameTemplate = run.templateId ? run.templateId === template?.id : run.templateName === (template?.name ?? '')
    if (sameTemplate) for (const [index, stage] of stages.entries()) {
      const prior = run.stages[index]
      if (stage.engine && prior?.kind === stage.kind && (!template || prior.name === stage.name)) stage.promptOverride = prior.promptOverride
    }
    const directPlan = !run.continuation && !iterationId
    const dueDate = directPlan ? (input.dueDate === undefined ? run.dueDate : input.dueDate ?? undefined) : undefined
    const retainedStart = run.taskPlan?.startDate ?? (dueDate !== run.dueDate ? run.dueDate : undefined)
    const planStartDate = directPlan && dueDate
      ? (input.planStartDate === undefined ? retainedStart : input.planStartDate ?? undefined) : undefined
    if (directPlan) validateTaskPlan(dueDate, planStartDate ?? input.planStartDate)
    const taskPlan = dueDate && (run.taskPlan || planStartDate) ? { ...run.taskPlan, startDate: planStartDate } : undefined
    const updated: Run = {
      ...run, title: input.title || defaultTaskTitle(input.goal), hasCustomTitle: !!input.title,
      dueDate, taskPlan,
      brief: input.brief, goal: input.goal, taskType, details: input.details, approvalMode: input.approvalMode,
      goalImages: input.goalImages?.map(({ id, offset }) => ({ id, offset })) ?? run.goalImages,
      reviewItems: run.continuation?.reviewItemId ? run.reviewItems : input.reviewItems ?? run.reviewItems,
      apiFiles: input.apiFiles, apiExcluded: input.apiExcluded, extraResourceIds: input.extraResourceIds ?? run.extraResourceIds,
      savedContext: run.savedContext ?? contextSnapshot(run),
      project, iteration: this.taskIteration(project.id, iterationId), templateName: template?.name ?? '', templateId: template?.id,
      workspaceDirectory: selectedWorkspace ? project.directory : undefined,
      stages, resources, pending: [], error: undefined,
      accounts: catalog.accounts.filter(account => resources.some(resource => resource.accountId === account.id)),
    }
    this.store.saveRun(updated, true, true, input.goalImages)
    this.store.append(updated, 'system', '任务已更新', { text: '任务配置已更新，尚未开始执行' })
    return this.requireRun(updated.id)
  }

  review(id: string, itemId: string, input: TaskReviewWrite) {
    const run = this.requireActiveRun(id)
    if (run.status !== 'succeeded' || input.revision !== (run.revision ?? 0)) {
      throw new HttpError(409, '任务已变更，请重新核对验收结果')
    }
    const item = run.reviewItems?.find(item => item.id === itemId)
    if (!item) throw new HttpError(404, '找不到验收项')
    if (attentionContinuations(this.store, run.id).some(child => child.continuation?.reviewItemId === itemId)) {
      throw new HttpError(409, '请在当前续改任务中复验此项')
    }
    const evidence = input.evidence
    if (evidence) {
      const attempt = run.attempts[evidence.stage]?.find(attempt => attempt.number === evidence.attempt)
      const valid = evidence.kind === 'test' ? !!attempt?.test
        : attempt?.fileChanges?.files.some(file => file.path === evidence.path) ?? attempt?.acceptance?.files?.includes(evidence.path)
      if (!valid) throw new HttpError(400, '找不到该次尝试的验收证据')
    }
    const screenshot = input.screenshot === null ? undefined : input.screenshot ? true : item.review?.screenshot
    item.review = { status: input.status, note: input.note, evidence, screenshot }
    this.store.saveReview(run, itemId, input.screenshot)
  }

  requirePromptStage(id: string, stageIndex: number) {
    const run = this.requireEditableRun(id)
    const stage = run.stages[stageIndex]
    if (!stage) throw new HttpError(404, '找不到任务阶段')
    if (!stage.engine) throw new HttpError(409, '当前阶段没有 Agent 提示词')
    return { run, stage }
  }

  async previewPrompt(id: string, stageIndex: number) {
    const { run, stage } = this.requirePromptStage(id, stageIndex)
    const latest = latestContext(this.store, run)
    const { freshAssembly, resumePrompt, resumeContext, useResume, parent, shareHandoff } = await preparePrompts(this.store, this.origin,
      { ...run, ...latest, stageIndex }, latest.stages[stageIndex], AbortSignal.timeout(15_000),
      stage.kind === 'test' ? '测试执行后提供结果。' : undefined, true,
    )
    if (this.requireEditableRun(id).revision !== run.revision) throw new HttpError(409, '任务已变更，请重新查看提示词')
    if (!stage.promptOverride && useResume && resumePrompt) return { text: resumePrompt, edited: false, context: resumeContext }
    const result = freshAssembly(parent, shareHandoff)
    return { ...result, text: stage.promptOverride ?? result.text, edited: !!stage.promptOverride }
  }

  async desktopPrompt(id: string, stageIndex: number) {
    const run = this.requireUnarchivedRun(id)
    const snapshot = canEditTask(run) ? { ...run, ...latestContext(this.store, run), stageIndex } : { ...run, stageIndex }
    const stage = snapshot.stages[stageIndex]
    if (!stage) throw new HttpError(404, '找不到任务阶段')
    const { freshPrompt, parent, shareHandoff } = await preparePrompts(this.store, this.origin,
      snapshot, stage, AbortSignal.timeout(15_000), undefined, true, true,
    )
    if (this.requireUnarchivedRun(id).revision !== run.revision && canEditTask(run)) {
      throw new HttpError(409, '任务已更新，请重新复制')
    }
    return { text: freshPrompt(parent, shareHandoff) }
  }

  async previewTemplate(id: string, stageIndex: number, attemptNumber: number, templateId: string, body: string) {
    const run = this.requireUnarchivedRun(id)
    const stage = run.stages[stageIndex]
    const attempt = run.attempts[stageIndex]?.[attemptNumber - 1]
    const version = attempt?.promptTemplates?.[templateId]
    if (!stage?.engine || !attempt || !version) throw new HttpError(404, '找不到该尝试使用的提示词模板')
    const error = promptTemplateError(requirePromptTemplate(templateId), body)
    if (error) throw new HttpError(400, error)
    const draft = { ...version, body }
    if (templateId === 'api-agent') {
      return { text: apiAgentInstructions(draft, stage.kind === 'test' || stage.engine.mode !== 'agent') }
    }
    const templates = { ...run.promptTemplates, ...attempt.promptTemplates, [templateId]: draft }
    const test = stage.kind === 'test' ? JSON.stringify({ code: attempt.test?.code }) : undefined
    const { freshPrompt, resumePrompt, parent, shareHandoff } = await preparePrompts(this.store, this.origin,
      { ...run, stageIndex }, stage, AbortSignal.timeout(15_000), test, true, false, templates)
    if (this.requireUnarchivedRun(id).revision !== run.revision) throw new HttpError(409, '任务已更新，请重新预览')
    const text = attempt.promptTemplateId === 'task-resume' ? resumePrompt : freshPrompt(parent, shareHandoff)
    if (!text) throw new HttpError(409, '原会话上下文已变化，可在任务上下文查看历史正文')
    return { text }
  }

  async handoffExport(id: string, includeSensitive: boolean) {
    const run = this.requireUnarchivedRun(id)
    let context: ContextSnapshot = run
    let source = '任务上下文快照（项目或迭代已删除）'
    try {
      context = latestContext(this.store, run)
      source = '导出时的项目与迭代配置'
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 409) throw error
    }
    const result = await buildHandoffExport(run, context, source, includeSensitive)
    this.requireUnarchivedRun(id)
    return result
  }

  updatePrompt(id: string, stageIndex: number, text: string | null, revision?: number) {
    const { run, stage } = this.requirePromptStage(id, stageIndex)
    if (revision !== undefined && revision !== (run.revision ?? 0)) throw new HttpError(409, '任务已变更，请重新打开编辑器')
    stage.promptOverride = text ?? undefined
    this.store.saveRun(run, true)
    return run
  }

  contextDifference(id: string): ContextDifference {
    return storeContextDifference(this.store, id)
  }

  async start(id: string, expectedRevision?: number) {
    const control = this.active.get(id)
    if (control) throw new HttpError(409, '任务已经在执行')
    const run = this.requireRun(id)
    if (run.status !== 'saved') throw new HttpError(409, '当前任务无法开始')
    if (expectedRevision !== undefined && expectedRevision !== run.revision) throw new HttpError(409, '任务已变更，请重新核对上下文')
    const { latest, project } = await this.savedLaunchTarget(run)
    await this.requireLaunchReady(latest.stages)
    if (this.requireEditableRun(id).revision !== run.revision || JSON.stringify(latest) !== JSON.stringify(latestContext(this.store, run))) {
      throw new HttpError(409, '任务或项目资料已变更，请重新核对上下文')
    }
    if (this.closing) throw new HttpError(503, '服务正在退出')
    if (run.continuation?.reviewItemId) {
      this.requireFailedReview(this.requireUnarchivedRun(run.continuation.parentId), run.continuation.reviewItemId)
    }
    run.savedContext ??= contextSnapshot(run)
    Object.assign(run, latest, { project })
    run.promptTemplates = runPromptTemplates(this.store, run.project.id, run.taskType)
    run.started = true
    run.status = 'queued'
    this.store.saveRun(run, true)
    this.store.append(run, 'system', '任务已加入队列', { text: '等待可用工作目录后开始' })
    this.pump()
  }

  private pump() {
    if (this.closing) return
    for (const run of this.store.queuedRuns()) {
      const directory = run.project.directory
      if (this.active.has(run.id) || [...this.active.values()].some(({ run: active }) =>
        withinDirectory(directory, active.project.directory) || withinDirectory(active.project.directory, directory))) continue
      const control: Control = { run, abort: new AbortController(), followups: [] }
      this.active.set(run.id, control)
      control.done = this.execute(control).finally(() => {
        this.active.delete(run.id)
        this.pump()
      })
    }
  }

  private save(run: Run, status?: RunStatus) {
    if (status) run.status = status
    this.store.saveRun(run)
  }

  private runDuration(run: Run) {
    const attempts = run.attempts.flat()
    if (!attempts.length) return undefined
    return attempts.reduce((total, attempt) => {
      const end = attempt.endedAt ?? run.updatedAt
      return total + Math.max(0, Date.parse(end) - Date.parse(attempt.startedAt))
    }, 0)
  }

  private endRun(run: Run, status: 'failed' | 'stopped' | 'interrupted', error?: string) {
    if (status === 'interrupted') {
      const followups = [...run.recovery?.followups ?? [], ...run.queuedFollowups ?? []]
      const unconfirmed = [...run.recovery?.unconfirmed ?? []]
      if (run.sendingFollowup) unconfirmed.push(run.sendingFollowup)
      run.recovery = { status: run.status === 'stopping' ? run.recovery?.status ?? run.status : run.status,
        followups, unconfirmed }
    }
    run.durationMs = this.runDuration(run)
    run.error = error
    run.pending = []
    run.queuedFollowups = undefined
    run.sendingFollowup = undefined
    if (run.sessionWait) run.sessionWait = null
    const attempt = run.attempts[run.stageIndex]?.at(-1)
    if (attempt?.status === 'running') Object.assign(attempt, { status, endedAt: time(), error })
    this.save(run, status)
    if (error) this.store.append(run, 'system', '执行说明', { text: error })
  }

  private async execute(control: Control) {
    const { run, abort } = control
    run.durationMs = undefined
    try {
      while (run.stageIndex < run.stages.length) {
        abort.signal.throwIfAborted()
        const stage = run.stages[run.stageIndex]
        const attempts = run.attempts[run.stageIndex]
        const attempt: Attempt = { number: attempts.length + 1, status: 'running', startedAt: time() }
        const trial = run.nextPromptTrial
        if (stage.engine) {
          run.promptTemplates ??= runPromptTemplates(this.store, run.project.id, run.taskType)
        }
        const templates = { ...run.promptTemplates, ...trial }
        run.nextPromptTrial = undefined
        attempts.push(attempt)
        this.save(run, 'running')
        this.store.append(run, 'system', '阶段开始', { text: `${stage.name} · 第 ${attempt.number} 次尝试` })
        const compareWorkspace = stage.kind === 'test' || stage.acceptance === 'test' || !stage.engine || !isApiExecutor(stage.engine)
        const before = compareWorkspace ? await workspaceContents(run.project.directory, abort.signal) : undefined
        try {
          if (stage.kind === 'test') {
            const logs = await this.runTest(control, stage, attempt)
            if (stage.engine) {
              try { attempt.output = await this.runAgent(control, stage, attempt, templates, logs) }
              catch (error) {
                abort.signal.throwIfAborted()
                attempt.analysisError = errorMessage(error)
                this.store.append(run, 'system', '测试解读失败', { text: attempt.analysisError })
              }
            }
          } else {
            attempt.output = await this.runAgent(control, stage, attempt, templates)
            if (stage.acceptance === 'test') await this.runTest(control, stage, attempt)
          }
          abort.signal.throwIfAborted()
          await this.collectFileChanges(attempt, run.project.directory, before, control.agent, abort.signal)
          this.assessAttempt(stage, attempt)
          const hasNext = run.stageIndex + 1 < run.stages.length
          const needsReview = attempt.acceptance?.status === 'blocked' || attempt.acceptance?.status === 'failed'
            || (!!stage.acceptance && attempt.acceptance?.status === 'unchecked')
          if (hasNext && (stage.advance === 'manual' || needsReview)) {
            const followedUp = await this.waitForGate(control, attempt)
            if (followedUp && stage.acceptance === 'test') await this.runTest(control, stage, attempt)
            if (followedUp || before) {
              await this.collectFileChanges(attempt, run.project.directory, before, control.agent, abort.signal)
              this.assessAttempt(stage, attempt)
            }
          }
          abort.signal.throwIfAborted()
          Object.assign(attempt, { status: 'succeeded', endedAt: time() })
          if (!hasNext) {
            run.durationMs = this.runDuration(run)
            this.save(run, 'succeeded')
            return
          }
          this.save(run, 'running')
        } finally {
          const agent = control.agent
          control.agent = undefined
          try { await agent?.close() }
          finally {
            if (attempt.status === 'running' && (!attempt.fileChanges || abort.signal.aborted)) {
              const signal = AbortSignal.timeout(5000)
              await this.collectFileChanges(attempt, run.project.directory, before, agent, signal).catch(() => undefined)
            }
            control.followups = []
          }
        }
        run.stageIndex++
      }
    } catch (error) {
      if (abort.signal.aborted) this.endRun(run, this.closing ? 'interrupted' : 'stopped')
      else this.endRun(run, 'failed', errorMessage(error))
    } finally {
      if (control.stopTimer) clearTimeout(control.stopTimer)
    }
  }

  private async collectFileChanges(attempt: Attempt, directory: string, before: Awaited<ReturnType<typeof workspaceContents>> | undefined, agent: Control['agent'], signal: AbortSignal) {
    const after = before?.files ? await workspaceContents(directory, signal, before) : undefined
    const previews = new Map<string, FileChangePreview>()
    let remaining = maxAttemptPreviewBytes
    const record = (file: FileChange, oldText?: string, newText?: string) => {
      signal.throwIfAborted()
      if (remaining > 0 && oldText !== undefined && newText !== undefined) {
        const preview = fileChangePreview(oldText, newText)
        const bytes = Buffer.byteLength(JSON.stringify(preview))
        if (bytes <= remaining) {
          previews.set(file.path, preview)
          remaining -= bytes
        }
      }
      return file
    }
    if (before?.files && after?.files) {
      const files = changedWorkspaceFiles(before.files, after.files)
      attempt.fileChanges = { coverage: 'workspace', total: files.length, files: files.slice(0, maxRecordedFiles).map(file =>
        record(file, file.kind === 'added' ? '' : before.files.get(file.path)?.text, file.kind === 'deleted' ? '' : after.files.get(file.path)?.text)) }
    } else if (agent instanceof ModelApiSession) {
      const changes = await agent.verifiedChanges(signal)
      attempt.fileChanges = { coverage: 'api', total: changes.length, files: changes.slice(0, maxRecordedFiles)
        .map(({ file, before, after }) => record(file, before, after)) }
    } else {
      attempt.fileChanges = { coverage: 'unavailable', files: [], total: 0, issue: before?.reason
        ? { phase: 'before', reason: before.reason } : after?.reason ? { phase: 'after', reason: after.reason } : undefined }
    }
    this.store.recordFilePreviews(attempt, previews)
  }

  private assessAttempt(stage: StageSnapshot, attempt: Attempt) {
    const changes = attempt.fileChanges
    const files = changes && changes.coverage !== 'unavailable' ? changes : undefined
    const listed = files?.files.slice(0, 100).map(file => file.path)
    if (attempt.acceptance?.status === 'blocked') attempt.acceptance.files = listed
    else if (stage.kind === 'test' || stage.acceptance === 'test') {
      attempt.acceptance = attempt.test?.code === 0 ? { status: 'passed', message: '配置的测试命令成功退出', files: listed }
        : { status: 'failed', message: attempt.test?.error ?? `测试命令退出码 ${attempt.test?.code ?? attempt.test?.signal ?? '未知'}`, files: listed }
    } else if (stage.acceptance === 'changes') {
      attempt.acceptance = !files ? { status: 'unchecked', message: '工作目录超出可核对范围或文件无法读取' }
        : files.total ? { status: 'passed', message: `已验证 ${files.total} 个文件发生变化`, files: listed }
          : { status: 'failed', message: '未发现符合验收要求的项目文件改动' }
    } else {
      attempt.acceptance = { status: 'unchecked', message: '此阶段未配置自动验收', files: listed }
    }
    if (stage.kind === 'test' && attempt.test?.code !== 0) {
      throw new Error(attempt.test?.error ?? `测试命令退出码 ${attempt.test?.code ?? attempt.test?.signal ?? '未知'}`)
    }
  }

  private excludeEnv(run: Run) {
    return [...run.accounts, ...this.store.listConfig('accounts')].map(account => account.secretEnv)
  }

  private async runTest(control: Control, stage: StageSnapshot, attempt: Attempt) {
    const { run, abort } = control
    const command = stage.testCommand!
    let tail = ''
    this.store.append(run, 'system', '测试命令', { text: [command.program, ...command.args].map(arg => JSON.stringify(arg)).join(' ') })
    const child = new CommandProcess({ ...command, cwd: run.project.directory, excludeEnv: this.excludeEnv(run) }, (stream, text) => {
      tail = `${tail}[${stream}] ${text}`.slice(-18_000)
      this.store.appendOutput(run, 'test_output', stream, { text })
    })
    control.command = child
    const result = await child.done
    control.command = undefined
    attempt.test = result
    this.store.append(run, 'test_result', '测试结果', result)
    this.save(run)
    abort.signal.throwIfAborted()
    return JSON.stringify({ command, result, recentLogs: tail }, null, 2)
  }

  async readContext(id: string, stageIndex: number, entryId?: string, signal = AbortSignal.timeout(15_000), readLocal?: ReadLocalContext, page?: number) {
    return readRunContext(this.store, this.requireUnarchivedRun(id), stageIndex, entryId, signal, readLocal, page)
  }

  private async runAgent(control: Control, stage: StageSnapshot, attempt: Attempt, templates: PromptTemplateSnapshot, testLogs?: string) {
    const { run, abort } = control
    const engine = { ...stage.engine!, mode: testLogs === undefined ? stage.engine!.mode : 'ask' as const,
      approvalMode: run.approvalMode ?? stage.engine!.approvalMode }
    if (isApiExecutor(engine)) {
      const configured = this.store.getExecutor(engine.id)
      if (!configured || !isApiExecutor(configured)) {
        throw new HttpError(409, `厂商配置「${engine.name}」缺少密钥或当前用途不允许执行任务`)
      }
      engine.executionLimits = configured.executionLimits
    }
    const executable = isApiExecutor(engine) ? undefined : await findExecutable(engine)
    if (!isApiExecutor(engine) && !executable) throw new Error(`未找到 ${engine.name} 的本地 CLI，请检查引擎设置`)
    const estimated = preparePrompts(this.store, this.origin, run, stage, AbortSignal.any([abort.signal, AbortSignal.timeout(5000)]),
      testLogs === undefined ? undefined : '测试执行后提供结果。', true, false, templates).then(preview =>
        !stage.promptOverride && preview.useResume && preview.resumePrompt ? preview.resumeContext
          : preview.freshAssembly(preview.parent, preview.shareHandoff).context)
      .catch(() => undefined)
    const [estimate, prepared] = await Promise.all([
      estimated, preparePrompts(this.store, this.origin, run, stage, abort.signal, testLogs, false, false, templates),
    ])
    abort.signal.throwIfAborted()
    const { freshAssembly, resumePrompt, resumeContext, useResume, parent, source, fork, history, entries, shareHandoff, experiences } = prepared
    this.store.append(run, 'system', isApiExecutor(engine) ? '连接 API' : '连接 Agent', { text: engine.name })
    const hooks: EngineHooks = {
      emit: (kind, name, data) => {
        if (kind === 'agent_text' || kind === 'agent_item') attempt.historyChars = (attempt.historyChars ?? 0) + (JSON.stringify(data)?.length ?? 0)
        if (name === '写入授权已拒绝' || name === '自动拒绝授权') {
          attempt.acceptance = { status: 'blocked', message: '执行中有授权请求被拒绝，请核对目标完成情况' }
        }
        const chunk = name.endsWith('/outputDelta') || name.endsWith('/delta') || name.endsWith('_chunk') ||
          name === 'stderr' || name === 'session/update' && /_chunk$/.test(string(object(object(data).update).sessionUpdate))
        if (chunk && (kind === 'agent_text' || kind === 'agent_item' || kind === 'native')) this.store.appendOutput(run, kind, name, data)
        else this.store.append(run, kind, name, data)
      },
      request: request => {
        if (abort.signal.aborted) return
        run.pending = [...run.pending.filter(item => item.id !== request.id), request]
        this.syncWaiting(run)
      },
      resolved: id => {
        if (!run.pending.some(request => request.id === id)) return
        run.pending = run.pending.filter(request => request.id !== id)
        this.syncWaiting(run)
      },
      sessionWait: wait => {
        if (run.sessionWait === wait) return
        run.sessionWait = wait
        this.save(run)
      },
    }
    const apiRun = isApiExecutor(engine) ? effectiveApiRun(this.store, run) : run
    const excludedPaths = isApiExecutor(engine) ? await Promise.all(apiRun.resources
      .filter(resource => resource.kind === 'file' && sharing(resource, apiRun, stage) === 'excluded')
      .map(async resource => {
        const path = resolve(run.project.directory, resource.value)
        return { path, actual: await realpath(path).catch(() => path) }
      })) : []
    const sessionWaitSeconds = this.preferences().sessionWaitSeconds
    const systemPrompt = isApiExecutor(engine) ? apiAgentInstructions(templates['api-agent'], engine.mode !== 'agent') : undefined
    const connect = () => isApiExecutor(engine)
      ? new ModelApiSession(engine, this.store.modelApiKey(engine.id), run.project.directory, hooks,
          (signal, id, readLocal, page) => this.readContext(run.id, run.stageIndex, id, signal, readLocal, page),
          { files: usesProjectFiles(apiRun.project, apiRun), excluded: excludedPaths.flatMap(({ path, actual }) => [path, actual]) }, systemPrompt)
      : new EngineSession(engine, executable!, run.project.directory, this.excludeEnv(run), hooks, sessionWaitSeconds)
    let agent = connect()
    control.agent = agent
    let resumed = Boolean(useResume && source?.attempt.sessionId)
    try {
      if (fork && agent instanceof EngineSession) await agent.start(abort.signal, fork.attempt.sessionId, fork.nativeId)
      else await agent.start(abort.signal, resumed ? source?.attempt.sessionId : undefined)
    }
    catch (error) {
      if (!resumed || run.continuation?.mode !== 'auto' || abort.signal.aborted) throw error
      await agent.close()
      abort.signal.throwIfAborted()
      this.store.append(run, 'system', '原会话无法恢复，已改用交接摘要', { text: errorMessage(error) })
      resumed = false
      agent = connect()
      control.agent = agent
      await agent.start(abort.signal)
    }
    attempt.sessionId = agent.sessionId
    if (agent instanceof ModelApiSession) attempt.apiMetrics = agent.metrics
    attempt.contextStamps = stage.promptOverride ? [] : entries.map(stamp)
    attempt.contextMode = parent ? resumed ? fork ? 'fork' : 'resume' : 'handoff' : undefined
    if (!isApiExecutor(engine)) {
      if (experiences.length) attempt.projectExperiences = experiences
      if (experiences.length || hasLocalExperienceContext(run) || (parent && hasLocalExperienceContext(parent))) attempt.localExperienceContext = true
    }
    const resumeText = !stage.promptOverride && resumed && resumePrompt
    const submitted = resumeText ? { text: resumeText, context: resumeContext } : freshAssembly(parent, shareHandoff)
    const prompt = submitted.text
    const templateId = stage.promptOverride ? undefined : resumeText ? 'task-resume' : testLogs === undefined ? 'task-fresh' : 'task-test'
    const applied = [templateId, templateId === 'task-test' ? 'test-analysis' : undefined, systemPrompt ? 'api-agent' : undefined]
      .filter((id): id is string => !!id)
    if (Object.entries(templates).some(([id, version]) => version?.source === 'trial' && !applied.includes(id))) {
      throw new HttpError(409, '本次尝试的会话或执行器已变化，试用模板无法应用')
    }
    attempt.promptTemplates = Object.fromEntries(applied.map(id => [id, templates[id]]))
    attempt.promptContext = { preview: estimate, submitted: submitted.context }
    attempt.promptTemplateId = templateId
    attempt.systemPrompt = systemPrompt
    attempt.historyChars = (attempt.historyChars ?? 0) + prompt.length + (resumed ? history : 0)
    this.save(run)
    this.store.append(run, 'input', run.goal ? '发送给 Agent 的任务上下文' : '阶段输入', { text: prompt })
    const output = await this.promptTurn(control, attempt, prompt, run.goal || run.title)
    abort.signal.throwIfAborted()
    return this.drainFollowups(control, output)
  }

  private async promptTurn(control: Control, attempt: Attempt, prompt: string, text: string, followup?: number) {
    const { run, agent, abort } = control
    const turn = this.store.append(run, 'turn', 'started', { text, followup }).seq
    control.turn = turn
    try {
      const images = followup === undefined ? run.goalImages?.map(({ id }) => {
        const { mimeType, bytes } = this.store.goalImage(run.id, id)
        return { mimeType, data: bytes.toString('base64') }
      }) : undefined
      const response = await agent!.prompt(prompt, images).finally(() => {
        if (control.steering?.size) return Promise.allSettled(control.steering)
      })
      const output = saveHandoff(attempt, response)
      this.store.append(run, 'turn', 'finished', { turn, text: output, status: 'succeeded',
        nativeId: agent instanceof EngineSession ? agent.lastNativeTurnId : undefined })
      return output
    } catch (error) {
      this.store.append(run, 'turn', 'finished', { turn, status: abort.signal.aborted ? 'stopped' : 'failed' })
      throw error
    } finally {
      control.turn = undefined
    }
  }

  private saveFollowups(control: Control, followups: Followup[], sending = control.run.sendingFollowup) {
    const previous = control.run.queuedFollowups
    const previousSending = control.run.sendingFollowup
    const queued = followups.filter((item): item is QueuedRunFollowup => 'id' in item)
    control.run.queuedFollowups = queued.length ? queued : undefined
    control.run.sendingFollowup = sending
    try { this.save(control.run) }
    catch (error) { control.run.queuedFollowups = previous; control.run.sendingFollowup = previousSending; throw error }
    control.followups = followups
  }

  private recordFollowupInput(run: Run, attempt: Attempt, text: string) {
    const seq = this.store.append(run, 'input', '补充消息', { text }).seq
    attempt.historyChars = (attempt.historyChars ?? 0) + text.length
    return seq
  }

  private async drainFollowups(control: Control, output: string) {
    while (control.followups.length) {
      control.abort.signal.throwIfAborted()
      const [followup] = control.followups
      const { run } = control
      const attempt = run.attempts[run.stageIndex].at(-1)!
      let seq: number
      if ('id' in followup) {
        // The queued entry is claimed and sent without yielding to a revoke request.
        this.saveFollowups(control, control.followups.slice(1), followup)
        seq = this.recordFollowupInput(run, attempt, followup.text)
      } else {
        control.followups.shift()
        if (await followup.delivered) continue
        control.abort.signal.throwIfAborted()
        seq = followup.seq
      }
      this.store.append(run, 'system', '已发送补充消息', { text: '同一会话的新轮次' })
      const result = await this.promptTurn(control, attempt, followup.text, followup.text, seq)
      if ('id' in followup) {
        run.sendingFollowup = undefined
        this.save(run)
      }
      if (result) output = result
    }
    return output
  }

  private syncWaiting(run: Run) {
    if (!runningStatuses.has(run.status) || run.status === 'waiting_stage') return this.save(run)
    this.save(run, run.pending.some(request => request.type === 'approval') ? 'waiting_approval' : run.pending.length ? 'waiting_input' : 'running')
  }

  private async waitForGate(control: Control, attempt: Attempt) {
    let followedUp = false
    for (;;) {
      control.abort.signal.throwIfAborted()
      const gate = Promise.withResolvers<'next' | 'followup'>()
      control.gate = gate
      this.save(control.run, 'waiting_stage')
      if (await gate.promise === 'next') return followedUp
      this.save(control.run, 'running')
      attempt.output = await this.drainFollowups(control, attempt.output ?? '')
      followedUp = true
    }
  }

  advance(id: string) {
    const control = this.active.get(id)
    if (!control?.gate || control.run.status !== 'waiting_stage') throw new HttpError(409, '当前阶段不在等待放行')
    this.store.append(control.run, 'system', '阶段已放行', { text: '继续执行下一阶段' })
    this.releaseGate(control, 'next')
  }

  private releaseGate(control: Control, action: 'next' | 'followup') {
    const gate = control.gate
    control.gate = undefined
    gate?.resolve(action)
  }

  async followup(id: string, text: string, target?: { stageIndex: number; attempt: number; turn?: number }, delivery?: RunFollowupDelivery) {
    const control = this.active.get(id)
    if (!control?.agent?.sessionId || !runningStatuses.has(control.run.status) || (!control.turn && !control.gate)) {
      throw new HttpError(409, delivery === 'current' ? '当前轮已结束，无法追加' : '当前没有可继续的 Agent 会话')
    }
    const agent = control.agent
    const attempt = control.run.attempts[control.run.stageIndex].at(-1)!
    if (target && (target.stageIndex !== control.run.stageIndex || target.attempt !== attempt.number)) {
      throw new HttpError(409, '执行阶段或尝试已切换，请核对后重新发送')
    }
    if (delivery === 'next' && !control.gate) {
      this.saveFollowups(control, [...control.followups, { id: randomUUID(), text }])
      return
    }
    const turn = control.turn
    const recordSteer = (seq: number) => {
      this.store.append(control.run, 'system', '已发送补充消息', { text: '追加到当前轮次' })
      this.store.append(control.run, 'turn', 'supplement', { turn, followup: seq, text })
    }
    if (delivery === 'current') {
      if (!turn || (target?.turn !== undefined && target.turn !== turn)) throw new HttpError(409, '当前轮已结束或已切换，无法追加')
      if (!agent.canSteer) throw new HttpError(409, '当前执行器或轮次暂不支持追加')
      const steering = control.steering ??= new Set()
      const pending = agent.steer(text).catch(error => {
        throw new HttpError(409, `未能确认当前轮已收到指令 · ${errorMessage(error)}`)
      }).then(sent => {
        if (!sent) throw new HttpError(409, '当前轮已结束或无法接收追加指令')
        recordSteer(this.recordFollowupInput(control.run, attempt, text))
      })
      steering.add(pending)
      try { await pending } finally { steering.delete(pending) }
      return
    }
    const seq = this.recordFollowupInput(control.run, attempt, text)
    const delivered = delivery === undefined && agent.canSteer ? agent.steer(text).then(sent => {
      if (sent) recordSteer(seq)
      return sent
    }).catch(() => false) : Promise.resolve(false)
    control.followups.push({ text, seq, delivered })
    if (control.gate) this.releaseGate(control, 'followup')
  }

  revokeFollowup(id: string, followupId: string) {
    const control = this.active.get(id)
    if (!control || control.abort.signal.aborted || !runningStatuses.has(control.run.status)) {
      throw new HttpError(409, '这条消息已不在等待队列中')
    }
    const followups = control.followups.filter(item => !('id' in item && item.id === followupId))
    if (followups.length === control.followups.length) throw new HttpError(409, '这条消息已开始执行，或已从队列移除')
    this.saveFollowups(control, followups)
  }

  answer(id: string, requestId: string, response: JsonObject) {
    const control = this.active.get(id)
    if (!control?.agent || !runningStatuses.has(control.run.status)) throw new HttpError(409, 'Agent 已停止或请求已过期')
    const interaction = control.run.pending.find(item => item.id === requestId && item.type === 'approval')
    const denied = interaction?.choices?.find(choice => choice.id === response.choice)?.label.includes('拒绝')
    control.agent.answer(requestId, response)
    if (denied) {
      const attempt = control.run.attempts[control.run.stageIndex].at(-1)
      if (attempt) {
        attempt.acceptance = { status: 'blocked', message: '执行中有授权请求被拒绝，请核对目标完成情况' }
        this.save(control.run)
      }
    }
    this.store.append(control.run, 'system', '已回复 Agent', { text: '回复已提交给原会话' })
  }

  resetSessionWait(id: string, requestId: string) {
    const control = this.active.get(id)
    if (!(control?.agent instanceof EngineSession) || control.abort.signal.aborted || !control.agent.resetSessionWait(requestId)) {
      throw new HttpError(409, '会话请求已结束或等待已过期')
    }
  }

  stop(id: string) {
    const run = this.requireRun(id)
    const control = this.active.get(id)
    if (terminalStatuses.has(run.status) || run.status === 'stopping') return
    if (!control) return this.endRun(run, 'stopped')
    this.stopControl(control)
  }

  stopWaiting(id: string, revision: number) {
    const run = this.requireUnarchivedRun(id)
    if ((run.revision ?? 0) !== revision || !['waiting_approval', 'waiting_input', 'waiting_stage'].includes(run.status)) {
      throw new HttpError(409, '任务的等待状态已变化，请刷新后再操作')
    }
    this.stop(id)
  }

  private stopControl(control: Control) {
    if (control.abort.signal.aborted || terminalStatuses.has(control.run.status)) return
    if (control.run.sessionWait) control.run.sessionWait = null
    if (this.closing) {
      control.run.recovery = { status: control.run.status, followups: control.run.recovery?.followups ?? [],
        unconfirmed: control.run.recovery?.unconfirmed ?? [] }
    } else control.run.queuedFollowups = undefined
    this.save(control.run, 'stopping')
    control.abort.abort()
    control.command?.stop()
    this.releaseGate(control, 'next')
    if (control.agent) {
      void control.agent.interrupt().catch(() => {})
      control.stopTimer = setTimeout(() => { void control.agent?.close() }, 2500)
    }
  }

  async retry(id: string, refreshContext = true, mode?: 'handoff', refreshTemplates = false, trial?: PromptTemplateTrial) {
    const run = this.requireUnarchivedRun(id)
    const acceptance = run.attempts[run.stageIndex]?.at(-1)?.acceptance
    const verificationFailed = run.status === 'succeeded' && (acceptance?.status === 'failed' || acceptance?.status === 'blocked')
    if (this.closing || (!verificationFailed && !['failed', 'stopped', 'interrupted'].includes(run.status))) {
      throw new HttpError(409, '当前运行无法重试')
    }
    const source = mode === 'handoff' ? handoffRetrySource(run) : undefined
    if (mode === 'handoff' && !source) throw new HttpError(409, '当前任务无法用交接摘要重试')
    // A terminal status can arrive while the previous Agent subprocess is still closing.
    await this.active.get(id)?.done
    if (refreshContext) {
      const latest = latestContext(this.store, run)
      const directory = run.workspaceDirectory ? await resolveWorkspace(this.store.getConfig('projects', run.project.id)!, run.workspaceDirectory)
        : await projectDirectory(latest.project.directory)
      if (JSON.stringify(latest) !== JSON.stringify(latestContext(this.store, run))) throw new HttpError(409, '项目资料已变更，请重试')
      if (latest.stages.slice(run.stageIndex).some(stage => (stage.acceptance === 'test' || stage.kind === 'test') && !stage.testCommand)) {
        throw new HttpError(409, '最新项目配置缺少测试命令，请补充后重试')
      }
      Object.assign(run, latest, { project: { ...latest.project, directory } })
    }
    if (this.closing || this.active.has(id) || this.requireRun(id).revision !== run.revision) throw new HttpError(409, '任务状态已变更')
    if (this.store.getConfig('projects', run.project.id)?.archivedAt) throw new HttpError(409, '请先恢复归档项目')
    if (run.iteration && this.store.getConfig('iterations', run.iteration.id)?.archivedAt) throw new HttpError(409, '请先恢复归档迭代')
    run.nextPromptTrial = undefined
    if (trial) {
      const stage = run.stages[run.stageIndex]
      const latestAttempt = run.attempts[run.stageIndex]?.at(-1)
      if (!stage?.engine || trial.revision !== (run.revision ?? 0) || trial.attempt !== latestAttempt?.number
        || !latestAttempt.promptTemplates?.[trial.id] || (stage.promptOverride && trial.id !== 'api-agent')
        || (trial.id === 'api-agent' && !isApiExecutor(stage.engine))) throw new HttpError(409, '任务或提示词已变更，请重新选择')
      const error = promptTemplateError(requirePromptTemplate(trial.id), trial.body)
      if (error) throw new HttpError(400, error)
      run.nextPromptTrial = { [trial.id]: { id: randomUUID(), body: trial.body.trim(), source: 'trial' } }
    }
    if (refreshTemplates || !run.promptTemplates) run.promptTemplates = runPromptTemplates(this.store, run.project.id, run.taskType)
    if (source) run.continuation = { ...source, mode: 'handoff' }
    run.error = undefined
    run.pending = []
    run.started = true
    run.status = 'queued'
    run.durationMs = undefined
    if (run.reviewItems) run.reviewItems = run.reviewItems.map(({ id, text }) => ({ id, text }))
    this.store.saveRun(run, refreshContext)
    this.pump()
  }

  updateApproval(id: string, mode: ApprovalMode | undefined) {
    const control = this.active.get(id)
    const run = control?.run ?? this.requireRun(id)
    if (run.firstReadOnly) throw new HttpError(409, '首个只读任务禁止提升权限')
    if (this.closing || terminalStatuses.has(run.status) || run.status === 'stopping') throw new HttpError(409, '当前任务无法更新授权模式')
    run.approvalMode = mode
    const applied = mode ?? run.stages[run.stageIndex]?.engine?.approvalMode ?? 'manual'
    this.save(run)
    this.store.append(run, 'system', '授权模式已更新', { text: approvalLabels[applied] })
    control?.agent?.setApprovalMode(applied)
  }

  setArchived(id: string, archived: boolean) {
    const run = this.requireRun(id)
    if (run.continuation) throw new HttpError(409, '请在任务记录中归档或恢复整个会话')
    if (!run.archivedAt) this.requireActiveRun(id)
    const targets = this.store.conversationRuns(id)
    if (archived) {
      const blocked = targets.find(candidate => !canArchiveTask(candidate))
      if (blocked) throw new HttpError(409, blocked.id === id ? '任务开始且进入非活动状态后方可归档' : '关联的续改任务尚未结束，暂不能归档')
    }
    this.store.saveConversationArchive(targets.filter(target => archived !== !!target.archivedAt), archived ? time() : undefined)
  }

  deleteArchivedConversations(selection: Pick<ArchivedRun, 'id' | 'archivedAt'>[]) {
    const roots = new Set(selection.map(({ id }) => id))
    if ([...this.active.keys()].some(runId => roots.has(this.store.runRootId(runId) ?? runId))) {
      throw new HttpError(409, '会话还有执行在收尾，请稍后再删除')
    }
    this.store.deleteArchivedConversations(selection)
  }

  async close() {
    this.closing = true
    const controls = [...this.active.values()]
    for (const control of controls) this.stopControl(control)
    await Promise.allSettled(controls.map(control => control.done))
  }
}
