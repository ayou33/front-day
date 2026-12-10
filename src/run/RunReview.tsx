import { useEffect, useRef, useState } from 'react'
import { ArrowRight, ClipboardCheck, Pencil } from 'lucide-react'
import type { Run } from '../../shared/contracts.ts'
import { goalImageTypes, goalImageUrl, maxGoalImageBytes } from '../../shared/goal-images.ts'
import { maxReviewNote, reviewImageId, reviewLabels, reviewStatuses } from '../../shared/task-review.ts'
import type { ReviewEvidence, ReviewItem, ReviewStatus } from '../../shared/task-review.ts'
import { request } from '../api.ts'
import { Dialog, EditForm, Field } from '../components/ui.tsx'
import { readImageContent } from '../tasks/task-goal.ts'

function screenshotUrl(run: Run, item: ReviewItem) {
  return `${goalImageUrl(run.id, reviewImageId(item.id))}?revision=${run.revision ?? 0}`
}

function ReviewEditor({ run, item, close, onSaved }: { run: Run; item: ReviewItem; close: () => void; onSaved: (run: Run) => void }) {
  const [revision] = useState(run.revision ?? 0)
  const [status, setStatus] = useState<ReviewStatus>(item.review?.status ?? 'pending')
  const [note, setNote] = useState(item.review?.note ?? '')
  const [screenshot, setScreenshot] = useState<File | null>()
  const [position, setPosition] = useState(item.review?.evidence ? `${item.review.evidence.stage}:${item.review.evidence.attempt}` : '')
  const [choice, setChoice] = useState(item.review?.evidence?.kind === 'files' ? `file:${item.review.evidence.path}` : item.review?.evidence?.kind ?? '')
  const attempts = run.stages.flatMap((stage, index) => run.attempts[index]?.flatMap(attempt => {
    const paths = attempt.fileChanges?.files.map(file => file.path) ?? attempt.acceptance?.files ?? []
    return attempt.test || paths.length ? [{ key: `${index}:${attempt.number}`, stage: index, name: stage.name, attempt, paths }] : []
  }) ?? [])
  const selected = attempts.find(attempt => attempt.key === position)
  const fileInput = useRef<HTMLInputElement>(null)

  async function save() {
    if (screenshot && (!goalImageTypes.some(type => type === screenshot.type) || screenshot.size > maxGoalImageBytes)) {
      throw new Error('请选择不超过 3 MB 的 PNG、JPEG 或 WebP 图片')
    }
    if (selected && !choice) throw new Error('请选择该次尝试的文件或测试结果')
    const evidence: ReviewEvidence | undefined = selected && choice
      ? { stage: selected.stage, attempt: selected.attempt.number, ...(choice === 'test' ? { kind: 'test' } : { kind: 'files', path: choice.slice(5) }) }
      : undefined
    const next = await request<Run>(`/runs/${encodeURIComponent(run.id)}/review/${encodeURIComponent(item.id)}`, 'POST', {
      revision, status, note, evidence, screenshot: screenshot ? await readImageContent(screenshot) : screenshot,
    })
    onSaved(next)
    close()
  }

  return <Dialog title="记录验收结果" note={item.text} onClose={close}>
    <EditForm onClose={close} onSubmit={save} submitLabel="保存验收">
      <Field label="验收结论"><select autoFocus value={status} onChange={event => setStatus(event.target.value as ReviewStatus)}>
        {reviewStatuses.map(status => <option key={status} value={status}>{reviewLabels[status]}</option>)}
      </select></Field>
      <Field label="验收备注（可选）"><textarea rows={3} maxLength={maxReviewNote} value={note} onChange={event => setNote(event.target.value)} /></Field>
      {attempts.length > 0 && <Field label="执行证据（可选）"><select value={position} onChange={event => { setPosition(event.target.value); setChoice('') }}>
        <option value="">选择阶段和尝试</option>
        {attempts.map(item => <option key={item.key} value={item.key}>{item.name} · 第 {item.attempt.number} 次</option>)}
      </select></Field>}
      {selected && <Field label="文件或测试结果"><select value={choice} onChange={event => setChoice(event.target.value)}>
        <option value="">请选择证据</option>
        {selected.attempt.test && <option value="test">测试结果 · 退出码 {selected.attempt.test.code ?? '未知'}</option>}
        {selected.paths.map(path => <option key={path} value={`file:${path}`}>{path}</option>)}
      </select></Field>}
      <div className="action-row">
        <input ref={fileInput} type="file" accept={goalImageTypes.join(',')} hidden onChange={event => {
          const file = event.currentTarget.files?.[0]
          if (file) setScreenshot(file)
          event.currentTarget.value = ''
        }} />
        <button type="button" className="button compact" onClick={() => fileInput.current?.click()}>选择验收截图</button>
        {screenshot && <span className="caption path">{screenshot.name}</span>}
        {screenshot === undefined && item.review?.screenshot && <a href={screenshotUrl(run, item)} target="_blank" rel="noreferrer">查看已保存截图</a>}
        {(screenshot || screenshot === undefined && item.review?.screenshot) && <button type="button" className="button compact"
          onClick={() => setScreenshot(null)}>移除截图</button>}
      </div>
    </EditForm>
  </Dialog>
}

export function RunReview({ run, focus, editable, followups, onSaved, onInspect, onContinue }: {
  run: Run; focus?: boolean; editable: boolean; followups?: Record<string, string>; onSaved: (run: Run) => void
  onInspect: (evidence: ReviewEvidence) => void; onContinue?: (item: ReviewItem) => void
}) {
  const [editing, setEditing] = useState<string>()
  const region = useRef<HTMLElement>(null)
  const items = run.reviewItems ?? []
  const item = items.find(item => item.id === editing)
  useEffect(() => {
    if (!focus || !region.current) return
    const card = region.current
    card.scrollIntoView({ block: 'nearest' })
    card.focus({ preventScroll: true })
  }, [focus])
  if (!items.length) return null
  const passed = items.filter(item => item.review?.status === 'passed').length
  return <section ref={region} tabIndex={-1} className="run-evidence-card task-review" aria-label="逐项验收">
    <header><h4><ClipboardCheck size={15} />逐项验收</h4><span className="run-evidence-value">{passed} / {items.length} 项通过</span></header>
    <ul className="run-evidence-list delivery-acceptance-list">
      {items.map(item => {
        const status = item.review?.status ?? 'pending'
        const evidence = item.review?.evidence
        return <li key={item.id}>
          <div className="delivery-acceptance-heading">
            <strong>{item.text}</strong><span className={`review-status review-status--${status}`}>{reviewLabels[status]}</span>
          </div>
          {item.review?.note && <p className="run-evidence-detail delivery-summary-output">{item.review.note}</p>}
          <div className="action-row">
            {evidence && <button type="button" className="run-evidence-action" onClick={() => onInspect(evidence)}>
              {evidence.kind === 'files' ? evidence.path : '查看关联测试'}<ArrowRight size={13} />
            </button>}
            {item.review?.screenshot && <a className="run-evidence-action" href={screenshotUrl(run, item)}
              target="_blank" rel="noreferrer">查看截图<ArrowRight size={13} /></a>}
            {editable && <button type="button" className="run-evidence-action" onClick={() => setEditing(item.id)}><Pencil size={13} />记录验收</button>}
            {followups?.[item.id]
              ? <a className="run-evidence-action" href={`#/runs/${encodeURIComponent(followups[item.id])}`}>查看续改<ArrowRight size={13} /></a>
              : status === 'failed' && onContinue && <button type="button" className="button compact" onClick={() => onContinue(item)}>续改此项</button>}
          </div>
        </li>
      })}
    </ul>
    {editable && item && <ReviewEditor key={item.id} run={run} item={item} onSaved={onSaved} close={() => setEditing(undefined)} />}
  </section>
}
