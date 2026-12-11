import { AlertTriangle, Check, CircleDashed, LoaderCircle } from 'lucide-react'
import type { PlanStatus } from '../../shared/plans.ts'

const icons = { planned: CircleDashed, 'in-progress': LoaderCircle, done: Check, overdue: AlertTriangle }

export function PlanStatusIcon({ status, calendarEvent = false }: { status: PlanStatus | 'overdue'; calendarEvent?: boolean }) {
  const Icon = icons[status]
  return <Icon className={`plan-status-icon${calendarEvent ? ' plan-event-icon' : ' plan-status-icon--standalone'}`}
    data-plan-status={status} size={12} aria-hidden="true" />
}
