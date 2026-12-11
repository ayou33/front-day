import { useState } from 'react'
import type { PlanDates } from '../../shared/plans.ts'
import { planDateError } from '../../shared/plans.ts'
import { Dialog, EditForm } from '../components/ui.tsx'
import { PlanDateFields } from '../plans/PlanDateFields.tsx'

export function TaskScheduleDialog({ dates, close, save, remove }: {
  dates: PlanDates | null; close: () => void; save: (draft: PlanDates) => Promise<void>; remove?: () => Promise<void>
}) {
  const [draft, setDraft] = useState<PlanDates>(dates ?? { startDate: '', endDate: '' })
  const [saving, setSaving] = useState(false)
  const dismiss = () => { if (!saving) close() }
  async function apply(change: () => Promise<void>) {
    setSaving(true)
    try {
      await change()
      close()
    } finally {
      setSaving(false)
    }
  }

  return <Dialog title={dates ? '编辑排期' : '设置排期'} onClose={dismiss}>
    <EditForm submitLabel="保存" onClose={dismiss} saveLabel="移除排期" onSave={remove && (async () => {
      if (window.confirm('移除排期？交付日期、排期状态、备注和延期说明会清除。任务及执行、验收记录会保留。')) await apply(remove)
    })} onSubmit={async () => {
      const error = planDateError(draft)
      if (error) throw new Error(error)
      await apply(() => save(draft))
    }}>
      <PlanDateFields {...draft} endLabel="交付日期" disabled={saving}
        onStartChange={startDate => setDraft(current => ({ ...current, startDate }))}
        onEndChange={endDate => setDraft(current => ({
          startDate: dates ? current.startDate : current.startDate || endDate,
          endDate,
        }))} />
    </EditForm>
  </Dialog>
}
