import { useEffect, useState } from 'react'
import { ArrowRight, Inbox } from 'lucide-react'
import { attentionLabels, taskAttentionPath } from '../../shared/task-review.ts'
import type { TaskAttention } from '../../shared/task-review.ts'
import type { Catalog } from '../../shared/contracts.ts'
import { read, request } from '../api.ts'
import { dateTime, Empty, ErrorLine, message } from '../components/ui.tsx'
import { pollVisible } from '../poll-visible.ts'
import { attentionHash } from '../routes.ts'
import type { AttentionFilters } from '../routes.ts'

export function useTaskAttention(dataDirectory: string, enabled: boolean, resolved = false) {
  const [state, setState] = useState<{ directory: string; items?: TaskAttention[]; error?: string }>()
  const [version, refresh] = useState(0)
  useEffect(() => {
    if (!enabled) return
    return pollVisible(async signal => {
      try {
        const items = await read<TaskAttention[]>(resolved ? '/runs/attention?resolved=1' : '/runs/attention', signal)
        if (!signal.aborted) setState({ directory: dataDirectory, items })
      } catch (error) {
        if (!signal.aborted) setState(previous => ({ directory: dataDirectory,
          items: previous?.directory === dataDirectory ? previous.items : undefined, error: message(error) }))
      }
    })
  }, [dataDirectory, enabled, resolved, version])
  return { ...(state?.directory === dataDirectory ? state : undefined), refresh: () => refresh(value => value + 1) }
}

export function TaskAttentionList({ catalog, dataDirectory, filters, attention }: {
  catalog: Catalog; dataDirectory: string; filters: AttentionFilters; attention?: ReturnType<typeof useTaskAttention>
}) {
  const { projectId, iterationId, kind, resolved } = filters
  const resolvedAttention = useTaskAttention(dataDirectory, !!resolved, true)
  const current = resolved ? resolvedAttention : attention
  const [resolving, setResolving] = useState(false)
  const [actionError, setActionError] = useState('')
  const [handled, setHandled] = useState<TaskAttention>()
  const projects = new Map(catalog.projects.map(project => [project.id, project.name]))
  const iterations = new Map(catalog.iterations.map(iteration => [iteration.id, { name: iteration.name, projectId: iteration.projectId }]))
  for (const item of current?.items ?? []) {
    if (!projects.has(item.projectId)) projects.set(item.projectId, item.project)
    if (item.iterationId && item.iteration && !iterations.has(item.iterationId)) {
      iterations.set(item.iterationId, { name: item.iteration, projectId: item.projectId })
    }
  }
  const items = current?.items?.filter(item => (!projectId || item.projectId === projectId)
    && (!iterationId || (item.iterationId ?? 'unassigned') === iterationId) && (!kind || item.kind === kind))
  const filter = (patch: AttentionFilters) => { window.location.hash = attentionHash({ ...filters, ...patch }) }

  async function updateAttention(item: TaskAttention, action: 'resolve' | 'restore' | 'stop') {
    const stopping = action === 'stop'
    const revision = stopping ? item.stopRevision : item.resolutionRevision
    if (resolving || revision === undefined) return
    if (stopping && !window.confirm(`结束「${item.title}」的本次执行？`)) return
    setResolving(true)
    setActionError('')
    try {
      const runPath = `/runs/${encodeURIComponent(item.runId)}`
      if (stopping) await request(`${runPath}/attention-stop`, 'POST', { revision })
      else {
        const result = await request<{ revision?: number }>(`${runPath}/attention-resolution`, 'PUT', {
          itemId: item.id, revision, resolved: action === 'resolve',
        })
        setHandled(action === 'resolve' ? { ...item, resolutionRevision: result.revision ?? revision } : undefined)
      }
    } catch (error) { setActionError(message(error)) }
    finally {
      setResolving(false)
      attention?.refresh()
      resolvedAttention.refresh()
    }
  }

  return <section className="panel runs-panel" aria-label="待我处理">
    <div className="panel-header history-toolbar">
      <div className="history-switch" role="group" aria-label="待办处理状态">
        <button type="button" className="button compact" aria-pressed={!resolved} onClick={() => filter({ resolved: undefined })}>待处理</button>
        <button type="button" className="button compact" aria-pressed={!!resolved} onClick={() => filter({ resolved: true })}>已处理</button>
      </div>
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
      <h2 className="history-count">{items ? `${items.length} 项${resolved ? '已处理' : '待处理'}` : resolved ? '已处理' : '待我处理'}</h2>
    </div>
    <ErrorLine text={actionError || current?.error || ''} />
    {!resolved && handled && <div className="task-attention-feedback">
      <span className="caption" role="status">已将「{handled.title}」中的该事项标为已处理。</span>
      <button type="button" className="button compact plain" disabled={resolving} onClick={() => void updateAttention(handled, 'restore')}>撤销</button>
    </div>}
    {items?.length ? <ul className="task-attention-list">{items.map(item =>
      <li key={item.id}><a href={attentionHash(filters, taskAttentionPath(item))}>
        <span className="task-attention-body">
          <strong>{item.title}</strong>
          <small className="caption">{[item.project, item.iteration, item.stage, item.evidence && `第 ${item.evidence.attempt} 次尝试`].filter(Boolean).join(' · ')}</small>
          {item.detail && <span>{item.detail}</span>}
        </span>
        <span className="task-attention-state"><strong>{item.evidence?.kind === 'test' ? '测试待核对'
          : item.evidence?.kind === 'files' ? '文件待核对' : attentionLabels[item.kind]}</strong>
          <small className="caption">{dateTime(item.updatedAt)}</small></span>
        <ArrowRight size={15} aria-hidden="true" />
      </a>{item.resolutionRevision !== undefined && <button type="button" className="button compact task-attention-resolve"
        disabled={resolving} aria-label={`${resolved ? '恢复待办' : '标为已处理'} · ${item.title} · ${item.detail ?? attentionLabels[item.kind]}`}
        onClick={() => void updateAttention(item, resolved ? 'restore' : 'resolve')}>{resolved ? '恢复待办' : '标为已处理'}</button>}
      {item.stopRevision !== undefined && <button type="button" className="button compact danger task-attention-resolve"
        disabled={resolving} aria-label={`结束本次执行 · ${item.title}`} onClick={() => void updateAttention(item, 'stop')}>结束本次执行</button>}</li>)}</ul>
      : items ? <Empty icon={Inbox} title={resolved ? '没有已处理事项' : '没有待处理任务'} />
      : !current?.error && <div className="scope-body caption" role="status">正在读取待办事项…</div>}
  </section>
}
