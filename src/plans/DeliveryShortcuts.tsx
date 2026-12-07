import { deliveryDates, localPlanDate } from '../../shared/plans.ts'

export function DeliveryShortcuts({ value, earliest, disabled, onSelect }: {
  value?: string | null; earliest?: string; disabled?: boolean; onSelect: (date: string) => void
}) {
  const today = localPlanDate()
  const dates = deliveryDates(today)
  const options = [
    { label: '当日', date: dates.today, detail: '今日交付' },
    { label: '明日', date: dates.tomorrow, detail: '明日交付' },
    { label: '本周', date: dates.friday, detail: '本周五交付' },
    { label: '一周', date: dates.fifthWorkday, detail: '5 个工作日后交付' },
  ]
  return <div className="action-row" role="group" aria-label="交付日期快捷选项">
    {options.map(({ label, date, detail }) => <button key={label} type="button" className="button compact"
      title={`${detail} · ${date}`} disabled={disabled || date < today || (!!earliest && date < earliest)}
      aria-pressed={value === date} onClick={() => onSelect(date)}>{label}</button>)}
  </div>
}
