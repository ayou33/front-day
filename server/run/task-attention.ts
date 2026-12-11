import type { RunSummary } from '../../shared/contracts.ts'
import { reviewAttentionId, reviewLabels } from '../../shared/task-review.ts'
import type { TaskAttention, TaskAttentionKind, TaskDelivery } from '../../shared/task-review.ts'
import type { Store } from '../storage/index.ts'
import { parse } from '../storage/parse.ts'
import { archivedRunParentSql } from '../storage/run-archive.ts'
import { HttpError } from '../errors.ts'
import { verificationBlockers } from './task-delivery.ts'

export function attentionContinuations(store: Store, parentId: string) {
  return store.db.prepare(`SELECT json FROM run_summaries
    WHERE archived = 0 AND json_extract(json, '$.continuation.parentId') = ? AND status NOT IN ('saved', 'stopped')
    ORDER BY created_at DESC, id DESC`)
    .all(parentId).map(parse<RunSummary>)
}

export function taskAttention(store: Store, scope: { projectId?: string; iterationId?: string; runId?: string; resolved?: boolean }) {
  const runs = store.db.prepare(`SELECT s.json FROM run_summaries AS s WHERE s.archived = 0
    AND NOT ${archivedRunParentSql('s')}
    AND (? IS NULL OR s.project_id = ?) AND (? IS NULL OR s.iteration_id = ?)
    AND (? IS NULL OR s.id = ?)
    AND (NOT ? OR EXISTS (SELECT 1 FROM task_attention_item_resolutions WHERE run_id = s.id))
    AND (s.status IN ('waiting_approval','waiting_input','waiting_stage','interrupted','failed')
      OR (s.status = 'succeeded' AND (json_array_length(s.json, '$.openReviewIds') > 0 OR json_extract(s.json, '$.stageNeedsReview') = 1
        OR EXISTS (SELECT 1 FROM task_notices AS n WHERE n.run_id = s.id AND json_extract(n.json, '$.label') = '执行结束，验收需处理'))))
    ORDER BY s.updated_at DESC, s.id DESC`)
    .all(scope.projectId ?? null, scope.projectId ?? null, scope.iterationId ?? null, scope.iterationId ?? null,
      scope.runId ?? null, scope.runId ?? null, Number(!!scope.resolved)).map(parse<RunSummary>)
  const result: TaskAttention[] = []
  const deliveries = new Map<string, TaskDelivery | undefined>()
  const resolutions = store.db.prepare('SELECT item_id, revision FROM task_attention_item_resolutions WHERE run_id = ?')
  for (const summary of runs) {
    const run = store.getRun(summary.id)
    if (!run) continue
    const handled = new Map(resolutions.all(summary.id).map(row => [String(row.item_id), Number(row.revision)]))
    const revision = run.revision ?? 0
    const base = { runId: summary.id, title: summary.title, project: summary.projectName, projectId: summary.projectId,
      iteration: summary.iterationName, iterationId: summary.iterationId,
      stage: summary.stageName || undefined, updatedAt: summary.updatedAt }
    const add = (kind: TaskAttentionKind, detail: string, props: Partial<Pick<TaskAttention, 'id' | 'interactionId' | 'reviewItemId' | 'evidence' | 'stage' | 'stopRevision'>> = {}) => {
      const id = props.id ?? `${summary.id}:${kind}:${props.interactionId ?? ''}`
      if (handled.has(id) !== !!scope.resolved) return
      result.push({ ...base, id, kind, detail, ...props,
        ...(props.stopRevision === undefined && { resolutionRevision: handled.get(id) ?? revision }) })
    }
    if (summary.status === 'waiting_approval' || summary.status === 'waiting_input' || summary.status === 'waiting_stage') {
      for (const item of run.pending) add(item.type === 'approval' ? 'approval' : 'reply', item.title, { interactionId: item.id, stopRevision: revision })
      if (summary.status === 'waiting_stage') add('advance', '确认当前阶段后继续', { stopRevision: revision })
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
    const reviewItems = summary.id !== rootId && !summary.continuation?.reviewItemId
      ? (run.reviewItems ?? []).filter(item => !children.some(child => child.continuation?.reviewItemId === item.id))
      : (delivery?.items ?? []).filter(item => item.runId === summary.id)
    for (const item of reviewItems) {
      const status = item.review?.status ?? 'pending'
      if (status !== 'passed') add('review', `${reviewLabels[status]} · ${item.text}`, {
        id: reviewAttentionId(run.id, item.id), reviewItemId: item.id, stage: undefined,
      })
    }
    const chainBlockers = delivery?.blockers.filter(blocker => blocker.runId === summary.id) ?? []
    const blockers = chainBlockers.length || summary.continuation?.reviewItemId || children.length
      ? chainBlockers : verificationBlockers(run)
    for (const blocker of blockers) {
      add('review', blocker.message, { id: `${run.id}:verification:${blocker.stage}:${blocker.attempt}`, evidence: blocker, stage: blocker.name })
    }
  }
  const priority: Record<TaskAttentionKind, number> = { approval: 0, reply: 0, advance: 0, recovery: 1, failed: 1, review: 2 }
  return result.sort((left, right) => priority[left.kind] - priority[right.kind])
}

export function setTaskAttentionResolved(store: Store, runId: string, itemId: string, revision: number, resolved: boolean) {
  if (!resolved) {
    store.db.prepare('DELETE FROM task_attention_item_resolutions WHERE run_id = ? AND item_id = ? AND revision = ?').run(runId, itemId, revision)
    return
  }
  const item = taskAttention(store, { runId }).find(item => item.id === itemId)
    ?? taskAttention(store, { runId, resolved: true }).find(item => item.id === itemId)
  const previous = item?.resolutionRevision
  const current = store.getRun(runId)?.revision
  if (previous === undefined || (previous !== revision && current !== revision)) throw new HttpError(409, '异常事项已变化，请刷新后再处理')
  store.db.prepare('INSERT INTO task_attention_item_resolutions (run_id, item_id, revision) VALUES (?, ?, ?) ON CONFLICT DO NOTHING')
    .run(runId, itemId, previous)
  return previous
}
