import { useEffect, useMemo, useRef, useState } from 'react'
import { Activity, Archive, ArchiveRestore, ArrowLeft, ArrowRight, CircleCheck, CircleDashed, FlaskConical, Hourglass, MessageSquare, Pencil, Play, Plus, RotateCcw, Square, Terminal } from 'lucide-react'
import { canArchiveTask, canEditTask, executionStatusLabels, inheritedArchiveLabels, isApiExecutor, terminalStatuses } from '../../shared/contracts.ts'
import { taskTypeLabel } from '../../shared/context.ts'
import type { Catalog, ContextDifference, Conversation, Run, RunRecord } from '../../shared/contracts.ts'
import { taskPlanSnapshot } from '../../shared/plans.ts'
import type { PlanDates, TaskPlanSnapshot } from '../../shared/plans.ts'
import type { PromptOptimizerSettings } from '../../shared/prompt-optimizer.ts'
import { createTaskSchedule, read, removeTaskSchedule, request, runAction, updateTaskSchedule } from '../api.ts'
import { pollVisible } from '../poll-visible.ts'
import { pageHash } from '../routes.ts'
import { approvalLabels, engineCapabilities } from '../../shared/engines.ts'
import { ApprovalOptions, Check, dateTime, Dialog, EditForm, Empty, ErrorLine, Field, formatDuration, message, Status } from '../components/ui.tsx'
import { CopyButton } from '../components/CopyButton.tsx'
import { ScheduleDates } from '../components/ScheduleDates.tsx'
import { InteractionCard } from './InteractionCard.tsx'
import { FileChanges } from './FileChanges.tsx'
import { branchPath, ExecutionRecords } from './Conversation.tsx'
import { GuidanceComposer } from './GuidanceComposer.tsx'
import { DesktopHandoff } from './DesktopHandoff.tsx'
import { HandoffExportButton } from './HandoffExport.tsx'
import { OutputReader } from './OutputReader.tsx'
import { RawEvents } from './RawEvents.tsx'
import { RunAlertBanner } from './RunAlert.tsx'
import { RunContext } from './RunContext.tsx'
import type { PromptTemplateTrial } from '../../shared/prompt-templates.ts'
import { ExtractExperience } from './RunExperiences.tsx'
import { RunOverview } from './RunOverview.tsx'
import { DeliverySummary, RunReview } from './RunReview.tsx'
import type { ReviewEvidence, ReviewItem, TaskDelivery } from '../../shared/task-review.ts'
import { RunRecovery } from './RunRecovery.tsx'
import { RunMoreActions } from './RunMoreActions.tsx'
import { TaskScheduleDialog } from './TaskScheduleDialog.tsx'
import { LaunchCheck, LaunchSettingsLinks } from '../tasks/LaunchCheck.tsx'
import { ToolLogs } from './ToolLogs.tsx'
import { Transcript } from './Transcript.tsx'
import { continuationLabels, handoffRetrySource, splitHandoff } from '../../shared/continuations.ts'
import { useElapsed } from './useElapsed.ts'
import { runAlert } from './run-alert.ts'
import { details, textOf, transcriptMessages } from './run-text.ts'
import type { Frame, RecordData } from './run-text.ts'
import { useExecutionLog, useRun } from './useRun.ts'
import { rawLogEvents, stageLogKey, turnLogKey } from './run-log.ts'

const emptyFrames: Frame[] = []

function RawLog({ chunk }: { chunk: Parameters<typeof rawLogEvents>[0] }) {
  return <RawEvents events={useMemo(() => rawLogEvents(chunk), [chunk])} />
}

function SessionIdCopy({ id, api }: { id: string; api: boolean }) {
  const [manualCopy, setManualCopy] = useState(false)
  const label = api ? '运行会话 ID' : 'Agent 会话 ID'
  const shortId = `#${id.slice(-8)}`

  return <>
    <CopyButton className="run-session-id" text={id} title={id} label={`复制${label} ${shortId}`} iconSize={12} iconAfter
      onError={() => setManualCopy(true)}><span className="mono">{shortId}</span></CopyButton>
    {manualCopy && <Dialog title={label} note="选择完整 ID 后复制。" onClose={() => setManualCopy(false)}>
      <div className="dialog-body"><Field label={label}>
        <input autoFocus className="mono" readOnly value={id} onFocus={event => event.currentTarget.select()} />
      </Field></div>
    </Dialog>}
  </>
}

function SessionWaitControl({ deadlineAt, disabled, reset }: { deadlineAt: number; disabled: boolean; reset: () => void }) {
  const [, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 250)
    return () => window.clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.ceil((deadlineAt - Date.now()) / 1000))
  const countdown = `${String(seconds).padStart(2, '0')}s后超时`
  return <button className="button run-session-wait" type="button" disabled={disabled || seconds === 0} onClick={reset}
    aria-label={`${countdown}，重置等待`} title="重置等待">
    {countdown}<RotateCcw size={12} aria-hidden="true" />
  </button>
}

export function RunView({ id, back, followOutput, setArchived, onContinue, onEdit, onScheduleSaved, optimizer, catalog, focusTurn, executionFocus, focusOverview, focusInteraction, focusReview, reviewItemId, evidence, focusRecovery }: {
  id: string; back: (projectId?: string, iterationId?: string) => void; followOutput: boolean
  setArchived: (id: string, archived: boolean) => Promise<RunRecord>
  onContinue: (run: Run, reviewItem?: ReviewItem, handoffOnly?: boolean) => void
  onEdit: (run: Run) => void
  onScheduleSaved: () => void
  optimizer?: PromptOptimizerSettings
  catalog: Catalog
  focusTurn?: string; executionFocus?: string; focusOverview?: boolean; focusInteraction?: string; focusReview?: boolean; focusRecovery?: boolean
  reviewItemId?: string; evidence?: { stage: number; attempt: number; path?: string }
}) {
  const { run, archived, turnRevision, connected, error: loadError, accept } = useRun(id)
  const [stageOverride, setStageOverride] = useState<number | null>(null)
  const [attemptOverride, setAttemptOverride] = useState<number | null>(null)
  const [evidencePath, setEvidencePath] = useState<string>()
  const [tab, setTab] = useState<'overview' | 'timeline' | 'context' | 'files' | 'tools' | 'test' | 'native' | null>(null)
  const [defaultTab, setDefaultTab] = useState<'overview' | 'timeline' | 'context'>()
  const [actionError, setActionError] = useState('')
  const [startError, setStartError] = useState('')
  const [busyAction, setBusyAction] = useState('')
  const [titleDraft, setTitleDraft] = useState<string | null>(null)
  const [titleError, setTitleError] = useState('')
  const actionInFlight = useRef(false)
  const busy = !!busyAction
  const renaming = busyAction === 'rename'
  const [refreshResources, setRefreshResources] = useState(true)
  const [refreshPromptTemplates, setRefreshPromptTemplates] = useState(false)
  const [retryOpen, setRetryOpen] = useState(false)
  const [pendingId, setPendingId] = useState('')
  const pendingCard = useRef<HTMLDivElement>(null)
  const stageGate = useRef<HTMLElement>(null)
  const [difference, setDifference] = useState<ContextDifference>()
  const [conversation, setConversation] = useState<Conversation>()
  const [scheduleEditor, setScheduleEditor] = useState<{ id: string; schedule: TaskPlanSnapshot | null }>()
  const [scheduleVersion, setScheduleVersion] = useState(0)
  const [delivery, setDelivery] = useState<TaskDelivery | null>()
  const [conversationLoaded, setConversationLoaded] = useState(false)
  const [wholeAttempt, setWholeAttempt] = useState('')
  const unarchived = !!run
  const savedRevision = run?.status === 'saved' ? run.revision : undefined
  useEffect(() => {
    if (!unarchived || renaming) return
    let active = true
    void request<Conversation>(`/runs/${id}/conversation?compact=1`)
      .then(result => { if (active) setConversation(result) }).catch(() => {})
      .finally(() => { if (active) setConversationLoaded(true) })
    return () => { active = false }
  }, [id, unarchived, run?.status, run?.title, savedRevision, turnRevision, renaming, scheduleVersion])
  const deliveryRevision = run?.reviewItems?.length ? run.revision : undefined
  const showDelivery = !!run && (tab === 'overview' || !tab && terminalStatuses.has(run.status))
  useEffect(() => {
    if (!showDelivery) return
    return pollVisible(async signal => {
      try {
        const result = await request<TaskDelivery | null>(`/runs/${encodeURIComponent(id)}/delivery`, 'GET', undefined, signal)
        if (!signal.aborted) setDelivery(result)
      } catch { /* A later refresh can recover the summary. */ }
    })
  }, [id, showDelivery, deliveryRevision])
  const branch = conversation?.branches.find(item => item.id === conversation.activeBranchId)
  const turns = conversation && branch ? branchPath(conversation, branch) : undefined
  const selectedTurn = branch?.turns.find(turn => turn.runId === id && turn.id === focusTurn)
  const latestRunTurn = branch?.turns.findLast(turn => turn.runId === id)
  const overviewTurn = selectedTurn ?? latestRunTurn
  const focusStage = selectedTurn?.stage
  const focusAttempt = selectedTurn?.attempt
  const evidenceAttempt = evidence && run?.attempts[evidence.stage]?.some(item => item.number === evidence.attempt) ? evidence.attempt : undefined
  const evidenceStage = evidenceAttempt ? evidence?.stage : undefined
  useEffect(() => {
    setStageOverride(evidenceStage ?? focusStage ?? null)
    setAttemptOverride(evidenceAttempt ?? (focusAttempt || null))
    setEvidencePath(evidence?.path)
  }, [focusStage, focusAttempt, focusTurn, evidenceStage, evidenceAttempt, evidence?.path])
  useEffect(() => {
    if (executionFocus) {
      setTab(executionFocus === 'files' || executionFocus === 'test' || executionFocus === 'tools' || executionFocus === 'native' ? executionFocus : 'timeline')
    } else {
      setTab(focusTurn || focusOverview ? 'overview' : null)
    }
  }, [focusTurn, executionFocus, focusOverview])
  const liveStatus = run?.status
  const statusTab = liveStatus === 'saved' ? 'context' : liveStatus && terminalStatuses.has(liveStatus) ? 'overview' : 'timeline'
  const targetInteraction = run?.pending.find(item => item.id === focusInteraction)?.id
  useEffect(() => {
    const atGate = focusInteraction === '' && liveStatus === 'waiting_stage'
    if (!atGate && !targetInteraction) return
    if (targetInteraction) setPendingId(targetInteraction)
    const frame = requestAnimationFrame(() => {
      const target = atGate ? stageGate.current : pendingCard.current
      target?.scrollIntoView({ block: 'nearest' })
      target?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [focusInteraction, targetInteraction, liveStatus])
  const previousStatus = useRef<Run['status'] | undefined>(undefined)
  useEffect(() => {
    if (!liveStatus) return
    const previous = previousStatus.current
    previousStatus.current = liveStatus
    if (!previous) {
      setDefaultTab(statusTab)
      return
    }
    if (previous === liveStatus || terminalStatuses.has(liveStatus) || focusTurn || executionFocus || focusOverview) return
    if (previous === 'saved' || terminalStatuses.has(previous)) {
      setStageOverride(null)
      setAttemptOverride(null)
      setDefaultTab('timeline')
      setTab('timeline')
    }
  }, [liveStatus, statusTab, focusTurn, executionFocus, focusOverview])
  const iterationArchived = !!run?.iteration && catalog.iterations.some(item => item.id === run.iteration?.id && item.archivedAt)
  const projectArchived = !!run && catalog.projects.some(item => item.id === run.project.id && item.archivedAt)
  const editable = !!run && !iterationArchived && !projectArchived && canEditTask(run)
  const revision = run?.revision
  useEffect(() => {
    if (!editable) { setDifference(undefined); return }
    return pollVisible(async signal => {
      try {
        const value = await read<ContextDifference>(`/runs/${id}/context-difference`, signal)
        if (!signal.aborted) setDifference(value)
      } catch (error) {
        if (!signal.aborted) setDifference({ changes: [], unavailable: message(error) })
      }
    })
  }, [editable, id, revision])
  const stageIndex = stageOverride ?? run?.stageIndex ?? 0
  const attempt = attemptOverride ?? (run?.status === 'queued' && stageIndex === run.stageIndex ? 0 : run?.attempts[stageIndex]?.length ?? 0)
  const currentTurns = branch?.turns.filter(turn => turn.runId === id && turn.stage === stageIndex && turn.attempt === attempt && !turn.legacy) ?? []
  const latestTurn = currentTurns.at(-1)
  const scopedTurn = selectedTurn && currentTurns.includes(selectedTurn) ? selectedTurn : undefined
  const preferredTab = tab ?? defaultTab ?? statusTab
  const preferredScope = preferredTab === 'timeline' || preferredTab === 'context' || preferredTab === 'tools'
    || preferredTab === 'test' || preferredTab === 'native' ? preferredTab : undefined
  const attemptKey = `${stageIndex}:${attempt}`
  const narrowedTurn = scopedTurn?.seq ?? (currentTurns.length > 1 && !executionFocus ? latestTurn?.seq : undefined)
  const selectedTurnSeq = wholeAttempt === attemptKey || preferredScope === 'context' || preferredScope === 'test' ? undefined : narrowedTurn
  const history = useExecutionLog(id, run && conversationLoaded ? preferredScope : undefined, stageIndex, attempt, selectedTurnSeq,
    !!liveStatus && terminalStatuses.has(liveStatus))
  const stageLog = history?.log?.logs.get(stageLogKey(stageIndex, attempt))
  const selectedLog = selectedTurnSeq === undefined ? stageLog : history?.log?.logs.get(turnLogKey(selectedTurnSeq))
  const frames = selectedLog?.frames ?? emptyFrames
  const toolFrames = useMemo(() => frames.filter(frame => frame.kind === 'agent_item' || frame.kind === 'test_output'), [frames])
  const messageFrames = useMemo(() => transcriptMessages(frames), [frames])
  const elapsed = useElapsed(run)

  async function action(action: string, body: RecordData = {}, onError: (error: string) => void = setActionError, targetId = id) {
    if (actionInFlight.current) return
    actionInFlight.current = true
    setBusyAction(action)
    setActionError('')
    try {
      const updated = action === 'unarchive' ? await setArchived(id, false) : await runAction(targetId, action, body)
      if (updated.id === id) accept(updated)
      return updated
    }
    catch (error) { onError(message(error)) }
    finally { actionInFlight.current = false; setBusyAction('') }
  }

  if (archived) return <div className="run-detail">
    <div className="run-heading"><div className="run-title-row"><h1>{archived.title}</h1>
      <span className="run-scope"><span>{archived.project.name}</span>{archived.iteration && <><span className="run-scope-sep">/</span><span>{archived.iteration.name}</span></>}</span>
      <span className="chip"><Archive size={13} />单独归档</span></div>
      <button className="button compact primary" disabled={busy} onClick={() => void action('unarchive')}><ArchiveRestore size={15} />恢复任务</button>
    </div>
    <p className="caption">恢复任务后可以查看详情或继续操作。</p>
    <ErrorLine text={actionError} />
  </div>
  if (!run) return <><button className="back-button" onClick={() => back()}><ArrowLeft size={16} />项目</button>{loadError ? <ErrorLine text={loadError} /> : <div className="loading">正在读取任务…</div>}</>
  const status = run.status
  const inheritedArchive = projectArchived ? 'project' : iterationArchived ? 'iteration' : undefined
  const stage = run.stages[stageIndex]
  const current = run.attempts[stageIndex]?.[attempt - 1]
  const apiLimits = current?.apiMetrics?.executionLimits
  const saved = status === 'saved'
  const actionable = !terminalStatuses.has(status) && status !== 'stopping' && !saved
  const sessionWait = actionable ? run.sessionWait : null
  const lastAcceptance = run.attempts[run.stageIndex]?.at(-1)?.acceptance
  const acceptanceFailed = status === 'succeeded' && (lastAcceptance?.status === 'failed' || lastAcceptance?.status === 'blocked')
  const retry = !iterationArchived && !projectArchived && (['failed', 'stopped', 'interrupted'].includes(status)
    || acceptanceFailed)
  const retryWithHandoff = retry && !!handoffRetrySource(run)
  const retryLabel = run.templateName ? '重试当前阶段' : '重试任务'
  const atBranchTip = !branch || branch.latestRunId === id
  const canContinue = !iterationArchived && !projectArchived && atBranchTip && (status === 'succeeded' || status === 'interrupted')
  const savedOutput = current?.output?.trim()
  function inspect(index: number, selected: 'files' | 'test' | 'timeline', attemptNumber: number | null = null, path?: string) {
    setStageOverride(index)
    setAttemptOverride(attemptNumber)
    setEvidencePath(path)
    setTab(selected)
  }
  function inspectReview(evidence: ReviewEvidence) {
    inspect(evidence.stage, evidence.kind, evidence.attempt, evidence.kind === 'files' ? evidence.path : undefined)
  }
  const visibleTabs = ([['overview', '任务概览'], ['timeline', '执行过程'], ['context', '任务上下文'], ['files', '文件变更'], ['test', '测试结果'], ['tools', '工具与日志']] as const)
    .filter(([key]) => (key !== 'test' || current?.test || stage.kind === 'test' || stage.acceptance === 'test') && (key !== 'files' || current))
  const activeTab = preferredTab === 'native' || visibleTabs.some(([key]) => key === preferredTab) ? preferredTab : 'timeline'
  const diagnostics = activeTab === 'tools' || activeTab === 'native'
  const liveStage = run.stages[run.stageIndex]
  const liveAttempt = status === 'queued' ? undefined : run.attempts[run.stageIndex]?.at(-1)
  const activity = status === 'running' && liveAttempt?.status === 'running' && stageIndex === run.stageIndex
    && attempt === liveAttempt.number && (!focusTurn || (latestTurn && !latestTurn.end && selectedTurnSeq === latestTurn.seq))
    ? (connected && stageLog?.activity) || 'executing' : undefined
  const guidanceTarget = liveAttempt?.sessionId && (!focusTurn || scopedTurn?.seq === latestTurn?.seq)
    && stageIndex === run.stageIndex && attempt === liveAttempt.number
    ? { stageIndex, attempt } : undefined
  const activeTurn = guidanceTarget && actionable && latestTurn && !latestTurn.end ? latestTurn.seq : undefined
  const nextGuidanceAvailable = actionable && (status === 'waiting_stage' || activeTurn !== undefined)
  const currentGuidanceUnavailable = !activeTurn ? '当前没有执行中的轮次。'
    : !liveStage.engine || isApiExecutor(liveStage.engine) || !engineCapabilities(liveStage.engine.provider).steer ? '当前执行器不支持追加到本轮，可使用「下一轮处理」。' : undefined
  const executionState = acceptanceFailed ? 'failed' : status
  const pending = run.pending.find(item => item.id === pendingId) ?? run.pending[0]
  const hasInteractions = status === 'waiting_stage' || !!pending
  const needsReply = pending?.type === 'question' || pending?.type === 'form'
  const canExtractExperience = (run.started || run.attempts.some(attempts => attempts.length > 0)) && canArchiveTask(run)
    && catalog.projects.some(project => project.id === run.project.id && !project.archivedAt)
    && (!run.iteration || catalog.iterations.some(iteration => iteration.id === run.iteration?.id && !iteration.archivedAt))
  const canChangeApproval = actionable && !run.firstReadOnly && run.stages.slice(run.stageIndex).some(item => item.engine)
  const historical = stageIndex < run.stageIndex || (attempt > 0 && (status === 'queued' || attempt !== run.attempts[stageIndex]?.length))
  const sentPrompt = textOf(details(stageLog?.firstInput?.data).text)
  const logMessage = history?.failed ? '执行记录连接中断，正在重连…' : '正在加载此范围的执行记录…'
  const handoffStage = stage.engine ? stageIndex : run.stages.findLastIndex((item, index) => item.engine && index < stageIndex)
  const contextStage = handoffStage < 0 ? stageIndex : handoffStage
  const desktopAttempt = contextStage === stageIndex ? current : run.attempts[contextStage]?.at(-1)
  const stageHeading = run.templateName ? stage.name : '任务执行'
  const stageSubtitle = stage.kind === 'test' ? '测试命令' : stage.engine?.name
  const isRunning = !terminalStatuses.has(status) && status !== 'saved'
  const alert = runAlert({ run, attempt: current, actionError })
  const metaParts = [
    stageSubtitle,
    run.goal && taskTypeLabel(run.taskType),
    run.templateName,
    liveStage?.name && liveStage.name !== stageHeading && `当前阶段：${liveStage.name}`,
    liveAttempt && liveAttempt.number > 1 && `第 ${liveAttempt.number} 次尝试`,
    isRunning && elapsed !== undefined && (elapsed > 0 || liveAttempt) ? `已执行 ${formatDuration(elapsed, 'clock')}` : undefined,
    !isRunning && run.durationMs !== undefined ? `耗时 ${formatDuration(run.durationMs, 'clock')}` : undefined,
    dateTime(run.createdAt, 'fixed'),
    alert?.kind === 'info' && alert.label,
  ].filter(Boolean) as string[]
  const timeTooltip = `开始于 ${dateTime(run.createdAt, 'fixed')}${liveAttempt?.endedAt ? ` · 结束于 ${dateTime(liveAttempt.endedAt, 'fixed')}` : ''}`
  const title = run.continuation ? conversation?.title ?? run.title : run.title
  const titleId = run.continuation ? conversation?.id : id
  const canRename = !!titleId && !projectArchived && !iterationArchived
  const taskSchedule = run.iteration ? undefined : run.continuation ? conversation?.taskSchedule : taskPlanSnapshot(run)
  const canManageSchedule = !!titleId && taskSchedule !== undefined
    && catalog.projects.some(project => project.id === run.project.id && !project.archivedAt)
  const editedSchedule = scheduleEditor?.schedule

  async function changeSchedule(change: () => Promise<Run>) {
    try {
      const updated = await change()
      if (updated.id === id) accept(updated)
      else setConversation(current => current?.id === updated.id
        ? { ...current, taskSchedule: taskPlanSnapshot(updated) } : current)
      onScheduleSaved()
    } finally {
      if (run?.continuation) setScheduleVersion(version => version + 1)
    }
  }

  async function saveSchedule(sourceId: string, projectId: string, previous: TaskPlanSnapshot | null, dates: PlanDates) {
    if (!previous) return changeSchedule(() => createTaskSchedule(sourceId, projectId, dates))
    const changes = {
      ...(dates.startDate !== previous.startDate && { startDate: dates.startDate }),
      ...(dates.endDate !== previous.endDate && { endDate: dates.endDate }),
    }
    if (changes.startDate || changes.endDate) await changeSchedule(() => updateTaskSchedule(sourceId, changes, previous))
  }

  function openScheduleEditor() {
    if (titleId && taskSchedule !== undefined) setScheduleEditor({ id: titleId, schedule: taskSchedule })
  }

  async function saveTitle(value: string) {
    if (!canRename || actionInFlight.current) return
    const next = value.trim()
    if (!next) { setTitleError('请输入任务名称'); return }
    if (next !== title) {
      const updated = await action('rename', { title: next }, setTitleError, titleId)
      if (!updated) return
      setConversation(current => current?.id === updated.id ? { ...current, title: updated.title,
        branches: current.branches.map(branch => branch.id === updated.id ? { ...branch, title: updated.title } : branch),
      } : current)
    }
    setTitleDraft(null)
    setTitleError('')
  }

  async function retryRun(mode?: 'handoff') {
    let error = ''
    const updated = await action('retry', { refreshResources, refreshPromptTemplates, mode }, value => { error = value })
    if (!updated) throw new Error(error || '重试尚未开始')
    setStageOverride(null)
    setAttemptOverride(null)
    setTab('timeline')
    setRetryOpen(false)
  }

  function continueRun(reviewItem?: ReviewItem) {
    setActionError('')
    try { onContinue(run!, reviewItem, !!reviewItem && !atBranchTip) } catch (error) { setActionError(message(error)) }
  }

  async function startRun() {
    setStartError('')
    if (!await action('start', { revision }, setStartError)) return
    setStageOverride(null)
    setAttemptOverride(null)
    setTab('timeline')
  }

  return <div className={`run-detail${hasInteractions && !needsReply ? ' has-docked-interactions' : ''}`}>
    <div className="run-heading">
      <div className="run-title-row">
        <h1>{canRename ? titleDraft !== null
          ? <input className="run-title-input" aria-label="任务名称" aria-invalid={!!titleError} maxLength={150} autoFocus
            readOnly={renaming} value={titleDraft} onChange={event => { setTitleDraft(event.target.value); setTitleError('') }}
            onBlur={event => void saveTitle(event.currentTarget.value)} onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
              if (event.key === 'Enter') { event.preventDefault(); void saveTitle(event.currentTarget.value) }
              if (event.key === 'Escape' && !renaming) { setTitleDraft(null); setTitleError('') }
            }} />
          : <button className="run-title-button" type="button" title="点击修改任务名称" disabled={busy} onClick={() => setTitleDraft(title)}>
            {title}
          </button> : title}</h1>
        <span className="run-scope">
          <a href={`#/projects/${run.project.id}`}>{run.project.name}</a>
          {run.iteration && <><span className="run-scope-sep">/</span><a href={`#/projects/${run.project.id}/iterations/${run.iteration.id}`}>{run.iteration.name}</a></>}
        </span>
        {inheritedArchive && <span className="chip"><Archive size={13} aria-hidden="true" />{inheritedArchiveLabels[inheritedArchive]}</span>}
      </div>
      <div className="action-row" role="group" aria-label="任务操作">
        {saved && !iterationArchived && !projectArchived && <button className="button compact primary" disabled={busy} onClick={() => void startRun()}><Play size={15} />{busyAction === 'start' ? '正在检查…' : '开始任务'}</button>}
        {pending && actionable && <button className="button compact primary" type="button" onClick={() => {
          pendingCard.current?.scrollIntoView({ block: 'nearest' })
          pendingCard.current?.focus({ preventScroll: true })
        }}><MessageSquare size={15} aria-hidden="true" />{needsReply ? '去回复' : '查看待处理请求'}</button>}
        {canContinue && status !== 'interrupted' && <button className={`button compact${retry ? '' : ' primary'}`} type="button" disabled={busy}
          onClick={() => continueRun()}><RotateCcw size={15} />继续修改</button>}
        {!atBranchTip && <a className={`button compact run-branch-latest${actionable || retry ? '' : ' primary'}`} href={`#/runs/${encodeURIComponent(branch!.latestRunId)}`}>
          查看本分支最新任务<ArrowRight size={15} aria-hidden="true" />
        </a>}
        {editable && <button className="button compact" disabled={busy} onClick={() => onEdit(run)}><Pencil size={15} />编辑任务</button>}
        {actionable && <button className="button compact danger" disabled={busy} onClick={() => { if (window.confirm(`停止任务「${run.title}」？`)) void action('stop') }}><Square size={14} />停止</button>}
        {retry && <button className={`button compact${status === 'interrupted' && canContinue ? '' : ' primary'}`} disabled={busy}
          onClick={() => setRetryOpen(true)}><RotateCcw size={15} />{retryLabel}</button>}
      </div>
    </div>
    {retry && retryOpen && <Dialog title={retryLabel} onClose={() => { if (!busy) setRetryOpen(false) }}
      note={status === 'interrupted' ? '重试会重新执行当前阶段。请先核对工作区已有改动。' : undefined}>
      <EditForm onClose={() => setRetryOpen(false)} submitLabel="确认重试" onSubmit={() => retryRun()}
        onSave={retryWithHandoff ? () => retryRun('handoff') : undefined} saveLabel={continuationLabels.handoff}>
        <Check checked={refreshResources} onChange={setRefreshResources} disabled={busy}>使用最新项目、迭代和要素</Check>
        <Check checked={refreshPromptTemplates} onChange={setRefreshPromptTemplates} disabled={busy}>使用最新提示词模板</Check>
      </EditForm>
    </Dialog>}
    <ErrorLine text={titleError} />
    {saved && startError && <div className="stack"><ErrorLine text={startError} />
      <LaunchSettingsLinks projectId={run.project.id} templateId={run.templateId} /></div>}
    {saved && !iterationArchived && !projectArchived && <LaunchCheck key={revision} path={`/runs/${id}/launch-check`} />}
    {(status === 'interrupted' || !!run.recovery?.followups.length || !!run.recovery?.unconfirmed.length) &&
      <RunRecovery run={run} busy={busy} focus={focusRecovery} onResume={canContinue && status === 'interrupted' ? () => continueRun() : undefined} onInspect={inspect} />}
    {inheritedArchive && <section className="acceptance-note">
      <span>可查看历史。恢复{inheritedArchive === 'project' ? '项目' : '迭代'}后可继续操作。</span>
      <a className="button compact" href={pageHash('projects', run.project.id, inheritedArchive === 'iteration' ? run.iteration?.id : undefined)}>
        前往恢复{inheritedArchive === 'project' ? '项目' : '迭代'}
      </a>
    </section>}
    {stage.engine && isApiExecutor(stage.engine) && <details className="event-item api-usage"><summary>API 用量与执行限制</summary>
      <div className="scope-body">
        {current?.apiMetrics && <p>已调用 {current.apiMetrics.rounds}{apiLimits?.rounds !== undefined ? ` / ${apiLimits.rounds}` : ''} 轮 · 厂商请求累计 {current.apiMetrics.elapsedMs.toLocaleString()} ms
          {current.apiMetrics.inputTokens !== undefined && ` · 输入 ${current.apiMetrics.inputTokens.toLocaleString()} tokens`}
          {current.apiMetrics.outputTokens !== undefined && ` · 输出 ${current.apiMetrics.outputTokens.toLocaleString()} tokens`}
          {current.apiMetrics.totalTokens !== undefined && ` · 总计 ${current.apiMetrics.totalTokens.toLocaleString()} tokens`}</p>}
        {current?.apiMetrics && current.apiMetrics.measuredRounds < current.apiMetrics.rounds && <p className="caption">部分调用未收到厂商 token 统计。</p>}
        {apiLimits ? <p className="caption">轮次上限 {apiLimits.rounds?.toLocaleString() ?? '不限'} · 累计 token 预算 {apiLimits.totalTokens?.toLocaleString() ?? '不限'} · 单轮输入上限 {apiLimits.inputChars === undefined ? '不限' : `${apiLimits.inputChars.toLocaleString()} 字符`} · 单轮输出上限 {apiLimits.outputTokens === undefined ? '由厂商和模型决定' : `${apiLimits.outputTokens.toLocaleString()} tokens`}</p>
          : current?.apiMetrics && <p className="caption">这次尝试未记录 API 限制配置。</p>}
        <p className="caption">文件上限 2 MB，每次读取 16 KB，整文件写入 40 KB，单次补丁 8 KB。</p>
      </div>
    </details>}
    {hasInteractions && <div className={`run-interactions${needsReply ? ' run-interactions--reply' : ''}`} aria-label="待处理的交互">
      {status === 'waiting_stage' && <section className="gate panel" ref={stageGate} tabIndex={-1}><Hourglass size={21} /><div><h3>等待人工放行</h3><p>
        「{liveStage.name}」已完成，请核对验收结果后继续。</p></div><button className="button primary" disabled={busy} onClick={() => { setStageOverride(null); setAttemptOverride(null); setTab('timeline'); void action('advance') }}>放行下一阶段<ArrowRight size={16} /></button></section>}
      {run.pending.length > 1 && <label className="pending-select">待处理请求 <select value={pending?.id} onChange={event => setPendingId(event.target.value)}>
        {run.pending.map((item, index) => <option value={item.id} key={item.id}>{index + 1} / {run.pending.length} · {item.title}</option>)}
      </select></label>}
      {run.pending.map(item => {
        const selected = item.id === pending?.id
        const path = `interactions/${encodeURIComponent(item.id)}`
        return <div className="pending-card" key={item.id} ref={selected ? pendingCard : undefined} hidden={!selected} tabIndex={-1}>
          <InteractionCard interaction={item} disabled={busy || !actionable} submitting={busyAction === path}
            onAnswer={(body, onError) => void action(path, body, onError)} />
        </div>
      })}
    </div>}
    <div className={`run-layout${run.templateName ? '' : ' direct-task'}`}>
      {run.templateName && <aside className="panel run-stages"><div className="panel-header"><div><h2>阶段</h2><p className="mono path" title={run.project.directory}>{run.project.directory}</p></div></div>
        {run.stages.map((stage, index) => {
          const last = run.attempts[index].at(-1)
          const Icon = last?.status === 'succeeded' ? CircleCheck : index === run.stageIndex && actionable ? Activity : CircleDashed
          return <button key={index} className={`run-stage ${stageIndex === index ? 'active' : ''}`} onClick={() => {
            setStageOverride(index === run.stageIndex ? null : index)
            setAttemptOverride(null)
            setTab(currentTab => currentTab === 'files' ? 'files' : saved ? 'context' : 'timeline')
          }}>
            <Icon size={17} /><div><strong>{stage.name}</strong><small>{stage.engine?.name || '本地测试命令'}</small></div>{index === run.stageIndex && <i />}
          </button>
        })}
      </aside>}
      <div className="run-output-column">
        <section className="panel event-panel" data-execution-state={executionState}>
          <div className="panel-header"><div className="run-exec-summary">
          <div className="run-exec-title">
            <h2>{stageHeading}</h2>
            {stage.engine && current?.sessionId && <SessionIdCopy key={current.sessionId} id={current.sessionId} api={isApiExecutor(stage.engine)} />}
          </div>
          <div className="run-exec-status">
            <Status status={status} label={executionStatusLabels[status]} announce />
            {sessionWait && <SessionWaitControl deadlineAt={sessionWait.deadlineAt} disabled={busy}
              reset={() => void action('reset-session-wait', { requestId: sessionWait.requestId })} />}
          </div>
          {metaParts.length > 0 && <span className="run-exec-meta" title={`${metaParts.join(' · ')}\n${timeTooltip}`}>{metaParts.join(' · ')}</span>}
          <RunAlertBanner alert={alert} />
        </div><div className="action-row">
          <RunMoreActions>
            {canChangeApproval && <label className="run-approval-mode"><span>授权模式</span>
              <select disabled={busy} value={run.approvalMode ?? ''} title={`当前模式：${approvalLabels[run.approvalMode ?? liveStage?.engine?.approvalMode ?? 'manual']}`}
                onChange={event => void action('approval', { mode: event.target.value || undefined })}><ApprovalOptions inherit /></select>
            </label>}
            <DesktopHandoff key={contextStage} run={run} stageIndex={contextStage} attempt={desktopAttempt} />
            <HandoffExportButton runId={run.id} />
            {canExtractExperience && <ExtractExperience key={run.id} run={run} catalog={catalog} focusTurn={selectedTurn?.id} />}
          </RunMoreActions>
          {(run.attempts[stageIndex].length > 1 || (!attempt && run.attempts[stageIndex].length > 0)) && <select aria-label="尝试记录" value={attempt} onChange={event => setAttemptOverride(Number(event.target.value) || null)}>
            {status === 'queued' && stageIndex === run.stageIndex && <option value={0}>正在排队</option>}
            {run.attempts[stageIndex].map(attempt => <option value={attempt.number} key={attempt.number}>第 {attempt.number} 次</option>)}
          </select>}
        </div></div>
          <OutputReader viewKey={`${stageIndex}:${attempt}:${activeTab}:${focusTurn ?? ''}`} followInitially={followOutput && !focusTurn && (activeTab === 'timeline' || activeTab === 'tools')}
            attemptScope={narrowedTurn && (activeTab === 'timeline' || activeTab === 'tools' || activeTab === 'native') ? {
              expanded: wholeAttempt === attemptKey,
              onToggle: () => setWholeAttempt(current => current === attemptKey ? '' : attemptKey),
            } : undefined}
            toolbar={navigation => <><div className="run-toolbar">
              <div className="tabs" role="tablist" aria-label="任务执行详情">{visibleTabs.map(([key, label]) =>
                <button role="tab" aria-selected={key === activeTab || key === 'tools' && diagnostics} key={key}
                  className={key === activeTab || key === 'tools' && diagnostics ? 'active' : ''}
                  onClick={() => { if (key !== 'tools' || !diagnostics) setTab(key) }}>{label}</button>)}</div>
              {navigation}
            </div>
              {diagnostics && <div className="action-row run-diagnostic-views" role="group" aria-label="执行诊断视图">
                <button type="button" className="button compact" aria-pressed={activeTab === 'tools'} onClick={() => setTab('tools')}>工具记录</button>
                <button type="button" className="button compact" aria-pressed={activeTab === 'native'} onClick={() => setTab('native')}>原始事件</button>
              </div>}
            </>}>
            {activeTab === 'overview' && <section className="run-overview-page" aria-label="任务概览">
              {taskSchedule && <ScheduleDates {...taskSchedule}>
                {canManageSchedule && <button type="button" className="button compact"
                  onClick={openScheduleEditor}><Pencil size={14} aria-hidden="true" />编辑排期</button>}
              </ScheduleDates>}
              {taskSchedule === null && <div className="schedule-dates">
                <span className="caption">未排期</span>
                {canManageSchedule && <button type="button" className="button compact"
                  onClick={openScheduleEditor}><Plus size={14} aria-hidden="true" />设置排期</button>}
              </div>}
              {scheduleEditor && canManageSchedule && <TaskScheduleDialog dates={scheduleEditor.schedule}
                close={() => setScheduleEditor(undefined)}
                save={dates => saveSchedule(scheduleEditor.id, run.project.id, scheduleEditor.schedule, dates)}
                remove={editedSchedule ? () => changeSchedule(() => removeTaskSchedule(scheduleEditor.id, editedSchedule)) : undefined} />}
              {delivery && <DeliverySummary delivery={delivery} runId={id} />}
              <RunReview run={run} focus={focusReview} reviewItemId={reviewItemId} followups={conversation?.reviewFollowups} editable={status === 'succeeded' && !projectArchived && !iterationArchived} onSaved={accept}
                onInspect={inspectReview} onContinue={status === 'succeeded' && !projectArchived && !iterationArchived ? continueRun : undefined} />
              <RunOverview run={run} onInspect={inspect} focus={focusReview && !run.reviewItems?.length} />
              {conversation && branch && turns && <ExecutionRecords conversation={conversation} branch={branch} turns={turns}
                activeTurnId={overviewTurn?.id} focus={focusTurn} />}
            </section>}
            {history?.failed && <p className="caption" role="status">{logMessage}</p>}
            {activeTab === 'timeline' && (messageFrames.length || activity
              ? <Transcript frames={messageFrames} activity={activity} compact />
              : !history?.ready ? <p role="status">{logMessage}</p>
              : <Empty icon={Activity} title="暂无执行消息">开始执行后将在这里显示进度。</Empty>)}
            {activeTab === 'context' && <RunContext run={run} stageIndex={stageIndex} sentPrompt={sentPrompt} handoff={current?.handoff ?? (savedOutput ? splitHandoff(savedOutput).handoff : undefined)} historical={historical} optimizer={optimizer}
              onSaved={accept} difference={difference} catalog={catalog} experiences={current?.projectExperiences} promptAttempt={current}
              trial={retry && !busy && stageIndex === run.stageIndex && current === run.attempts[stageIndex]?.at(-1) ? async (promptTrial: PromptTemplateTrial) => {
                let failure = ''
                const updated = await action('retry', { refreshResources, refreshPromptTemplates: false, promptTrial }, error => { failure = error })
                if (!updated) throw new Error(failure || '重试尚未开始')
                setAttemptOverride(null)
              } : undefined} />}
            {activeTab === 'files' && current && <FileChanges key={`${run.id}:${stageIndex}:${current.number}:${evidencePath ?? ''}`}
              attempt={current} runId={run.id} stage={stageIndex} initialPath={evidencePath} />}
            {activeTab === 'tools' && (history?.ready || toolFrames.length ? <ToolLogs frames={toolFrames} /> : <p role="status">{logMessage}</p>)}
            {activeTab === 'test' && (current?.test ? <div className="test-detail"><div className="test-header"><Status status={current.test.code === 0 ? 'succeeded' : 'failed'} />
              <span>退出码 {current.test.code ?? '—'}</span><span>{current.test.ms} ms</span>{current.test.signal && <span>{current.test.signal}</span>}</div>
              <ErrorLine text={current.test.error ?? current.analysisError ?? ''} /><Transcript frames={(stageLog?.frames ?? emptyFrames).filter(frame => frame.kind === 'test_output')} />
            </div> : <Empty icon={FlaskConical} title="暂无测试结果">测试命令结束后会在这里记录结果。</Empty>)}
            {activeTab === 'native' && (history?.ready || selectedLog?.raw ? <RawLog chunk={selectedLog?.raw} /> : <p role="status">{logMessage}</p>)}
          </OutputReader>
        </section>
        {guidanceTarget && <GuidanceComposer key={`${stageIndex}:${attempt}`} currentUnavailable={currentGuidanceUnavailable}
            nextAvailable={nextGuidanceAvailable} waitingForGate={status === 'waiting_stage'} available={actionable} disabled={busy || !actionable}
            running={status === 'running'} submitting={busyAction === 'followup'} queuedFollowups={run.queuedFollowups}
            onRevoke={async (id, onError) => !!await action('revoke-followup', { id }, onError)}
            onSend={async (text, delivery, onError) => {
              const from = window.location.hash
              const updated = await action('followup', {
                text, delivery, target: { ...guidanceTarget, turn: delivery === 'current' ? activeTurn : undefined },
              }, onError)
              if (!updated) return false
              if (delivery === 'next') {
                setStageOverride(null)
                setAttemptOverride(null)
                setTab('timeline')
                if (focusTurn && window.location.hash === from) {
                  const [path, query] = from.split('?')
                  const params = new URLSearchParams(query)
                  params.delete('turn')
                  params.set('execution', 'timeline')
                  window.location.hash = `${path}?${params}`
                }
              }
              return true
            }} />}
      </div>
    </div>
  </div>
}
