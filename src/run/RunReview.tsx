import { useEffect, useRef, useState } from 'react'
import { ArrowRight, ClipboardCheck, Pencil } from 'lucide-react'
import type { Run } from '../../shared/contracts.ts'
import { goalImageTypes, goalImageUrl, maxGoalImageBytes } from '../../shared/goal-images.ts'
import { deliveryLabel, deliveryPath, maxReviewNote, reviewImageId, reviewLabels, reviewStatuses } from '../../shared/task-review.ts'
import type { ReviewEvidence, ReviewItem, ReviewStatus, TaskDelivery } from '../../shared/task-review.ts'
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

export function DeliverySummary({ delivery, runId }: { delivery: TaskDelivery; runId: string }) {
  return <section className="run-evidence-card task-review" aria-label="任务链交付">
    <header><h4><ClipboardCheck size={15} />任务链交付</h4><span className="run-evidence-value">{deliveryLabel(delivery)}</span></header>
    {!!delivery.items.length && <ul className="run-evidence-list delivery-acceptance-list">
      {delivery.items.map(item => {
        const status = item.review?.status ?? 'pending'
        const label = item.runStatus === 'failed' ? '续改失败' : item.runStatus === 'interrupted' ? '续改中断'
          : item.runStatus !== 'succeeded' && item.runId !== delivery.rootId ? '等待续改结束' : reviewLabels[status]
        return <li key={item.id}>
          <div className="delivery-acceptance-heading">
            <strong>{item.text}</strong><span className={`review-status review-status--${status}`}>{label}</span>
          </div>
          <div className="action-row">
            {item.runId !== runId && <a className="run-evidence-action" href={deliveryPath(item.runId, item.id)}>查看复验轮次<ArrowRight size={13} /></a>}
            {item.review?.evidence && <a className="run-evidence-action" href={deliveryPath(item.runId, item.id, item.review.evidence)}>
              {item.review.evidence.kind === 'test' ? '查看关联测试' : item.review.evidence.path}<ArrowRight size={13} />
            </a>}
            {item.review?.screenshot && <a className="run-evidence-action" href={goalImageUrl(item.runId, reviewImageId(item.id))}
              target="_blank" rel="noreferrer">查看验收截图<ArrowRight size={13} /></a>}
          </div>
        </li>
      })}
    </ul>}
    {!!delivery.blockers.length && <ul className="run-evidence-list delivery-acceptance-list">
      {delivery.blockers.map(blocker => <li key={`${blocker.runId}:${blocker.stage}`}>
        <strong>{blocker.name} · 阶段验证需核对</strong>
        <p className="run-evidence-detail">{blocker.message}</p>
        <a className="run-evidence-action" href={deliveryPath(blocker.runId, undefined, blocker)}>查看阶段记录<ArrowRight size={13} /></a>
      </li>)}
    </ul>}
  </section>
}

export function RunReview({ run, focus, reviewItemId, editable, followups, onSaved, onInspect, onContinue }: {
  run: Run; focus?: boolean; reviewItemId?: string; editable: boolean; followups?: Record<string, string>; onSaved: (run: Run) => void
  onInspect: (evidence: ReviewEvidence) => void; onContinue?: (item: ReviewItem) => void
}) {
  const [editing, setEditing] = useState<string>()
  const region = useRef<HTMLElement>(null)
  const items = run.reviewItems ?? []
  const item = items.find(item => item.id === editing)
  useEffect(() => {
    if (!focus || !region.current) return
    const card = Array.from(region.current.querySelectorAll<HTMLElement>('[data-review-item]'))
      .find(element => element.dataset.reviewItem === reviewItemId) ?? region.current
    card.scrollIntoView({ block: 'nearest' })
    card.focus({ preventScroll: true })
  }, [focus, reviewItemId])
  if (!items.length) return null
  const passed = items.filter(item => item.review?.status === 'passed').length
  return <section ref={region} tabIndex={-1} className="run-evidence-card task-review" aria-label="逐项验收">
    <header><h4><ClipboardCheck size={15} />本轮逐项验收</h4><span className="run-evidence-value">{passed} / {items.length} 项通过</span></header>
    <ul className="run-evidence-list delivery-acceptance-list">
      {items.map(item => {
        const status = item.review?.status ?? 'pending'
        const evidence = item.review?.evidence
        return <li key={item.id} tabIndex={-1} data-review-item={item.id}>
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
            {editable && !followups?.[item.id] && <button type="button" className="run-evidence-action" onClick={() => setEditing(item.id)}><Pencil size={13} />记录验收</button>}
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
