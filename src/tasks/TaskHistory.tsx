import { useEffect, useState } from 'react'
import { Activity, Archive, ArchiveRestore, ArrowRight, ChevronRight, Search, Trash2 } from 'lucide-react'
import { canArchiveTask, executionStatusLabels, inheritedArchiveLabels } from '../../shared/contracts.ts'
import type { Catalog, RunPage, RunStatus, RunSummary } from '../../shared/contracts.ts'
import { taskTypeLabel } from '../../shared/context.ts'
import { read, request } from '../api.ts'
import { pollVisible } from '../poll-visible.ts'
import { attentionHash, pageHash, taskHistoryHash } from '../routes.ts'
import type { AttentionFilters, TaskHistoryScope } from '../routes.ts'
import { dateTime, Empty, ErrorLine, formatDuration, message, SectionHeading } from '../components/ui.tsx'
import { TaskAttentionList } from './TaskAttentionList.tsx'
import type { useTaskAttention } from './TaskAttentionList.tsx'
import { LatestExecutionStatus, TaskScheduleStatus } from './TaskListStatus.tsx'

const viewModes = { list: '列表', project: '按项目', iteration: '按迭代' } as const
type ViewMode = keyof typeof viewModes
type HistoryToolbar = {
  query: string; status: RunStatus | 'all'; projectId: string; iterationId: string; mode: ViewMode; archived: boolean
}

const defaultToolbar: HistoryToolbar = { query: '', status: 'all', projectId: '', iterationId: '', mode: 'list', archived: false }
const validFilterId = /^[a-z0-9-]{1,100}$/i

function readToolbar(key: string): HistoryToolbar {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<HistoryToolbar> | null
    if (!saved) return defaultToolbar
    return {
      query: typeof saved.query === 'string' ? saved.query.slice(0, 200) : '',
      status: typeof saved.status === 'string' && Object.hasOwn(executionStatusLabels, saved.status) ? saved.status : 'all',
      projectId: typeof saved.projectId === 'string' && validFilterId.test(saved.projectId) ? saved.projectId : '',
      iterationId: typeof saved.iterationId === 'string' && validFilterId.test(saved.iterationId) ? saved.iterationId : '',
      mode: typeof saved.mode === 'string' && Object.hasOwn(viewModes, saved.mode) ? saved.mode : 'list',
      archived: saved.archived === true,
    }
  } catch { return defaultToolbar }
}

export function TaskHistory({ visible, dataDirectory, catalog, projects, open, setArchived, initialScope, attentionFilters, attentionState }: {
  visible: boolean; dataDirectory: string; catalog: Catalog; projects: () => void; open: (id: string) => void
  setArchived: (id: string, archived: boolean) => Promise<unknown>
  initialScope?: TaskHistoryScope
  attentionFilters?: AttentionFilters
  attentionState?: ReturnType<typeof useTaskAttention>
}) {
  const storageKey = `front-day-history-toolbar:${dataDirectory}`
  const [toolbar, setToolbar] = useState(() => {
    const saved = readToolbar(storageKey)
    return initialScope ? { ...defaultToolbar, mode: saved.mode, projectId: initialScope.projectId, iterationId: initialScope.iterationId ?? '',
      archived: !!initialScope.archived } : saved
  })
  const { query, status, projectId, iterationId, mode, archived } = toolbar
  useEffect(() => {
    if (initialScope) return
    try { localStorage.setItem(storageKey, JSON.stringify(toolbar)) } catch { /* private mode */ }
  }, [initialScope, storageKey, toolbar])
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState(() => new Map<string, string>())
  const attention = !!attentionFilters
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState<{ key: string; text: string }>()
  const [version, refreshPage] = useState(0)
  const [page, setPage] = useState<{ key: string; value: RunPage }>()
  const [pages, setPages] = useState<{ filter: string; cursors: string[] }>({ filter: '', cursors: [] })
  function updateToolbar(patch: Partial<HistoryToolbar>) {
    if (Object.keys(patch).some(key => key !== 'mode')) {
      setPages({ filter: '', cursors: [] })
      setSelected(new Map())
    }
    setToolbar(previous => ({ ...previous, ...patch }))
  }
  const initialProject = initialScope?.projectId ?? ''
  const initialIteration = initialScope?.iterationId ?? ''
  const initialArchived = !!initialScope?.archived
  const filtersChanged = !!query || status !== 'all' || archived !== initialArchived || projectId !== initialProject || iterationId !== initialIteration
  const filter = new URLSearchParams({ archived: archived ? '1' : '0', ...(projectId && { projectId }), ...(iterationId && { iterationId }),
    ...(status !== 'all' && { status }), ...(query.trim() && { query: query.trim() }) }).toString()
  const cursors = pages.filter === filter ? pages.cursors : []
  const cursor = cursors.at(-1)
  const key = filter + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '')
  useEffect(() => {
    if (!visible || attention) return
    return pollVisible(async signal => {
      try {
        const value = await read<RunPage>(`/runs/page?${key}`, signal)
        if (signal.aborted) return
        setPage({ key, value })
        setLoadError(undefined)
      } catch (error) {
        if (!signal.aborted) setLoadError({ key, text: message(error) })
      }
    }, 120)
  }, [key, version, visible, attention])
  const current = page?.key === key ? page.value : undefined
  const currentError = loadError?.key === key ? loadError.text : ''
  useEffect(() => {
    if (!current) return
    // Deleted projects and iterations can still appear in historical records.
    const matchProject = !projectId || projectId === initialProject || [...catalog.projects, ...current.projects].some(item => item.id === projectId)
    const matchIteration = !iterationId || iterationId === 'unassigned' || [...catalog.iterations, ...current.iterations]
      .some(item => item.id === iterationId && (!projectId || item.projectId === projectId))
    const explicitIteration = !!initialIteration && iterationId === initialIteration && projectId === initialProject
    if (!matchProject || (!matchIteration && !explicitIteration)) {
      setPages({ filter: '', cursors: [] })
      setSelected(new Map())
      setToolbar(previous => ({ ...previous, projectId: matchProject ? projectId : initialProject,
        iterationId: matchProject && matchIteration ? iterationId : projectId === initialProject ? initialIteration : '' }))
    }
  }, [current, catalog.projects, catalog.iterations, projectId, iterationId, initialProject, initialIteration])
  useEffect(() => {
    if (current && cursor && !current.records.length) setPages({ filter, cursors: cursors.slice(0, -1) })
  }, [current, cursor, filter, cursors])
  if (!visible) return null
  const projectNames = new Map([...(page?.value.projects ?? []), ...catalog.projects].map(item => [item.id, item.name]))
  const iterations = new Map([...(page?.value.iterations ?? []), ...catalog.iterations].map(item => [item.id, item]))
  const iterationNames = new Map([...iterations].map(([id, item]) => [id, item.name]))
  const projectName = (run: RunSummary) => projectNames.get(run.projectId) ?? run.projectName
  const iterationName = (run: RunSummary) => iterationNames.get(run.iterationId ?? '') ?? run.iterationName
  const iterationChoices = [...iterations.values()].filter(item => !projectId || item.projectId === projectId)
    .map(item => [item.id, projectId ? item.name : `${projectNames.get(item.projectId) ?? '项目'} · ${item.name}`] as const)
  const matchedRecords = (current?.records ?? []).map(({ source, runs, inheritedArchive, forkCount, delivery, planStatus }) => {
    const run = runs.find(item => item.id === source.id) ?? runs[0]
    return { source, run, latest: runs[0], inheritedArchive, forkCount, delivery, planStatus }
  })
  const pageSources = matchedRecords.map(({ source }) => source).filter(source => source.archivedAt)
  const checkedCount = pageSources.filter(({ id }) => selected.has(id)).length
  const allChecked = pageSources.length > 0 && checkedCount === pageSources.length
  const groups = new Map<string, { label?: string; records: typeof matchedRecords }>()
  for (const record of matchedRecords) {
    const { run } = record
    const key = mode === 'list' ? '' : mode === 'project' ? run.projectId : `${run.projectId}/${run.iterationId ?? ''}`
    const existing = groups.get(key)
    if (existing) { existing.records.push(record); continue }
    const label = mode === 'project' ? projectName(run) : mode === 'iteration' ? `${projectName(run)} · ${iterationName(run) ?? '未关联迭代'}` : undefined
    groups.set(key, { label, records: [record] })
  }

  async function toggleArchive(run: RunSummary) {
    setBusy(true)
    setError('')
    try {
      await setArchived(run.id, !run.archivedAt)
      updateSelection([run], false)
      refreshPage(value => value + 1)
    }
    catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }

  function updateSelection(runs: RunSummary[], checked: boolean) {
    setSelected(previous => {
      const next = new Map(previous)
      for (const { id, archivedAt } of runs) {
        if (checked && archivedAt) next.set(id, archivedAt)
        else next.delete(id)
      }
      return next
    })
  }

  async function deleteArchived(selection: Map<string, string>, title?: string) {
    if (busy || !selection.size) return
    const target = title ? `「${title}」` : `选中的 ${selection.size} 条归档会话`
    if (!window.confirm(`永久删除${target}？所选会话的续改、日志、附件和项目任务排期都会删除。此操作无法撤销。`)) return
    setBusy(true)
    setError('')
    try {
      const runs = [...selection].map(([id, archivedAt]) => ({ id, archivedAt }))
      await request('/runs', 'DELETE', { runs })
      setSelected(previous => new Map([...previous].filter(([id]) => !selection.has(id))))
      refreshPage(value => value + 1)
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }

  function renderRow({ source, run, latest, inheritedArchive, forkCount, delivery, planStatus }: (typeof matchedRecords)[number]) {
    const { id, archivedAt } = source
    const parentPath = inheritedArchive && pageHash('projects', source.projectId,
      inheritedArchive.kind === 'iteration' ? source.iterationId : undefined)
    return <tr key={source.id} className={source.archivedAt ? undefined : 'history-task-row'}
      onClick={source.archivedAt ? undefined : event => {
        if (event.target instanceof Element && !event.target.closest('button, a')) open(latest.id)
      }}>
      {archived && <td className="history-select">
        {archivedAt && <input type="checkbox" aria-label={`选择${source.title}`} disabled={busy} checked={selected.has(id)}
          onChange={event => updateSelection([source], event.target.checked)} />}
      </td>}
      <td>{source.archivedAt ? <strong>{source.title}</strong> : <button className="row-link" onClick={() => open(latest.id)}>{source.title}</button>}
        {mode === 'list' && <small>{[projectName(run), iterationName(run)].filter(Boolean).join(' · ')}</small>}
        {mode === 'project' && iterationName(run) && <small>{iterationName(run)}</small>}
        {(latest.id !== source.id || !!forkCount) && <small>{[latest.id !== source.id && `最近活动 · ${latest.title}`, forkCount ? `${forkCount} 个分支` : ''].filter(Boolean).join(' · ')}</small>}
      </td>
      <td>{taskTypeLabel(run.taskType)}</td>
      <td><TaskScheduleStatus status={planStatus} />{planStatus && <small>{source.iterationId ? '继承迭代排期' : '项目任务排期'}</small>}</td>
      <td><LatestExecutionStatus status={latest.status} />
        {delivery && <small>{delivery}</small>}</td>
      <td className="date-cell">{dateTime(latest.updatedAt)}
        {archivedAt && <small>单独归档于 {dateTime(archivedAt)}</small>}
        {inheritedArchive && <small>{inheritedArchiveLabels[inheritedArchive.kind]}</small>}</td>
      <td className="date-cell">{formatDuration(latest.durationMs) || '—'}</td>
      <td><div className="action-row history-actions">
        {!inheritedArchive && (archivedAt || canArchiveTask(source) && canArchiveTask(latest)) && <button className="button compact" disabled={busy} aria-label={`${source.archivedAt ? '恢复' : '归档'}${source.title}`}
          onClick={() => void toggleArchive(source)}>{source.archivedAt ? <ArchiveRestore size={15} /> : <Archive size={15} />}{source.archivedAt ? '恢复' : '归档'}</button>}
        {archivedAt && <button type="button" className="button compact danger" disabled={busy} aria-label={`删除${source.title}`}
          onClick={() => void deleteArchived(new Map([[id, archivedAt]]), source.title)}><Trash2 size={15} />删除</button>}
        {inheritedArchive && <a className="button compact" href={parentPath}>{inheritedArchive.kind === 'project' ? '前往恢复项目' : '前往恢复迭代'}</a>}
        {!source.archivedAt && <button className="icon-button" aria-label={`查看${source.title}`} onClick={() => open(latest.id)}><ChevronRight size={17} /></button>}
      </div></td>
    </tr>
  }

  return <>
    <SectionHeading title="任务记录" description="查看任务排期状态，回看最近一次执行。">
      <div className="history-switch" role="group" aria-label="任务视图">
        <button type="button" className="button compact" aria-pressed={!attention}
          onClick={() => { if (attention) window.location.hash = initialScope ? taskHistoryHash(initialScope) : '#/runs' }}>全部记录</button>
        <button type="button" className="button compact" aria-pressed={attention}
          onClick={() => { if (!attention) window.location.hash = attentionHash({ projectId, iterationId, returnScope: initialScope }) }}>待我处理</button>
      </div>
      <button className="button" onClick={projects}>前往项目<ArrowRight size={16} /></button>
    </SectionHeading>
    {attentionFilters ? <TaskAttentionList catalog={catalog} dataDirectory={dataDirectory} filters={attentionFilters} attention={attentionState} /> : <>
    <ErrorLine text={error || currentError} />
    <section className="panel runs-panel">
      <div className="panel-header history-toolbar">
        <div className="history-switch" role="group" aria-label="归档范围">
          <button type="button" className="button compact" aria-pressed={!archived} onClick={() => updateToolbar({ archived: false })}>未归档</button>
          <button type="button" className="button compact" aria-pressed={archived} onClick={() => updateToolbar({ archived: true })}><Archive size={14} />已归档</button>
        </div>
        <div className="history-switch" role="group" aria-label="查看方式">
          {Object.entries(viewModes).map(([value, label]) => <button type="button" key={value} className="button compact" aria-pressed={value === mode}
            onClick={() => updateToolbar({ mode: value as ViewMode })}>{label}</button>)}
        </div>
        <div className="action-row history-filters">
          <label className="search"><Search size={17} /><input aria-label="搜索任务" placeholder="搜索任务、项目或迭代" maxLength={200} value={query} onChange={event => updateToolbar({ query: event.target.value })} /></label>
          <select aria-label="筛选项目" value={projectId} onChange={event => updateToolbar({ projectId: event.target.value, iterationId: '' })}>
            {projectId && !projectNames.has(projectId) && <option value={projectId}>所选项目</option>}
            <option value="">所有项目</option>{[...projectNames].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
          <select aria-label="筛选迭代" value={iterationId} onChange={event => updateToolbar({ iterationId: event.target.value })}>
            <option value="">所有迭代</option><option value="unassigned">未关联迭代</option>
            {iterationId && iterationId !== 'unassigned' && !iterationChoices.some(([id]) => id === iterationId)
              && <option value={iterationId}>所选迭代</option>}
            {[...iterationChoices].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
          <select aria-label="筛选最近执行状态" value={status} onChange={event => updateToolbar({ status: event.target.value as HistoryToolbar['status'] })}><option value="all">全部执行状态</option>
            {Object.entries(executionStatusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
          {filtersChanged && <button type="button" className="button compact"
            onClick={() => updateToolbar({ query: '', status: 'all', archived: initialArchived, projectId: initialProject, iterationId: initialIteration })}>重置筛选</button>}
        </div>
        {current && <h2 className="history-count">{matchedRecords.length} 条任务</h2>}
        {archived && selected.size > 0 && <div className="action-row">
          <button type="button" className="button compact danger" disabled={busy} onClick={() => void deleteArchived(selected)}>
            <Trash2 size={15} />删除所选（{selected.size}）
          </button>
          <button type="button" className="button compact" disabled={busy} onClick={() => setSelected(new Map())}>清空选择</button>
        </div>}
      </div>
      {matchedRecords.length ? <div className="table-scroll"><table><thead><tr>
        {archived && <th className="history-select" scope="col">
          <input type="checkbox" aria-label="全选本页归档任务" disabled={busy || !pageSources.length} checked={allChecked}
            ref={input => { if (input) input.indeterminate = checkedCount > 0 && !allChecked }}
            onChange={event => updateSelection(pageSources, event.target.checked)} />
        </th>}
        <th>会话</th><th>任务类型</th><th>任务状态</th><th>最近执行状态</th><th>最近活动时间</th><th>耗时</th><th aria-label="操作" /></tr></thead>
        {[...groups].map(([key, group]) => <tbody key={key}>
          {group.label && <tr><th colSpan={archived ? 8 : 7} scope="rowgroup" className="history-group"><h3>{group.label}</h3></th></tr>}
          {group.records.map(renderRow)}
        </tbody>)}
      </table></div> : current ? <Empty icon={archived ? Archive : Activity}
        title={current.scopeHasRuns ? '没有匹配的任务' : archived ? '还没有归档任务' : '还没有未归档任务'} />
        : !currentError && <div className="scope-body caption" role="status">正在读取任务记录…</div>}
      {(cursors.length > 0 || current?.next) && <div className="scope-body history-pages">
        <button className="button compact" disabled={!cursors.length} onClick={() => setPages({ filter, cursors: cursors.slice(0, -1) })}>上一页</button>
        <span className="caption">第 {cursors.length + 1} 页</span>
        <button className="button compact" disabled={!current?.next} onClick={() => {
          if (current?.next) setPages({ filter, cursors: [...cursors, current.next] })
        }}>下一页</button>
      </div>}
    </section>
    </>}
  </>
}
