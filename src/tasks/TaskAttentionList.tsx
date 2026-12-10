import { useEffect, useState } from 'react'
import { ArrowRight, Inbox } from 'lucide-react'
import { attentionLabels, taskAttentionPath } from '../../shared/task-review.ts'
import type { TaskAttention } from '../../shared/task-review.ts'
import type { Catalog } from '../../shared/contracts.ts'
import { read } from '../api.ts'
import { dateTime, Empty, ErrorLine, message } from '../components/ui.tsx'
import { pollVisible } from '../poll-visible.ts'
import { attentionHash } from '../routes.ts'
import type { AttentionFilters } from '../routes.ts'

export function useTaskAttention(dataDirectory: string, enabled: boolean) {
  const [state, setState] = useState<{ directory: string; items?: TaskAttention[]; error?: string }>()
  useEffect(() => {
    if (!enabled) return
    return pollVisible(async signal => {
      try {
        const items = await read<TaskAttention[]>('/runs/attention', signal)
        if (!signal.aborted) setState({ directory: dataDirectory, items })
      } catch (error) {
        if (!signal.aborted) setState(previous => ({ directory: dataDirectory,
          items: previous?.directory === dataDirectory ? previous.items : undefined, error: message(error) }))
      }
    })
  }, [dataDirectory, enabled])
  return state?.directory === dataDirectory ? state : undefined
}

export function TaskAttentionList({ catalog, filters, attention }: {
  catalog: Catalog; filters: AttentionFilters; attention?: ReturnType<typeof useTaskAttention>
}) {
  const { projectId, iterationId, kind } = filters
  const projects = new Map(catalog.projects.map(project => [project.id, project.name]))
  const iterations = new Map(catalog.iterations.map(iteration => [iteration.id, { name: iteration.name, projectId: iteration.projectId }]))
  for (const item of attention?.items ?? []) {
    if (!projects.has(item.projectId)) projects.set(item.projectId, item.project)
    if (item.iterationId && item.iteration && !iterations.has(item.iterationId)) {
      iterations.set(item.iterationId, { name: item.iteration, projectId: item.projectId })
    }
  }
  const items = attention?.items?.filter(item => (!projectId || item.projectId === projectId)
    && (!iterationId || (item.iterationId ?? 'unassigned') === iterationId) && (!kind || item.kind === kind))
  const filter = (patch: AttentionFilters) => { window.location.hash = attentionHash({ ...filters, ...patch }) }

  return <section className="panel runs-panel" aria-label="待我处理">
    <div className="panel-header history-toolbar">
      <div className="action-row history-filters">
        <select aria-label="筛选待办项目" value={projectId ?? ''} onChange={event => filter({ projectId: event.target.value, iterationId: undefined })}>
          <option value="">所有项目</option>
          {projectId && !projects.has(projectId) && <option value={projectId}>原项目</option>}
          {[...projects].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <select aria-label="筛选待办迭代" value={iterationId ?? ''} onChange={event => filter({ iterationId: event.target.value })}>
          <option value="">所有迭代</option><option value="unassigned">未关联迭代</option>
          {iterationId && iterationId !== 'unassigned' && !iterations.has(iterationId) && <option value={iterationId}>原迭代</option>}
          {[...iterations].filter(([, item]) => !projectId || item.projectId === projectId)
            .map(([id, item]) => <option key={id} value={id}>{projectId ? item.name : `${projects.get(item.projectId) ?? '项目'} · ${item.name}`}</option>)}
        </select>
        <select aria-label="筛选待办动作" value={kind ?? ''} onChange={event => filter({ kind: event.target.value as AttentionFilters['kind'] })}>
          <option value="">所有动作</option>
          {Object.entries(attentionLabels).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </div>
      <h2 className="history-count">{items ? `${items.length} 项待处理` : '待我处理'}</h2>
    </div>
    <ErrorLine text={attention?.error ?? ''} />
    {items?.length ? <ul className="task-attention-list">{items.map(item =>
      <li key={item.id}><a href={attentionHash(filters, taskAttentionPath(item))}>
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
      : !attention?.error && <div className="scope-body caption" role="status">正在读取待处理任务…</div>}
  </section>
}
