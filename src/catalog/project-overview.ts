import type { Iteration, Project } from '../../shared/contracts.ts'
import type { ScheduledTaskBrief } from '../../shared/plans.ts'
import type { TaskAttention } from '../../shared/task-review.ts'

export function landingProjectId(projects: Project[], requestedId: string) {
  if (requestedId) return requestedId
  const open = projects.filter(project => !project.archivedAt)
  return open.length === 1 ? open[0].id : ''
}

export function projectOverview(projects: Project[], iterations: Iteration[], tasks: ScheduledTaskBrief[],
  attention: Pick<TaskAttention, 'projectId'>[] = []) {
  const currentIterations = new Map<string, Iteration>()
  const deadlines = new Map<string, string>()
  const pending = new Map<string, number>()
  for (const iteration of iterations) {
    if (iteration.archivedAt) continue
    if (iteration.active) currentIterations.set(iteration.projectId, iteration)
    if (iteration.schedule && iteration.schedule.status !== 'done') {
      includeDeadline(iteration.projectId, iteration.schedule.endDate)
    }
  }
  for (const task of tasks) {
    if (task.status !== 'done') includeDeadline(task.projectId, task.endDate)
  }
  for (const item of attention) pending.set(item.projectId, (pending.get(item.projectId) ?? 0) + 1)

  function includeDeadline(projectId: string, date: string) {
    const earliest = deadlines.get(projectId)
    if (!earliest || date < earliest) deadlines.set(projectId, date)
  }

  return projects.filter(project => !project.archivedAt).map(project => ({
    project, iteration: currentIterations.get(project.id), deadline: deadlines.get(project.id), pending: pending.get(project.id) ?? 0,
  })).sort((a, b) => {
    if (a.deadline !== b.deadline) return !a.deadline ? 1 : !b.deadline ? -1 : a.deadline.localeCompare(b.deadline)
    return a.project.name.localeCompare(b.project.name, 'zh-CN')
  })
}
