export const reviewStatuses = ['pending', 'passed', 'failed'] as const
export type ReviewStatus = typeof reviewStatuses[number]
export const reviewLabels: Record<ReviewStatus, string> = { pending: '待确认', passed: '通过', failed: '未通过' }
export const maxReviewItems = 12
export const maxReviewRequirement = 600
export const maxReviewNote = 2000

export type ReviewEvidence = { stage: number; attempt: number } & ({ kind: 'files'; path: string } | { kind: 'test' })
export type ReviewItem = {
  id: string
  text: string
  review?: { status: ReviewStatus; note?: string; evidence?: ReviewEvidence; screenshot?: true }
}

export function reviewImageId(itemId: string) { return `review-${itemId}` }

export type DeliveryItem = ReviewItem & {
  runId: string
  runStatus: import('./contracts.ts').RunStatus
}
export type TaskDelivery = {
  rootId: string
  items: DeliveryItem[]
  blockers: { runId: string; stage: number; attempt: number; name: string; message: string; kind: 'files' | 'test' | 'timeline' }[]
}

export function deliveryCounts(delivery: TaskDelivery) {
  return { remaining: delivery.items.filter(item => item.review?.status !== 'passed').length,
    total: delivery.items.length, blockedStages: delivery.blockers.length }
}

export function deliveryLabel(delivery: TaskDelivery) {
  const { remaining, total, blockedStages } = deliveryCounts(delivery)
  return [
    remaining ? `人工验收 · ${remaining} 项待处理` : total ? '人工验收全部通过' : '未配置人工验收',
    blockedStages ? `${blockedStages} 个阶段需核对` : '',
  ].filter(Boolean).join(' · ')
}

export function deliveryPath(runId: string, itemId?: string, evidence?: ReviewEvidence | TaskDelivery['blockers'][number]) {
  const params = new URLSearchParams(evidence ? {
    execution: evidence.kind, stage: String(evidence.stage), attempt: String(evidence.attempt),
    ...('path' in evidence && { path: evidence.path }),
  } : { review: itemId ?? '1' })
  return `#/runs/${encodeURIComponent(runId)}?${params}`
}

export type TaskAttentionKind = 'approval' | 'reply' | 'advance' | 'review' | 'recovery' | 'failed'
export type TaskAttention = {
  id: string
  runId: string
  title: string
  project: string
  projectId: string
  iteration?: string
  iterationId?: string
  stage?: string
  updatedAt: string
  kind: TaskAttentionKind
  detail?: string
  interactionId?: string
  reviewItemId?: string
  evidence?: TaskDelivery['blockers'][number]
  resolutionRevision?: number
  stopRevision?: number
}

export const attentionLabels: Record<TaskAttentionKind, string> = {
  approval: '等待审批', reply: '等待回复', advance: '等待放行', review: '待验收', recovery: '待恢复', failed: '执行失败',
}

export function reviewAttentionId(runId: string, itemId: string) { return `${runId}:review:${itemId}` }

export function taskAttentionPath(item: Pick<TaskAttention, 'runId' | 'kind' | 'interactionId' | 'reviewItemId' | 'evidence'>) {
  if (item.kind === 'review') return deliveryPath(item.runId, item.reviewItemId, item.evidence)
  const query = item.kind === 'recovery' ? 'recover=1'
    : item.kind === 'failed' ? 'execution=timeline' : `interaction=${encodeURIComponent(item.interactionId ?? '')}`
  return `#/runs/${encodeURIComponent(item.runId)}?${query}`
}
