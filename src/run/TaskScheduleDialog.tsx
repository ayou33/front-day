import { useState } from 'react'
import type { PlanDates } from '../../shared/plans.ts'
import { planDateError } from '../../shared/plans.ts'
import { Dialog, EditForm } from '../components/ui.tsx'
import { PlanDateFields } from '../plans/PlanDateFields.tsx'

export function TaskScheduleDialog({ dates, close, save }: {
  dates: PlanDates; close: () => void; save: (changes: Partial<PlanDates>) => Promise<void>
}) {
  const [draft, setDraft] = useState(dates)
  const [saving, setSaving] = useState(false)
  const dismiss = () => { if (!saving) close() }
  return <Dialog title="编辑排期" onClose={dismiss}>
    <EditForm submitLabel="保存" onClose={dismiss} onSubmit={async () => {
      const error = planDateError(draft)
      if (error) throw new Error(error)
      setSaving(true)
      try {
        await save({
          ...(draft.startDate !== dates.startDate && { startDate: draft.startDate }),
          ...(draft.endDate !== dates.endDate && { endDate: draft.endDate }),
        })
        close()
      } finally {
        setSaving(false)
      }
    }}>
      <PlanDateFields {...draft} endLabel="交付日期" disabled={saving}
        onStartChange={startDate => setDraft(current => ({ ...current, startDate }))}
        onEndChange={endDate => setDraft(current => ({ ...current, endDate }))} />
    </EditForm>
  </Dialog>
}
