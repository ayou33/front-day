import type { ReactNode } from 'react'
import type { PlanDates } from '../../shared/plans.ts'

export function ScheduleDates({ startDate, endDate, children }: PlanDates & { children?: ReactNode }) {
  return <div className="schedule-dates">
    <span className="caption">排期</span>
    <span><time dateTime={startDate}>{startDate}</time>{startDate !== endDate && <>
      {' 至 '}<time dateTime={endDate}>{endDate}</time>
    </>}</span>
    {children}
  </div>
}
