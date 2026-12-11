import type { PlanDates } from '../../shared/plans.ts'
import { Field } from '../components/ui.tsx'
import { DeliveryShortcuts } from './DeliveryShortcuts.tsx'
import { earliestDate, latestDate } from './plan-calendar.ts'

export function PlanDateFields({ startDate, endDate, endLabel = '结束日期', disabled, onStartChange, onEndChange }: PlanDates & {
  endLabel?: string; disabled?: boolean; onStartChange: (date: string) => void; onEndChange: (date: string) => void
}) {
  return <>
    <div className="form-columns">
      <Field label="开始日期"><input type="date" value={startDate} onChange={event => onStartChange(event.target.value)}
        required min={earliestDate} max={latestDate} disabled={disabled} /></Field>
      <Field label={endLabel}><input type="date" value={endDate} onChange={event => onEndChange(event.target.value)}
        required min={startDate || earliestDate} max={latestDate} disabled={disabled} /></Field>
    </div>
    <DeliveryShortcuts value={endDate} earliest={startDate} disabled={disabled} onSelect={onEndChange} />
  </>
}
