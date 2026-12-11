import { useEffect, useState } from 'react'
import type { Catalog, PlanTaskCandidatePage } from '../../shared/contracts.ts'
import { read } from '../api.ts'
import { ErrorLine, Field, message } from '../components/ui.tsx'

export type PlanLinkKind = 'tasks' | 'iterations'
export type PlanLinkTarget = { kind: PlanLinkKind; projectId: string; id: string }

export function PlanLinkPicker({ catalog, kind, disabled, onSelect }: {
  catalog: Catalog; kind: PlanLinkKind; disabled: boolean; onSelect: (target?: PlanLinkTarget) => void
}) {
  const [projectId, setProjectId] = useState('')
  const project = catalog.projects.find(item => item.id === projectId && !item.archivedAt)
  const [iterationId, setIterationId] = useState('')
  const iterations = catalog.iterations.filter(item => item.projectId === project?.id && !item.schedule && !item.archivedAt)
  const select = (id: string) => onSelect(id && project ? { kind, projectId: project.id, id } : undefined)

  return <>
    <Field label="所属项目"><select required value={project?.id ?? ''} disabled={disabled} onChange={event => {
      setProjectId(event.target.value)
      setIterationId('')
      onSelect()
    }}>
      <option value="">请选择项目</option>
      {catalog.projects.filter(item => !item.archivedAt).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select></Field>
    {project && (kind === 'tasks' ? <TaskOptions key={project.id} projectId={project.id} disabled={disabled} onSelect={select} />
      : <Field label="已有迭代"><select required value={iterations.some(item => item.id === iterationId) ? iterationId : ''}
          disabled={disabled} onChange={event => { setIterationId(event.target.value); select(event.target.value) }}>
          <option value="">{iterations.length ? '请选择尚未排期的迭代' : '该项目暂无可关联的迭代'}</option>
          {iterations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></Field>)}
  </>
}

function TaskOptions({ projectId, disabled, onSelect }: {
  projectId: string; disabled: boolean; onSelect: (id: string) => void
}) {
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState<string>()
  const [reload, setReload] = useState(0)
  const [page, setPage] = useState<PlanTaskCandidatePage>()
  const [selected, setSelected] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const params = new URLSearchParams({ projectId, query, ...(cursor && { cursor }) })
    const timer = window.setTimeout(() => {
      void read<PlanTaskCandidatePage>(`/plans/task-candidates?${params}`, signal).then(result => {
        if (signal.aborted) return
        setPage(previous => cursor && previous ? { items: [...previous.items, ...result.items], next: result.next } : result)
      }).catch(failure => { if (!signal.aborted) setError(message(failure)) })
        .finally(() => { if (!signal.aborted) setLoading(false) })
    }, query && !cursor ? 200 : 0)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [projectId, query, cursor, reload])

  function startLoading() {
    setLoading(true)
    setError('')
  }

  return <>
    <Field label="搜索项目任务"><input type="search" maxLength={200} placeholder="输入任务名称或关键词" value={query} disabled={disabled}
      onChange={event => {
        setQuery(event.target.value)
        setCursor(undefined)
        setPage(undefined)
        setSelected('')
        onSelect('')
        startLoading()
      }} /></Field>
    <Field label="已有项目任务"><select required value={selected} disabled={disabled}
      onChange={event => { setSelected(event.target.value); onSelect(event.target.value) }}>
      <option value="">{page?.items.length ? '请选择尚未排期的任务' : loading ? '正在读取项目任务…' : '暂无可关联的项目任务'}</option>
      {page?.items.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
    </select></Field>
    <ErrorLine text={error} />
    {error ? <button type="button" className="button compact" disabled={disabled} onClick={() => {
      startLoading(); setReload(value => value + 1)
    }}>重试读取任务</button> : page?.next && <button type="button" className="button compact" disabled={disabled || loading} onClick={() => {
      startLoading(); setCursor(page.next)
    }}>{loading ? '正在读取…' : '加载更多任务'}</button>}
  </>
}
