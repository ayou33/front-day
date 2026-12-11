import type { PromptTemplateSnapshot } from './prompt-templates.ts'
import type { z } from 'zod'
import type { configSchemas, dispatchSchema, iterationActionSchema, projectActionSchema } from './schemas.ts'
import type { ApprovalMode } from './engines.ts'
import type { InlineImage } from './goal-images.ts'
import type { ReviewItem } from './task-review.ts'
import type { ContextStamp, Handoff } from './continuations.ts'
import type { ModelApiExecutionLimits, ModelApiProfile, PromptOptimizerSettings } from './prompt-optimizer.ts'

export type ConfigKind = keyof typeof configSchemas
export type Config<K extends ConfigKind> = z.infer<(typeof configSchemas)[K]>
export type Entity<K extends ConfigKind> = Config<K> & { id: string }
export type Catalog = { [K in Exclude<ConfigKind, 'plan-items' | 'plan-day-marks'>]: Entity<K>[] } & {
  engineAvailability?: EngineAvailability[]; modelApis?: ModelApiProfile[]; promptOptimizer?: PromptOptimizerSettings
}
export type Project = Entity<'projects'>
export type ProjectAction = z.infer<typeof projectActionSchema>
export type PlanItem = Entity<'plan-items'>
export type PlanDayMarks = Entity<'plan-day-marks'>
export type PlanDayMark = PlanDayMarks['marks'][number]
export type Iteration = Entity<'iterations'>
export type IterationAction = z.infer<typeof iterationActionSchema>
export type IterationSnapshot = Iteration & {
  scope?: string
  context?: Partial<Record<'requirements' | 'constraints' | 'validation', string>>
}
export type Resource = Entity<'resources'>
export type Account = Entity<'accounts'>
export type Engine = Entity<'engines'>
export function usesCloudInference(engine?: Pick<Engine, 'inferenceLocation'>) {
  return engine?.inferenceLocation !== 'local'
}
export type ApiExecutor = Omit<ModelApiProfile, 'hasApiKey'> & { kind: 'api'; mode: Engine['mode']; approvalMode?: ApprovalMode }
export type Executor = Engine | ApiExecutor
export function isApiExecutor(executor: Executor): executor is ApiExecutor {
  return 'kind' in executor && executor.kind === 'api'
}
export type Template = Entity<'templates'>
export type Stage = Template['stages'][number]
export type TestCommand = NonNullable<Project['testCommand']>
export type Provider = Engine['provider']

export type DirectoryEntry = { name: string; path: string; kind: 'directory' | 'file' }
export type DirectoryShortcuts = Partial<Record<'downloads' | 'desktop', string>>
export type DirectoryBrowser = { entries: DirectoryEntry[]; shortcuts?: DirectoryShortcuts } &
  ({ kind: 'locations' } | { kind: 'directory'; path: string; parent: string | null; selectedFile?: string })

export type Dispatch = z.infer<typeof dispatchSchema>

type WorkspaceStatusResult<T> = { data: T; error?: never } | { data?: never; error: string }
type ScheduleBrief = Pick<import('./plans.ts').PlanSchedule, 'endDate' | 'status'>
export type WorkspaceStatus = {
  dataDirectory: string
  activity: WorkspaceStatusResult<boolean>
  experiences: WorkspaceStatusResult<number>
  plans: WorkspaceStatusResult<{ items: ScheduleBrief[]; tasks: import('./plans.ts').ScheduledTaskBrief[] }>
}

export const runFollowupMaxLength = 100_000
export type RunFollowupDelivery = 'current' | 'next'
export type QueuedRunFollowup = { id: string; text: string }

export type RunStatus = 'saved' | 'queued' | 'running' | 'waiting_input' | 'waiting_approval' | 'waiting_stage'
  | 'stopping' | 'succeeded' | 'failed' | 'stopped' | 'interrupted'
export type AttemptStatus = 'running' | 'succeeded' | 'failed' | 'stopped' | 'interrupted'
export type Acceptance = { status: 'passed' | 'failed' | 'blocked' | 'unchecked'; message: string; files?: string[] }
export type FileChange = { path: string; kind: 'added' | 'modified' | 'deleted' }
export type FileChangePreview = {
  lines: { kind: 'context' | 'added' | 'deleted' | 'gap'; text: string; before?: number; after?: number }[]
  truncated: boolean
  comparisonLimited?: boolean
}
export type FileCheckReason = 'file-limit' | 'size-limit' | 'depth-limit' | 'timeout' | 'read-failed'
export type AttemptFileChanges = {
  files: FileChange[]; total: number; coverage: 'workspace' | 'api' | 'unavailable'
  issue?: { phase: 'before' | 'after'; reason: FileCheckReason }
}
export type ApiMetrics = { rounds: number; elapsedMs: number; inputTokens?: number; outputTokens?: number; totalTokens?: number; measuredRounds: number
  executionLimits?: ModelApiExecutionLimits }
export type TestResult = { code: number | null; signal: string | null; ms: number; error?: string }
export type Attempt = {
  promptContext?: import('./prompt-context.ts').PromptContextComparison
  promptTemplates?: PromptTemplateSnapshot; promptTemplateId?: string; systemPrompt?: string
  number: number; status: AttemptStatus; startedAt: string; endedAt?: string; output?: string
  sessionId?: string; error?: string; test?: TestResult; analysisError?: string
  handoff?: Handoff; contextStamps?: ContextStamp[]; historyChars?: number; contextMode?: 'resume' | 'handoff' | 'fork'
  acceptance?: Acceptance; apiMetrics?: ApiMetrics; fileChanges?: AttemptFileChanges
  projectExperiences?: import('./project-experiences.ts').AppliedExperience[]
  localExperienceContext?: true
}
export type Interaction = {
  id: string; type: 'approval' | 'question' | 'form'; title: string; detail: string
  fields?: { label: string; value: string; code?: boolean }[]; raw?: string
  choices?: { id: string; label: string; reason?: string }[]
  questions?: { id: string; label: string; multiple?: boolean; freeText?: boolean; secret?: boolean; choices: { id: string; label: string }[] }[]
  defaultValue?: string
  change?: { beforeBytes: number; afterBytes: number; preview: string }
}
export type StageSnapshot = Stage & { engine: Executor | null; resourceIds: string[]; promptOverride?: string; projectTest?: boolean }
export type AgentPromptPreview = { text: string; edited: boolean; context?: import('./prompt-context.ts').PromptContextManifest }
export type HandoffExport = { heading: string; body: string; filename: string; elementCount: number; sensitiveCount: number; privateExecution?: boolean }
export type ContextSnapshot = Pick<Run, 'project' | 'iteration' | 'resources' | 'accounts' | 'stages'>
export type ContextDifference = {
  changes: { label: string; kind: 'added' | 'removed' | 'updated'; before?: string; after?: string }[]
  version?: string
  unavailable?: string
}
export type SessionWait = { requestId: string; deadlineAt: number }
export type RunRecovery = {
  status: RunStatus
  followups: QueuedRunFollowup[]
  unconfirmed: QueuedRunFollowup[]
}
export type LaunchCheckResult = {
  directory: string
  firstReadOnlyHealth?: EngineHealth
  stages: {
    name: string; executor?: string; mode?: Executor['mode']; approval?: ApprovalMode; acceptance: string; test?: string
    apiScope?: { automatic: number; onDemand: number; excluded: number }
  }[]
  checked: string[]
  skipped: number
  warnings: string[]
  blockers?: string[]
}
export type Run = {
  goalImages?: InlineImage[]
  reviewItems?: ReviewItem[]
  firstReadOnly?: true
  id: string; title: string; brief: string; goal?: string; taskType?: string; details?: Dispatch['details']; project: Project; templateName: string; templateId?: string
  hasCustomTitle?: boolean
  dueDate?: string
  taskPlan?: Partial<Omit<import('./plans.ts').PlanSchedule, 'endDate'>>
  workspaceDirectory?: string
  iteration?: IterationSnapshot
  stages: StageSnapshot[]; resources: Resource[]; accounts: Account[]
  continuation?: NonNullable<Dispatch['continuation']> & { parentTitle: string }
  status: RunStatus; stageIndex: number; attempts: Attempt[][]; pending: Interaction[]
  queuedFollowups?: QueuedRunFollowup[]
  sendingFollowup?: QueuedRunFollowup
  recovery?: RunRecovery
  started?: boolean
  promptTemplates?: PromptTemplateSnapshot
  nextPromptTrial?: PromptTemplateSnapshot
  sessionWait?: SessionWait | null
  apiFiles?: boolean; apiExcluded?: string[]; extraResourceIds?: string[]; savedContext?: ContextSnapshot
  createdAt: string; updatedAt: string; archivedAt?: string; error?: string; revision?: number; approvalMode?: ApprovalMode; durationMs?: number
}
export type ArchivedRun = Pick<Run, 'id' | 'title' | 'status' | 'started' | 'updatedAt' | 'revision'> & {
  archivedAt: string
  project: Pick<Project, 'name'>
  iteration?: Pick<IterationSnapshot, 'name'>
}
export type RunRecord = Run | ArchivedRun

export function archivedRun(run: Run, archivedAt: string): ArchivedRun {
  return {
    id: run.id, title: run.title, status: run.status, started: run.started,
    updatedAt: run.updatedAt, revision: run.revision, archivedAt,
    project: { name: run.project.name },
    iteration: run.iteration && { name: run.iteration.name },
  }
}

export type RunSummary = Pick<Run, 'id' | 'title' | 'taskType' | 'status' | 'stageIndex' | 'started' | 'createdAt' | 'updatedAt' | 'archivedAt' | 'durationMs'> & {
  projectId: string; projectName: string; iterationId?: string; iterationName?: string; templateName: string; stageName: string; stageCount: number
  continuation?: Run['continuation']; contextMode?: Attempt['contextMode']
  openReviewIds?: string[]; stageNeedsReview?: true
}
export type InheritedArchive = { kind: 'project' | 'iteration'; archivedAt: string }
export const inheritedArchiveLabels = { project: '随项目归档', iteration: '随迭代归档' }
export type RunGroup = { source: RunSummary; runs: RunSummary[]; inheritedArchive?: InheritedArchive; forkCount?: number; delivery?: string; planStatus?: import('./plans.ts').PlanStatus }
export type RecentProjectTask = { runId: string; title: string }
export type RecentProjectTasks = Record<string, RecentProjectTask[]>
export type RunPage = { records: RunGroup[]; next?: string; scopeHasRuns: boolean;
  projects: { id: string; name: string }[]; iterations: { id: string; name: string; projectId: string }[] }

export type EventKind = 'state' | 'system' | 'input' | 'turn' | 'agent_text' | 'agent_item' | 'native' | 'test_output' | 'test_result'
export type RunEvent = {
  seq: number; stageIndex: number; attempt: number; at: string; kind: EventKind; name: string; data: unknown
}

export type ConversationTurn = {
  id: string; runId: string; stage: number; stageName?: string; attempt: number; seq?: number; end?: number
  input: string; goalImages?: InlineImage[]; reply?: string; supplements?: string[]; at: string; status: RunStatus
  nativeId?: string; canFork?: boolean; legacy?: boolean; handoff?: Handoff; detailsPending?: boolean
  files?: number; test?: Pick<TestResult, 'code' | 'ms'>
}
export type ConversationBranch = {
  id: string; title: string; latestRunId: string; turns: ConversationTurn[]
  source?: { branchId: string; turnId?: string; kind: 'fork' | 'handoff' | 'unknown' }
}
export type Conversation = {
  id: string; title: string; activeBranchId: string; branches: ConversationBranch[]
  taskSchedule?: import('./plans.ts').TaskPlanSnapshot | null
  reviewFollowups?: Record<string, string>
}

export type EngineHealth = {
  provider: Provider; executable: string | null; version?: string
  installed: boolean; connected: boolean; auth: 'ready' | 'required' | 'unknown'; message?: string; authExecutable?: string; sessionReady?: boolean
  codexHome?: string
  projectId?: string; workingDirectory?: string
}
export type EngineAvailability = { id: string; executable: string | null; health?: EngineHealth; codexHome?: string }

export const terminalStatuses = new Set<RunStatus>(['succeeded', 'failed', 'stopped', 'interrupted'])
export function canArchiveTask(run: Pick<Run, 'status' | 'started'>) {
  return terminalStatuses.has(run.status) && (run.status !== 'stopped' || run.started === true)
}
export function canEditTask(run: Pick<Run, 'status' | 'archivedAt' | 'started'>) {
  return !run.archivedAt && run.status === 'saved' && run.started !== true
}

export const statusLabels: Record<RunStatus, string> = {
  saved: '待开始', queued: '排队中', running: '运行中', waiting_input: '等待回复', waiting_approval: '等待审批',
  waiting_stage: '等待放行', stopping: '正在停止', succeeded: '已完成', failed: '失败',
  stopped: '已停止', interrupted: '已中断',
}

/** Execution wording shared by the task list's 最近执行状态 column and the task detail status. */
export const executionStatusLabels: Record<RunStatus, string> = {
  ...statusLabels, saved: '尚未执行', succeeded: '执行成功', failed: '执行失败',
}

export type RunState = Pick<Run, 'status' | 'stageIndex' | 'attempts' | 'pending' | 'started' | 'updatedAt' | 'revision' | 'approvalMode' | 'durationMs' | 'continuation' | 'sessionWait' | 'queuedFollowups' | 'recovery' | 'reviewItems'> & {
  error?: string | null; archivedAt?: string | null; context?: ContextSnapshot & Pick<Run, 'savedContext'>
  task?: Pick<Run, 'title' | 'hasCustomTitle' | 'goal' | 'goalImages' | 'brief' | 'details' | 'taskType' | 'apiFiles' | 'apiExcluded' | 'extraResourceIds' | 'workspaceDirectory' | 'dueDate' | 'taskPlan'>
}

export type ScheduledTask = { rootId: string; runId: string; title: string; projectId: string; dueDate: string; status: RunStatus; complete: boolean; delivery?: string; plan?: Run['taskPlan'] }
export type PlanCalendarData = {
  items: PlanItem[]
  iterations: Iteration[]
  tasks: ScheduledTask[]
  projects: Record<string, string>
  marks: PlanDayMarks[]
  order: Record<string, string[]>
}
export type PlanTaskCandidatePage = { items: Pick<RunSummary, 'id' | 'title'>[]; next?: string }
