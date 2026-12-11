import { statusLabels } from '../../shared/contracts.ts'
import type { RunStatus } from '../../shared/contracts.ts'
import { planStatusLabels } from '../../shared/plans.ts'
import type { PlanStatus } from '../../shared/plans.ts'
import { PlanStatusIcon } from '../components/PlanStatusIcon.tsx'
import { Status } from '../components/ui.tsx'

export const executionStatusLabels: Record<RunStatus, string> = {
  ...statusLabels, saved: '尚未执行', succeeded: '执行成功', failed: '执行失败',
}

export function TaskScheduleStatus({ status }: { status?: PlanStatus }) {
  if (!status) return <>未排期</>
  return <span className="task-schedule-status"><PlanStatusIcon status={status} />{planStatusLabels[status]}</span>
}

export function LatestExecutionStatus({ status, showLabel = false }: { status: RunStatus; showLabel?: boolean }) {
  const value = <Status status={status} label={executionStatusLabels[status]} />
  return showLabel ? <span className="latest-execution-status"><span className="caption">最近执行</span>{value}</span> : value
}
