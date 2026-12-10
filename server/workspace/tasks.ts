import { isAbsolute, relative } from 'node:path'
import type { Attempt, Run } from '../../shared/contracts.ts'
import { hasHiddenGuides } from '../../shared/agent-guides.ts'
import { splitHandoff } from '../../shared/continuations.ts'
import { deliveryCounts, deliveryLabel, deliveryPath, taskAttentionPath } from '../../shared/task-review.ts'
import type { TaskAttentionKind, TaskDelivery } from '../../shared/task-review.ts'
import { excerpt } from '../run/continuation-context.ts'
import { HttpError } from '../errors.ts'
import { hasLocalExperienceContext } from '../project-experiences.ts'
import type { Store } from '../storage/index.ts'
import { workspaceGuideScope } from './context.ts'
import type { workspaceContext } from './context.ts'

type Workspace = Awaited<ReturnType<typeof workspaceContext>>

function sameDirectory(directory: string, candidate: unknown) {
  return typeof candidate === 'string' && isAbsolute(candidate) && relative(directory, candidate) === ''
}

export function listWorkspaceTasks(store: Store, context: Workspace, query: string | undefined, limit: number, origin?: string) {
  const search = query?.trim().toLowerCase() ?? ''
  const { records, hasMore } = store.workspaceRunGroups(context.project.id, context.iteration?.id, context.directory, search, limit)
  return {
    tasks: records.map(({ title, latest, roundCount }) => ({
      id: latest.id, title, latestTitle: latest.title, roundCount,
      status: latest.status, stageName: latest.stageName, updatedAt: latest.updatedAt,
      delivery: publicDelivery(scopedDelivery(store, context, latest.id), origin),
    })),
    hasMore,
  }
}

function scopedRun(store: Store, context: Workspace, id: string) {
  const run = store.getRun(id)
  if (run && !run.archivedAt && run.project.id === context.project.id && run.iteration?.id === context.iteration?.id
    && sameDirectory(context.directory, run.project.directory)) return run
}

function scopedDelivery(store: Store, context: Workspace, id: string) {
  return store.taskDelivery(id, { projectId: context.project.id, iterationId: context.iteration?.id, directory: context.directory })
}

function taskLink(hash: string, origin?: string) { return origin ? `${origin}/${hash}` : hash }

function publicDelivery(delivery: TaskDelivery | undefined, origin?: string) {
  if (!delivery) return
  const { remaining, total, blockedStages } = deliveryCounts(delivery)
  const item = delivery.items.find(item => item.review?.status !== 'passed')
  const blocker = delivery.blockers[0]
  const hash = item ? deliveryPath(item.runId, item.id) : blocker ? deliveryPath(blocker.runId, undefined, blocker) : deliveryPath(delivery.rootId)
  return { remaining, total, blockedStages, label: deliveryLabel(delivery), href: taskLink(hash, origin) }
}

function objective(run: Run) {
  const shrink = (value: string | undefined) => excerpt(value, 6000) || undefined
  return {
    id: run.id, title: run.title, goal: shrink(run.goal) ?? run.title, brief: shrink(run.brief),
    details: run.details && Object.fromEntries(Object.entries(run.details).map(([key, value]) => [key, shrink(value)])),
    goalImageCount: run.goalImages?.length ?? 0,
  }
}

function attemptResult(attempt: Attempt, hideGuideDerivedText: boolean) {
  const handoff = hideGuideDerivedText ? undefined : attempt.handoff ?? (attempt.output ? splitHandoff(attempt.output).handoff : undefined)
  return {
    attempt: attempt.number,
    status: attempt.status,
    handoff: handoff && {
      changes: excerpt(handoff.changes, 650), constraints: excerpt(handoff.constraints, 420),
      files: excerpt(handoff.files, 380), verification: excerpt(handoff.verification, 380),
    },
    acceptance: attempt.acceptance && {
      status: attempt.acceptance.status, message: hideGuideDerivedText ? undefined : excerpt(attempt.acceptance.message, 450),
    },
    test: attempt.test && { exitCode: attempt.test.code, signal: attempt.test.signal },
    fileChanges: attempt.fileChanges && {
      coverage: attempt.fileChanges.coverage, total: attempt.fileChanges.total, files: attempt.fileChanges.files.slice(0, 25),
    },
    error: hideGuideDerivedText ? undefined : excerpt(attempt.error, 450) || undefined,
  }
}

function hiddenGuides(run: Run, context: Workspace) {
  return hasLocalExperienceContext(run) || hasHiddenGuides(run, workspaceGuideScope(run, [...run.resources, ...context.resources], context))
}

function stageResults(run: Run, hideGuideDerivedText: boolean) {
  return run.stages.map((stage, index) => {
    const attempt = run.attempts[index]?.at(-1)
    return { name: stage.name, kind: stage.kind, result: attempt ? attemptResult(attempt, hideGuideDerivedText) : undefined }
  })
}

function nextStep(run: Run, delivery: TaskDelivery | undefined, origin?: string) {
  const stage = run.stages[run.stageIndex]?.name
  const next = run.stages[run.stageIndex + 1]?.name
  const link = (kind: TaskAttentionKind, interactionId?: string) => taskLink(taskAttentionPath({ runId: run.id, kind, interactionId }), origin)
  switch (run.status) {
    case 'saved': return { action: 'start', stage, text: '任务尚未开始，可从首个阶段继续。' }
    case 'queued': return { action: 'wait_for_run', stage, text: 'Front Day 正在排队执行此任务。' }
    case 'running': return { action: 'wait_for_run', stage, text: 'Front Day 正在执行此任务。' }
    case 'stopping': return { action: 'wait_for_run', stage, text: 'Front Day 正在停止此任务。' }
    case 'waiting_input': return { action: 'answer', stage, text: '在 Front Day 回复当前阶段的问题。', href: link('reply', run.pending[0]?.id) }
    case 'waiting_approval': return { action: 'review_approval', stage, text: '在 Front Day 查看当前阶段的审批请求。',
      href: link('approval', run.pending.find(item => item.type === 'approval')?.id) }
    case 'waiting_stage': return { action: 'review_stage', stage, nextStage: next, text: '检查当前阶段的结果并在 Front Day 放行后续阶段。', href: link('advance') }
    case 'failed':
    case 'interrupted':
    case 'stopped': return { action: 'review_interruption', stage, text: '核对当前阶段记录，再决定如何继续。',
      href: link(run.status === 'interrupted' ? 'recovery' : 'failed') }
    case 'succeeded': {
      const info = publicDelivery(delivery, origin)
      const pending = delivery?.items.find(item => item.review?.status !== 'passed')
      if (pending?.runStatus === 'failed' || pending?.runStatus === 'interrupted') {
        return { action: 'review_interruption', text: '定向续改需要处理。', href: taskLink(taskAttentionPath({
          runId: pending.runId, kind: pending.runStatus === 'failed' ? 'failed' : 'recovery',
        }), origin) }
      }
      if (pending && pending.runStatus !== 'succeeded') {
        return { action: 'wait_for_run', text: '等待定向续改执行结束，再进行复验。', href: info?.href }
      }
      if (info && (info.remaining || info.blockedStages)) {
        return { action: 'review_acceptance', stage, text: info.label, href: info.href }
      }
      return { action: 'none', text: info?.label ?? '执行已结束。' }
    }
  }
}

export function readWorkspaceTask(store: Store, context: Workspace, id: string, origin?: string) {
  const run = scopedRun(store, context, id)
  if (!run) throw new HttpError(404, '当前工作区和共享迭代内没有可读取的任务')

  const rootId = store.runRootId(run.id)
  const original = rootId && rootId !== run.id ? scopedRun(store, context, rootId) : undefined
  const hideGuideDerivedText = hiddenGuides(run, context)
  const delivery = scopedDelivery(store, context, run.id)
  const previousRounds = []
  let parentId = run.continuation?.parentId
  for (let index = 0; parentId && index < 2; index++) {
    const parent = scopedRun(store, context, parentId)
    if (!parent) break
    previousRounds.push({ id: parent.id, title: parent.title, status: parent.status, stages: stageResults(parent, hiddenGuides(parent, context)) })
    parentId = parent.continuation?.parentId
  }
  return {
    task: objective(run), originalTask: original && objective(original),
    status: run.status, updatedAt: run.updatedAt, error: hideGuideDerivedText ? undefined : excerpt(run.error, 450) || undefined,
    stages: stageResults(run, hideGuideDerivedText), previousRounds,
    delivery: publicDelivery(delivery, origin), nextStep: nextStep(run, delivery, origin),
  }
}
