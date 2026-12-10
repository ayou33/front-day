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

export type TaskAttentionKind = 'approval' | 'reply' | 'advance' | 'review' | 'recovery' | 'failed'
export type TaskAttention = {
  id: string
  runId: string
  title: string
  project: string
  iteration?: string
  stage?: string
  updatedAt: string
  kind: TaskAttentionKind
  detail?: string
  interactionId?: string
}

export const attentionLabels: Record<TaskAttentionKind, string> = {
  approval: '等待审批', reply: '等待回复', advance: '等待放行', review: '待验收', recovery: '待恢复', failed: '执行失败',
}

export function taskAttentionPath(item: TaskAttention) {
  const query = item.kind === 'review' ? 'review=1' : item.kind === 'recovery' ? 'recover=1'
    : item.kind === 'failed' ? 'execution=timeline' : `interaction=${encodeURIComponent(item.interactionId ?? '')}`
  return `#/runs/${encodeURIComponent(item.runId)}?${query}`
}
