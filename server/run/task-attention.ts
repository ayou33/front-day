import type { RunSummary } from '../../shared/contracts.ts'
import type { TaskAttention, TaskAttentionKind } from '../../shared/task-review.ts'
import type { Store } from '../storage/index.ts'
import { parse } from '../storage/parse.ts'
import type { TaskDelivery } from '../../shared/task-review.ts'

export function attentionContinuations(store: Store, parentId: string) {
  return store.db.prepare(`SELECT json FROM run_summaries
    WHERE archived = 0 AND json_extract(json, '$.continuation.parentId') = ? AND status NOT IN ('saved', 'stopped')
    ORDER BY created_at DESC, id DESC`)
    .all(parentId).map(parse<RunSummary>)
}

export function taskAttention(store: Store, scope: { projectId?: string; iterationId?: string }) {
  const runs = store.db.prepare(`SELECT s.json FROM run_summaries AS s WHERE s.archived = 0
    AND (? IS NULL OR s.project_id = ?) AND (? IS NULL OR s.iteration_id = ?)
    AND (s.status IN ('waiting_approval','waiting_input','waiting_stage','interrupted','failed')
      OR (s.status = 'succeeded' AND (json_array_length(s.json, '$.openReviewIds') > 0 OR json_extract(s.json, '$.stageNeedsReview') = 1
        OR EXISTS (SELECT 1 FROM task_notices AS n WHERE n.run_id = s.id AND json_extract(n.json, '$.label') = '执行结束，验收需处理'))))
    ORDER BY s.updated_at DESC, s.id DESC`)
    .all(scope.projectId ?? null, scope.projectId ?? null, scope.iterationId ?? null, scope.iterationId ?? null).map(parse<RunSummary>)
  const result: TaskAttention[] = []
  const deliveries = new Map<string, TaskDelivery | undefined>()
  for (const summary of runs) {
    const base = { runId: summary.id, title: summary.title, project: summary.projectName, projectId: summary.projectId,
      iteration: summary.iterationName, iterationId: summary.iterationId,
      stage: summary.stageName || undefined, updatedAt: summary.updatedAt }
    const add = (kind: TaskAttentionKind, detail?: string, interactionId?: string) =>
      result.push({ ...base, id: `${summary.id}:${kind}:${interactionId ?? ''}`, kind, detail, interactionId })
    if (summary.status === 'waiting_approval' || summary.status === 'waiting_input' || summary.status === 'waiting_stage') {
      const run = store.getRun(summary.id)
      for (const item of run?.pending ?? []) add(item.type === 'approval' ? 'approval' : 'reply', item.title, item.id)
      if (summary.status === 'waiting_stage') add('advance', '确认当前阶段后继续')
      continue
    }
    const children = attentionContinuations(store, summary.id)
    if (summary.status === 'failed' || summary.status === 'interrupted') {
      if (!children.length) add(summary.status === 'interrupted' ? 'recovery' : 'failed',
        summary.status === 'interrupted' ? '核对中断现场并继续任务' : '查看失败原因或重试')
      continue
    }
    const rootId = store.runRootId(summary.id) ?? summary.id
    if (!deliveries.has(rootId)) deliveries.set(rootId, store.taskDelivery(rootId))
    const delivery = deliveries.get(rootId)
    const remaining = summary.id !== rootId && !summary.continuation?.reviewItemId
      ? summary.openReviewIds?.filter(id => !children.some(child => child.continuation?.reviewItemId === id)).length ?? 0
      : delivery?.items.filter(item => item.runId === summary.id && item.review?.status !== 'passed').length ?? 0
    const needsStageReview = delivery?.blockers.some(blocker => blocker.runId === summary.id)
      || !!summary.stageNeedsReview && !summary.continuation?.reviewItemId && !children.length
    if (remaining || needsStageReview) add('review', remaining ? `${remaining} 项待确认或未通过` : '需要核对阶段验收结果')
  }
  const priority: Record<TaskAttentionKind, number> = { approval: 0, reply: 0, advance: 0, recovery: 1, failed: 1, review: 2 }
  return result.sort((left, right) => priority[left.kind] - priority[right.kind])
}
