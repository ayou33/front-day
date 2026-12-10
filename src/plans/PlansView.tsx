import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { AlertTriangle, CalendarRange, Check, ChevronLeft, ChevronRight, CircleDashed, Download, LoaderCircle, Plus } from 'lucide-react'
import type { Catalog, Iteration, PlanDayMarks, PlanItem, RunGroup, ScheduledTask } from '../../shared/contracts.ts'
import { isPlanOverdue, localPlanDate, pastPlanDateError, planCompleteBlockedReason, planStartBlockedReason, planStatuses, planStatusLabels } from '../../shared/plans.ts'
import type { PlanDates } from '../../shared/plans.ts'
import { read, request, saveConfig } from '../api.ts'
import { pollVisible } from '../poll-visible.ts'
import { DeliveryShortcuts } from './DeliveryShortcuts.tsx'
import { PlanCalendar } from './PlanCalendar.tsx'
import { PlanContextMenu } from './PlanContextMenu.tsx'
import type { PlanAction, PlanMenuPoint } from './PlanContextMenu.tsx'
import { PlanDateMarksEditor } from './PlanDateMarks.tsx'
import { PlanReportDialog } from './PlanReportDialog.tsx'
import { calendarWeeks, earliestDate, latestDate, moveMonth, nextPlanDate, byPlanOrder } from './plan-calendar.ts'
import type { CalendarPlan } from './plan-calendar.ts'
import { Dialog, Empty, ErrorLine, Field, SectionHeading, Status, message } from '../components/ui.tsx'
import '../styles/plans.css'

const earliestMonth = earliestDate.slice(0, 7)
const latestMonth = latestDate.slice(0, 7)
const planStatusIcons = { planned: CircleDashed, 'in-progress': LoaderCircle, done: Check }
const planMonthLabel = (month: string) => `${Number(month.slice(0, 4))} 年 ${Number(month.slice(5))} 月`
const showManualPlanCreation = false

export function PlansView({ catalog, onChange, openRun }: { catalog: Catalog; onChange?: () => void; openRun: (id: string) => void }) {
  const today = localPlanDate()
  const [month, setMonth] = useState(() => today.slice(0, 7))
  const [items, setItems] = useState<PlanItem[] | null>(null)
  const [report, setReport] = useState<{ iterationId?: string } | null>(null)
  const [planIterationId, setPlanIterationId] = useState('')
  const [taskSchedule, setTaskSchedule] = useState<{ month: string; tasks: ScheduledTask[] }>()
  const [taskScheduleError, setTaskScheduleError] = useState('')
  const planIteration = catalog.iterations.find(item => item.id === planIterationId)
  const calendarItems = useMemo<CalendarPlan[]>(() => {
    const projectNames = new Map(catalog.projects.map(item => [item.id, item.name]))
    const iterations = catalog.iterations.flatMap(item => item.schedule ? [{
      ...item.schedule, id: `iteration:${item.id}`, iterationId: item.id,
      name: `${projectNames.get(item.projectId) ?? '项目'} / ${item.name}`, notes: item.description,
    }] : [])
    const tasks = taskSchedule?.month === month ? taskSchedule.tasks : []
    return [...(items ?? []), ...iterations, ...tasks.map((task): CalendarPlan => ({
      id: `task:${task.rootId}`, runId: task.runId, startDate: task.dueDate, endDate: task.dueDate,
      status: task.complete ? 'done' : task.status === 'saved' || task.status === 'queued' ? 'planned' : 'in-progress',
      name: `${projectNames.get(task.projectId) ?? '项目'} / ${task.title}`, notes: task.delivery ?? '',
    }))]
  }, [items, catalog.iterations, catalog.projects, taskSchedule, month])
  const [editing, setEditing] = useState<{ item: PlanItem; autoEnd?: boolean } | null>(null)
  const [markDate, setMarkDate] = useState('')
  const [marks, setMarks] = useState<PlanDayMarks[] | null>(null)
  const [markError, setMarkError] = useState('')
  const [markLoadAttempt, setMarkLoadAttempt] = useState(0)
  const [movingId, setMovingId] = useState('')
  const [menu, setMenu] = useState<{ item: PlanItem } & PlanMenuPoint | null>(null)
  const [actingId, setActingId] = useState('')
  const [monthPicker, setMonthPicker] = useState(false)
  const [pickerYear, setPickerYear] = useState(() => Number(today.slice(0, 4)))
  const monthWrap = useRef<HTMLSpanElement>(null)
  const [wheelInverted, setWheelInverted] = useState(() => {
    try { return localStorage.getItem('front-day-plan-wheel-inverted') === '1' } catch { return false }
  })
  const [error, setError] = useState('')
  const [loadAttempt, setLoadAttempt] = useState(0)
  const calendarPanel = useRef<HTMLElement>(null)
  const marksByDate = useMemo(() => new Map(marks?.map(entry => [entry.id, entry.marks])), [marks])

  useEffect(() => {
    const dates = calendarWeeks(month).flat().filter((date): date is string => !!date)
    const query = new URLSearchParams({ startDate: dates[0], endDate: dates[dates.length - 1] })
    return pollVisible(async signal => {
      try {
        const tasks = await read<ScheduledTask[]>(`/plans/tasks?${query}`, signal)
        if (!signal.aborted) { setTaskSchedule({ month, tasks }); setTaskScheduleError('') }
      } catch (error) {
        if (!signal.aborted) setTaskScheduleError(`读取任务排期失败。${message(error)}`)
      }
    })
  }, [month])

  useEffect(() => {
    let active = true
    void request<PlanItem[]>('/config/plan-items').then(list => {
      if (active) setItems(list)
    }).catch(error => {
      if (active) setError(message(error))
    })
    return () => { active = false }
  }, [loadAttempt])

  useEffect(() => {
    let active = true
    void request<PlanDayMarks[]>('/config/plan-day-marks').then(list => {
      if (active) setMarks(list)
    }).catch(error => {
      if (active) setMarkError(message(error))
    })
    return () => { active = false }
  }, [markLoadAttempt])

  useEffect(() => {
    try { localStorage.setItem('front-day-plan-wheel-inverted', wheelInverted ? '1' : '0') } catch { /* private mode */ }
  }, [wheelInverted])

  useEffect(() => {
    if (!monthPicker) return
    const close = (event: PointerEvent) => {
      if (!monthWrap.current?.contains(event.target as Node)) setMonthPicker(false)
    }
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMonthPicker(false)
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', key) }
  }, [monthPicker])

  useEffect(() => {
    const panel = calendarPanel.current
    if (!panel) return
    const state = { accumulated: 0, last: 0, lockedUntil: 0 }
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || movingId || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return
      event.preventDefault()
      const now = performance.now()
      if (now < state.lockedUntil) return
      if (now - state.last > 300) state.accumulated = 0
      state.last = now
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 100 : 1
      state.accumulated += event.deltaY * scale
      if (Math.abs(state.accumulated) < 80) return
      const step = (state.accumulated > 0 ? 1 : -1) * (wheelInverted ? -1 : 1)
      state.accumulated = 0
      state.lockedUntil = now + 600
      setMonth(current => {
        const next = moveMonth(current, step)
        return next < earliestMonth || next > latestMonth ? current : next
      })
    }
    panel.addEventListener('wheel', onWheel, { passive: false })
    return () => panel.removeEventListener('wheel', onWheel)
  }, [movingId, wheelInverted])

  function add(startDate: string, endDate?: string) {
    if (movingId || startDate < localPlanDate()) return
    const sameDay = (items ?? []).filter(entry => entry.startDate === startDate)
    const order = Math.max(-1, ...sameDay.map(entry => entry.order ?? 0)) + 1
    setEditing({ autoEnd: endDate === undefined, item: {
      id: '', name: '', startDate, endDate: endDate ?? nextPlanDate(startDate), status: startDate === today ? 'in-progress' : 'planned', notes: '', order,
    } })
  }

  function storeItem(item: PlanItem) {
    setItems(list => [...(list ?? []).filter(entry => entry.id !== item.id), item])
  }

  function saved(item: PlanItem) {
    storeItem(item)
    setEditing(null)
    onChange?.()
    if (editing?.item.id && editing.item.startDate === item.startDate && editing.item.endDate === item.endDate) return
    const startMonth = item.startDate.slice(0, 7)
    if (startMonth > month || item.endDate.slice(0, 7) < month) setMonth(startMonth)
  }

  async function reorder(item: PlanItem, targetIndex: number) {
    if (movingId) return
    const group = (items ?? []).filter(entry => entry.startDate === item.startDate).sort(byPlanOrder)
    const from = group.findIndex(entry => entry.id === item.id)
    if (from < 0 || targetIndex < 0 || targetIndex >= group.length || targetIndex === from) return
    const reordered = [...group]
    const [moved] = reordered.splice(from, 1)
    reordered.splice(targetIndex, 0, moved)
    setMovingId(item.id)
    setError('')
    try {
      const saved = await request<PlanItem[]>('/config/plan-items/reorder', 'POST', reordered.map(entry => entry.id))
      const updated = new Map(saved.map(entry => [entry.id, entry]))
      setItems(list => list?.map(entry => updated.get(entry.id) ?? entry) ?? saved)
    } catch (error) {
      setError(`调整计划顺序失败。${message(error)}`)
      setLoadAttempt(value => value + 1)
    }
    finally { setMovingId('') }
    onChange?.()
  }

  async function move(item: PlanItem, dates: PlanDates) {
    if (movingId) return
    const patch = {
      ...(item.startDate !== dates.startDate && { startDate: dates.startDate }),
      ...(item.endDate !== dates.endDate && { endDate: dates.endDate }),
    }
    setMovingId(item.id)
    setError('')
    try { storeItem(await request<PlanItem>(`/config/plan-items/${encodeURIComponent(item.id)}`, 'PATCH', patch)) }
    catch (error) { setError(`调整计划日期失败。${message(error)}`) }
    finally { setMovingId('') }
    onChange?.()
  }

  async function act(action: PlanAction) {
    const target = menu?.item
    if (!target || actingId) return
    setMenu(null)
    if (action === 'start') {
      const reason = planStartBlockedReason(target)
      if (reason) { setError(reason); return }
      setActingId(target.id)
      setError('')
      try {
        const endDate = target.endDate < today ? today : target.endDate
        storeItem(await saveConfig('plan-items', { ...target, status: 'in-progress', startDate: today, endDate }))
        if (today.slice(0, 7) !== month) setMonth(today.slice(0, 7))
        onChange?.()
      } catch (error) { setError(`开始计划失败。${message(error)}`) }
      finally { setActingId('') }
      return
    }
    if (action === 'postpone') {
      if (!isPlanOverdue(target, today)) { setError('只有已逾期的计划可以延期。'); return }
      setActingId(target.id)
      setError('')
      try {
        storeItem(await saveConfig('plan-items', { ...target, endDate: today, status: 'in-progress' }))
        if (today.slice(0, 7) !== month) setMonth(today.slice(0, 7))
        onChange?.()
      } catch (error) { setError(`延期计划失败。${message(error)}`) }
      finally { setActingId('') }
      return
    }
    if (action === 'complete') {
      const reason = planCompleteBlockedReason(target)
      if (reason) { setError(reason); return }
      setActingId(target.id)
      setError('')
      try {
        storeItem(await saveConfig('plan-items', { ...target, status: 'done' }))
        onChange?.()
      } catch (error) { setError(`完成计划失败。${message(error)}`) }
      finally { setActingId('') }
      return
    }
    if (!window.confirm(`删除计划项「${target.name}」？`)) return
    setActingId(target.id)
    setError('')
    try {
      await request(`/config/plan-items/${encodeURIComponent(target.id)}`, 'DELETE')
      setItems(list => list?.filter(item => item.id !== target.id) ?? [])
      onChange?.()
    } catch (error) { setError(`删除计划项失败。${message(error)}`) }
    finally { setActingId('') }
  }

  return <>
    <SectionHeading title="任务排期">
      <button className="button" type="button" onClick={() => setReport({})}><Download size={17} />导出任务总结</button>
      {showManualPlanCreation && <button className="button primary" type="button" disabled={!items || !!movingId}
        onClick={() => add(month <= today.slice(0, 7) ? today : `${month}-01`)}><Plus size={17} />添加计划项</button>}
    </SectionHeading>
    {error && <ErrorLine text={error} />}
    {taskScheduleError && <ErrorLine text={taskScheduleError} />}
    <section className="panel" aria-label="任务排期月历" ref={calendarPanel} title="滚动鼠标滚轮切换月份">
      <div className="panel-header plan-toolbar">
        <div className="plan-month-controls">
          <button className="icon-button" type="button" aria-label="上个月" title="上个月" disabled={month === earliestMonth}
            onClick={() => setMonth(moveMonth(month, -1))}><ChevronLeft size={17} /></button>
          <span className="plan-month-wrap" ref={monthWrap}>
            <button className="plan-month" type="button" aria-label="查看月份" aria-haspopup="dialog" aria-expanded={monthPicker}
              onClick={() => { setPickerYear(Number(month.slice(0, 4))); setMonthPicker(true) }}>{planMonthLabel(month)}</button>
            {monthPicker && <div className="plan-month-popover" role="dialog" aria-label="选择月份">
              <div className="plan-month-popover-head">
                <button className="icon-button" type="button" aria-label="上一年" title="上一年" disabled={pickerYear <= 1}
                  onClick={() => setPickerYear(year => Math.max(1, year - 1))}><ChevronLeft size={15} /></button>
                <input type="number" aria-label="年份" step={1} min={1} max={9999} value={Number.isNaN(pickerYear) ? '' : pickerYear}
                  onChange={event => setPickerYear(event.target.valueAsNumber)} />
                <button className="icon-button" type="button" aria-label="下一年" title="下一年" disabled={pickerYear >= 9999}
                  onClick={() => setPickerYear(year => Math.min(9999, year + 1))}><ChevronRight size={15} /></button>
              </div>
              <div className="plan-month-grid">{Array.from({ length: 12 }, (_, index) => {
                const value = `${String(pickerYear).padStart(4, '0')}-${String(index + 1).padStart(2, '0')}`
                return <button key={value} type="button" aria-pressed={value === month} autoFocus={value === month}
                  disabled={!Number.isInteger(pickerYear) || value < earliestMonth || value > latestMonth}
                  onClick={() => { setMonth(value); setMonthPicker(false) }}>{index + 1} 月</button>
              })}</div>
            </div>}
          </span>
          <button className="icon-button" type="button" aria-label="下个月" title="下个月" disabled={month === latestMonth}
            onClick={() => setMonth(moveMonth(month, 1))}><ChevronRight size={17} /></button>
          <button className={`button compact plan-month-now${month === today.slice(0, 7) ? '' : ' is-away'}`} type="button"
            title="回到本月" onClick={() => setMonth(today.slice(0, 7))}>本月</button>
          <label className="plan-wheel-toggle" title={wheelInverted ? '已开启反向：向上滚看上个月。点击关闭' : '开启后向上滚看上个月，向下滚看下个月'}>
            <input type="checkbox" checked={wheelInverted} onChange={event => setWheelInverted(event.target.checked)} />
            <span className="plan-wheel-toggle-track" aria-hidden="true"><i /></span>
            <span>反向滚轮</span>
          </label>
        </div>
        <ul className="plan-legend" aria-label="计划状态">{planStatuses.map(status => {
          const Icon = planStatusIcons[status]
          return <li className={`plan-status--${status}`} key={status}><Icon className="plan-legend-icon" size={12} aria-hidden="true" />{planStatusLabels[status]}</li>
        })}<li className="plan-status--overdue"><AlertTriangle className="plan-legend-icon" size={12} aria-hidden="true" />已逾期</li></ul>
      </div>
      {items ? <PlanCalendar key={month} month={month} today={today} items={calendarItems} movingId={movingId} marksByDate={marksByDate}
        onAdd={showManualPlanCreation ? add : undefined} onMarkDate={setMarkDate} onReorder={(item, targetIndex) => void reorder(item, targetIndex)}
        onEdit={item => {
          if (movingId) return
          if (item.runId) { openRun(item.runId); return }
          if (item.iterationId) setPlanIterationId(item.iterationId)
          else setEditing({ item })
        }} onMove={(item, dates) => void move(item, dates)}
        onContextMenu={(item, point) => { if (!movingId) setMenu({ item, ...point }) }} /> :
        error ? <Empty icon={CalendarRange} title="无法读取计划项" action={<button className="button" type="button" onClick={() => {
          setError(''); setLoadAttempt(attempt => attempt + 1)
        }}>重试</button>} /> : <div className="loading" role="status">正在读取计划项…</div>}
    </section>
    {planIteration && <IterationPlanDialog key={planIteration.id} iteration={planIteration} close={() => setPlanIterationId('')}
      onReport={() => { setPlanIterationId(''); setReport({ iterationId: planIteration.id }) }} />}
    {report && <PlanReportDialog catalog={catalog} month={month} today={today} initialIteration={report.iterationId} close={() => setReport(null)} />}
    {editing && <PlanItemEditor item={editing.item} defaultEnd={editing.autoEnd ?? false} today={today}
      close={() => setEditing(null)} onSave={saved} onDelete={id => {
      setItems(list => list?.filter(item => item.id !== id) ?? [])
      setEditing(null)
      onChange?.()
    }} />}
    {menu && <PlanContextMenu key={menu.item.id} item={menu.item} point={{ x: menu.x, y: menu.y }} today={today}
      onAction={action => void act(action)} onClose={() => setMenu(null)} />}
    {markDate && (marks ? <PlanDateMarksEditor key={markDate} date={markDate} marks={marksByDate.get(markDate) ?? []}
      close={() => setMarkDate('')} onSave={entry => {
        setMarks(list => [...(list ?? []).filter(day => day.id !== entry.id), ...(entry.marks.length ? [entry] : [])])
        setMarkDate('')
      }} /> : <Dialog title="标记日期" note={markDate} onClose={() => setMarkDate('')}>
      <div className="dialog-body">
        {markError ? <><ErrorLine text={markError} /><button className="button" type="button" onClick={() => {
          setMarkError(''); setMarkLoadAttempt(attempt => attempt + 1)
        }}>重试</button></> : <div className="loading" role="status">正在读取日期标记…</div>}
      </div>
    </Dialog>)}
  </>
}

function IterationPlanDialog({ iteration, close, onReport }: { iteration: Iteration; close: () => void; onReport: () => void }) {
  const [records, setRecords] = useState<RunGroup[]>()
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    const query = new URLSearchParams({ projectId: iteration.projectId, iterationId: iteration.id, limit: '30' })
    void request<RunGroup[]>(`/runs/recent-groups?${query}`, 'GET', undefined, controller.signal)
      .then(setRecords).catch(error => { if (!controller.signal.aborted) setError(message(error)) })
    return () => controller.abort()
  }, [iteration.projectId, iteration.id])
  const href = `#/projects/${encodeURIComponent(iteration.projectId)}/iterations/${encodeURIComponent(iteration.id)}`
  return <Dialog title={iteration.name} note={iteration.schedule ? `${iteration.schedule.startDate} 至 ${iteration.schedule.endDate}` : undefined} onClose={close}>
    <div className="dialog-body plan-linked-tasks">
      <div className="plan-linked-tasks-heading">
        <h3 id="plan-linked-tasks-title">最近关联任务</h3>
        {!!records?.length && <span className="caption">显示 {records.length} 项</span>}
      </div>
      <ErrorLine text={error} />
      {!records ? !error && <p className="caption plan-linked-tasks-placeholder" role="status">正在读取任务…</p>
        : !records.length ? <p className="caption plan-linked-tasks-placeholder">暂无关联任务。</p>
        : <ul className="plan-linked-task-list" role="list" aria-labelledby="plan-linked-tasks-title">{records.map(({ source, runs }) => {
          const latest = runs[0] ?? source
          return <li key={source.id}>
            <a className="plan-linked-task-row" href={`#/runs/${encodeURIComponent(latest.id)}`}>
              <span className="plan-linked-task-title">{source.title}</span>
              <Status status={latest.status} />
              <ChevronRight className="plan-linked-task-arrow" size={15} aria-hidden="true" />
            </a>
          </li>
        })}</ul>}
    </div>
    <div className="dialog-footer"><a className="button" href={href}>打开迭代</a>
      <button className="button primary" type="button" onClick={onReport}><Download size={16} />导出任务总结</button></div>
  </Dialog>
}

function PlanItemEditor({ item, defaultEnd, today, close, onSave, onDelete }: {
  item: PlanItem; defaultEnd: boolean; today: string; close: () => void; onSave: (item: PlanItem) => void; onDelete: (id: string) => void
}) {
  const [draft, setDraft] = useState(item)
  const [autoEnd, setAutoEnd] = useState(defaultEnd)
  const [statusTouched, setStatusTouched] = useState(item.id !== '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = <K extends keyof PlanItem>(key: K, value: PlanItem[K]) => setDraft(previous => ({ ...previous, [key]: value }))
  const dateMinimum = (field: keyof PlanDates) => item.id && draft[field] === item[field] && item[field] < today ? item[field] : today
  const endMinimum = dateMinimum('endDate')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const pastError = pastPlanDateError(draft, localPlanDate(), item.id ? item : undefined)
    if (pastError) { setError(pastError); return }
    setBusy(true)
    setError('')
    try { onSave(await saveConfig('plan-items', draft)) }
    catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }

  async function remove() {
    if (busy || !window.confirm(`删除计划项「${item.name}」？`)) return
    setBusy(true)
    setError('')
    try {
      await request(`/config/plan-items/${encodeURIComponent(item.id)}`, 'DELETE')
      onDelete(item.id)
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }

  return <Dialog title={item.id ? '编辑计划项' : '添加计划项'} onClose={() => { if (!busy) close() }}>
    <form className="edit-form" onSubmit={submit}>
      <div className="dialog-body">
        <Field label="名称"><input value={draft.name} onChange={event => set('name', event.target.value)} required maxLength={150} disabled={busy} /></Field>
        <div className="form-columns">
          <Field label="开始日期"><input type="date" value={draft.startDate} onChange={event => {
            const startDate = event.target.value
            setDraft(previous => ({ ...previous, startDate, ...(autoEnd && startDate && { endDate: nextPlanDate(startDate) }),
              ...(!item.id && !statusTouched && startDate && { status: startDate === today ? 'in-progress' : 'planned' }) }))
          }} required min={dateMinimum('startDate')} max={latestDate} disabled={busy} /></Field>
          <Field label="结束日期"><input type="date" value={draft.endDate} onChange={event => {
            setAutoEnd(false)
            set('endDate', event.target.value)
          }} required min={draft.startDate > endMinimum ? draft.startDate : endMinimum} max={latestDate} disabled={busy} /></Field>
        </div>
        <DeliveryShortcuts value={draft.endDate} earliest={draft.startDate} disabled={busy} onSelect={date => {
          setAutoEnd(false)
          set('endDate', date)
        }} />
        <Field label="状态"><select value={draft.status} onChange={event => { setStatusTouched(true); set('status', event.target.value as PlanItem['status']) }} disabled={busy}>
          {planStatuses.map(status => <option key={status} value={status}>{planStatusLabels[status]}</option>)}
        </select></Field>
        <Field label="备注"><textarea value={draft.notes} onChange={event => set('notes', event.target.value)} rows={3} disabled={busy} /></Field>
        <ErrorLine text={error} />
      </div>
      <div className="dialog-footer plan-editor-footer">
        {item.id && <button className="button plain plan-delete" type="button" disabled={busy} onClick={() => void remove()}>删除计划项</button>}
        <button className="button" type="button" disabled={busy} onClick={close}>取消</button>
        <button className="button primary" disabled={busy}>{busy ? '正在提交…' : '保存'}</button>
      </div>
    </form>
  </Dialog>
}
