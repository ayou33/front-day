export const planStatuses = ['planned', 'in-progress', 'done'] as const
export type PlanStatus = (typeof planStatuses)[number]
export const planStatusLabels = { planned: '未开始', 'in-progress': '进行中', done: '已完成' }
export const planMarkStyles = ['border', 'fill'] as const
export const planMarkLabelMax = 24
export const planPostponementNoteMax = 2000

export type PlanDates = { startDate: string; endDate: string }
export type PlanSchedule = PlanDates & { status: PlanStatus; notes?: string; postponementNote?: string }
export type ScheduledTaskBrief = Pick<PlanSchedule, 'endDate' | 'status'> & { projectId: string }
export type PlanScheduleChange = Partial<PlanSchedule & { name: string }>
export type TaskPlanSnapshot = PlanDates & Partial<Omit<PlanSchedule, keyof PlanDates>>

type PlanOrder = { name: string; endDate: string; order?: number; calendarOrder?: number }
export const byPlanOrder = (a: PlanOrder, b: PlanOrder) => (a.calendarOrder ?? 0) - (b.calendarOrder ?? 0)
  || (a.order ?? 0) - (b.order ?? 0)
  || b.endDate.localeCompare(a.endDate) || a.name.localeCompare(b.name)

export function planDatesOverlap(item: PlanDates, range: PlanDates) {
  return item.startDate <= range.endDate && item.endDate >= range.startDate
}

export function scheduledPlanStatus(task: { plan?: { status?: PlanStatus }; complete: boolean; status: string }): PlanStatus {
  return task.plan?.status ?? (task.complete ? 'done' : task.status === 'saved' || task.status === 'queued' ? 'planned' : 'in-progress')
}

export function deliveryDates(today: string) {
  const date = new Date(`${today}T00:00:00Z`)
  const day = () => date.toISOString().slice(0, 10)
  date.setUTCDate(date.getUTCDate() + 4 - (date.getUTCDay() + 6) % 7)
  const friday = day()
  date.setTime(Date.parse(`${today}T00:00:00Z`))
  date.setUTCDate(date.getUTCDate() + 1)
  const tomorrow = day()
  let remaining = 5
  while (remaining) {
    const weekday = date.getUTCDay()
    if (weekday !== 0 && weekday !== 6) remaining--
    if (remaining) date.setUTCDate(date.getUTCDate() + 1)
  }
  return { today, tomorrow, friday, fifthWorkday: day() }
}

export const planReportPresets = ['week', 'previous-week', 'month', 'custom'] as const
export type PlanReportPreset = (typeof planReportPresets)[number]

export function planReportDates(preset: Exclude<PlanReportPreset, 'custom'>, today: string, month: string): PlanDates {
  const date = new Date(`${preset === 'month' ? `${month}-01` : today}T00:00:00Z`)
  const day = () => date.toISOString().slice(0, 10)
  if (preset === 'month') {
    date.setUTCMonth(date.getUTCMonth() + 1, 0)
    return { startDate: `${month}-01`, endDate: day() }
  }
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7)
  if (preset === 'week') return { startDate: day(), endDate: today }
  date.setUTCDate(date.getUTCDate() - 7)
  const startDate = day()
  date.setUTCDate(date.getUTCDate() + 6)
  return { startDate, endDate: day() }
}

export const planReportFields = ['range', 'plans', 'completed', 'ongoing', 'next', 'summary'] as const
export const planWorkbookMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
export const maxPlanWorkbookBytes = 1_000_000
export type PlanReport = { markdown: string; filename: string; warning?: string }
  & ({ format: 'xlsx'; workbook: string } | { format: 'markdown' })

export function localPlanDate(date = new Date()) {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${String(date.getFullYear()).padStart(4, '0')}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function planDateError(dates: PlanDates) {
  return dates.endDate < dates.startDate ? '结束日期不能早于开始日期' : ''
}

export function taskPlanDates(startDate: string | null | undefined, dueDate: string): PlanDates {
  return { startDate: startDate ?? dueDate, endDate: dueDate }
}

export function taskPlanSnapshot(run: { dueDate?: string; taskPlan?: Partial<Omit<PlanSchedule, 'endDate'>> }): TaskPlanSnapshot | null {
  if (!run.dueDate) return null
  const { startDate, status, notes, postponementNote } = run.taskPlan ?? {}
  return { ...taskPlanDates(startDate, run.dueDate), status, notes, postponementNote }
}

/** 只有进行中的计划在结束日期过去后才算逾期；未开始计划不进入逾期状态。 */
export function isPlanOverdue(item: { status: PlanStatus; endDate: string }, today: string) {
  return item.status === 'in-progress' && item.endDate < today
}

/** 开始按钮的互斥规则：已开始或已完成不能再开始。 */
export function planStartBlockedReason(item: { status: PlanStatus }) {
  if (item.status === 'done') return '计划已完成'
  if (item.status === 'in-progress') return '计划已开始'
  return ''
}

export function planCompleteBlockedReason(item: { status: PlanStatus }) {
  if (item.status === 'done') return '计划已完成'
  if (item.status === 'planned') return '计划未开始'
  return ''
}
