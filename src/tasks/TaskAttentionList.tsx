import { useEffect, useState } from 'react'
import { ArrowRight, Inbox } from 'lucide-react'
import { attentionLabels, taskAttentionPath } from '../../shared/task-review.ts'
import type { TaskAttention } from '../../shared/task-review.ts'
import { read } from '../api.ts'
import { dateTime, Empty, ErrorLine, message } from '../components/ui.tsx'
import { pollVisible } from '../poll-visible.ts'
import type { TaskHistoryScope } from '../routes.ts'

export function TaskAttentionList({ scope }: { scope?: TaskHistoryScope }) {
  const [items, setItems] = useState<TaskAttention[]>()
  const [error, setError] = useState('')
  const query = new URLSearchParams({
    ...(scope?.projectId && { projectId: scope.projectId }),
    ...(scope?.iterationId && { iterationId: scope.iterationId }),
  }).toString()
  useEffect(() => pollVisible(async signal => {
    try {
      const values = await read<TaskAttention[]>(`/runs/attention?${query}`, signal)
      if (!signal.aborted) { setItems(values); setError('') }
    } catch (error) { if (!signal.aborted) setError(message(error)) }
  }), [query])

  return <section className="panel runs-panel" aria-label="待我处理">
    <div className="panel-header"><h2>待我处理</h2>{items && <span className="caption">{items.length} 项</span>}</div>
    <ErrorLine text={error} />
    {items?.length ? <ul className="task-attention-list">{items.map(item =>
      <li key={item.id}><a href={taskAttentionPath(item) + (query ? `&${query}` : '')}>
        <span className="task-attention-body">
          <strong>{item.title}</strong>
          <small className="caption">{[item.project, item.iteration, item.stage].filter(Boolean).join(' · ')}</small>
          {item.detail && <span>{item.detail}</span>}
        </span>
        <span className="task-attention-state"><strong>{attentionLabels[item.kind]}</strong>
          <small className="caption">{dateTime(item.updatedAt)}</small></span>
        <ArrowRight size={15} aria-hidden="true" />
      </a></li>)}</ul>
      : items ? <Empty icon={Inbox} title="没有待处理任务" />
      : !error && <div className="scope-body caption" role="status">正在读取待处理任务…</div>}
  </section>
}
