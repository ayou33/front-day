export type TaskNotification = {
  id: number
  at: string
  runId: string
  title: string
  label: string
  stage?: string
  detail?: string
  interactionId?: string
  focus?: 'review'
  kind: 'action' | 'failed' | 'completed'
}

export function taskNotificationPath(notice: TaskNotification) {
  const query = notice.kind === 'action'
    ? `interaction=${encodeURIComponent(notice.interactionId ?? '')}`
    : notice.focus === 'review' ? 'review=1' : notice.kind === 'failed' ? 'execution=timeline' : 'records'
  return `/#/runs/${encodeURIComponent(notice.runId)}?${query}`
}
