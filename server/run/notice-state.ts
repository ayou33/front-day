import type { Run } from '../../shared/contracts.ts'
import type { TaskNotification } from '../../shared/task-notifications.ts'

type TaskNotice = Omit<TaskNotification, 'id'> & { key: string }

export function stageNeedsReview(run: Pick<Run, 'attempts' | 'stages' | 'stageIndex'>) {
  const acceptance = run.attempts[run.stageIndex]?.at(-1)?.acceptance
  return !!acceptance && (acceptance.status === 'failed' || acceptance.status === 'blocked'
    || acceptance.status === 'unchecked' && !!run.stages[run.stageIndex]?.acceptance)
}

export function taskNotices(run: Run, at: string): TaskNotice[] {
  if (run.archivedAt) return []
  const stage = run.stages[run.stageIndex]
  const attempt = run.attempts[run.stageIndex]?.at(-1)
  const key = `${run.stageIndex}:${attempt?.number ?? 0}`
  const scope = { at, runId: run.id, title: run.title, stage: stage?.name }
  if (['waiting_approval', 'waiting_input', 'waiting_stage'].includes(run.status)) {
    const actions: TaskNotice[] = run.pending.map(item => ({ ...scope, key: `${key}:interaction:${item.id}`,
      kind: 'action', label: item.type === 'approval' ? '等待授权' : '等待回复', interactionId: item.id }))
    if (run.status === 'waiting_stage') actions.push({ ...scope, key: `${key}:gate`, kind: 'action', label: '等待放行' })
    return actions
  }
  if (run.status === 'failed' || run.status === 'interrupted') {
    return [{ ...scope, key: `${key}:${run.status}`, kind: 'failed', label: run.status === 'failed' ? '任务失败' : '任务中断', detail: run.error?.slice(0, 180) }]
  }
  if (run.status !== 'succeeded') return []
  const acceptance = attempt?.acceptance
  const needsReview = stageNeedsReview(run)
  const hasReviewList = !!run.reviewItems?.length
  return [{ ...scope, key: `${key}:succeeded`, kind: needsReview ? 'failed' : 'completed',
    label: needsReview ? '执行结束，验收需处理' : hasReviewList ? '执行完成，待逐项验收' : '任务完成',
    detail: needsReview ? acceptance?.message.slice(0, 180) : undefined, ...(hasReviewList && { focus: 'review' }) }]
}
