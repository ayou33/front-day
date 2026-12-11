import type { Iteration, Project } from '../../shared/contracts.ts'
import { isPlanOverdue } from '../../shared/plans.ts'
import type { PlanSchedule, ScheduledTaskBrief } from '../../shared/plans.ts'
import type { TaskAttention } from '../../shared/task-review.ts'

export function landingProjectId(projects: Project[], requestedId: string) {
  if (requestedId) return requestedId
  const open = projects.filter(project => !project.archivedAt)
  return open.length === 1 ? open[0].id : ''
}

export function projectOverview(projects: Project[], iterations: Iteration[], tasks: ScheduledTaskBrief[],
  attention: Pick<TaskAttention, 'projectId'>[] = []) {
  const currentIterations = new Map<string, Iteration>()
  const deadlines = new Map<string, Pick<PlanSchedule, 'endDate' | 'status'>>()
  const pending = new Map<string, number>()
  for (const iteration of iterations) {
    if (iteration.archivedAt) continue
    if (iteration.active) currentIterations.set(iteration.projectId, iteration)
    if (iteration.schedule && iteration.schedule.status !== 'done') {
      const { endDate, status } = iteration.schedule
      includeDeadline(iteration.projectId, endDate, status)
    }
  }
  for (const task of tasks) {
    if (task.status !== 'done') includeDeadline(task.projectId, task.endDate, task.status)
  }
  for (const item of attention) pending.set(item.projectId, (pending.get(item.projectId) ?? 0) + 1)

  function includeDeadline(projectId: string, endDate: string, status: PlanSchedule['status']) {
    const earliest = deadlines.get(projectId)
    if (!earliest || endDate < earliest.endDate || (endDate === earliest.endDate && status === 'in-progress')) {
      deadlines.set(projectId, { endDate, status })
    }
  }

  return projects.filter(project => !project.archivedAt).map(project => ({
    project, iteration: currentIterations.get(project.id), deadline: deadlines.get(project.id), pending: pending.get(project.id) ?? 0,
  })).sort((a, b) => {
    const aDate = a.deadline?.endDate
    const bDate = b.deadline?.endDate
    if (aDate !== bDate) return !aDate ? 1 : !bDate ? -1 : aDate.localeCompare(bDate)
    return a.project.name.localeCompare(b.project.name, 'zh-CN')
  })
}

export function projectDeadlineLabel(deadline: Pick<PlanSchedule, 'endDate' | 'status'>, today: string) {
  if (deadline.status === 'done') return { label: '已完成', priority: 'done' }
  const days = (Date.parse(deadline.endDate) - Date.parse(today)) / 86_400_000
  if (isPlanOverdue(deadline, today)) return { label: `逾期+${-days}`, priority: 'overdue' }
  if (days === 0) return { label: '今日', priority: 'today' }
  if (days === 1) return { label: '明日', priority: 'tomorrow' }
  return { label: deadline.endDate, priority: 'date' }
}
