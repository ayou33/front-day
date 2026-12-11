import type { ConfigKind, Entity, Run, RunRecord } from '../shared/contracts.ts'
import type { PlanDates, PlanScheduleChange, TaskPlanSnapshot } from '../shared/plans.ts'

export async function request<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method, signal, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error || `请求失败（${response.status}）`)
  return result as T
}

export function read<T>(path: string, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(30_000)
  return request<T>(path, 'GET', undefined, signal ? AbortSignal.any([signal, timeout]) : timeout)
}

export function saveConfig<K extends ConfigKind>(kind: K, value: Entity<K>) {
  return request<Entity<K>>(`/config/${kind}${value.id ? `/${encodeURIComponent(value.id)}` : ''}`, value.id ? 'PUT' : 'POST', value)
}

export function runAction(id: string, action: string, body: unknown = {}) {
  return request<RunRecord>(`/runs/${encodeURIComponent(id)}/${action}`, 'POST', body)
}

export function updateTaskSchedule(id: string, changes: PlanScheduleChange, expectedSchedule?: TaskPlanSnapshot) {
  return request<Run>(`/plans/tasks/${encodeURIComponent(id)}`, 'PATCH', { ...changes, expectedSchedule })
}

export function createTaskSchedule(id: string, projectId: string, dates: PlanDates) {
  return request<Run>(`/plans/tasks/${encodeURIComponent(id)}`, 'POST', { projectId, ...dates })
}

export function removeTaskSchedule(id: string, expectedSchedule: TaskPlanSnapshot) {
  return request<Run>(`/plans/tasks/${encodeURIComponent(id)}`, 'DELETE', expectedSchedule)
}
