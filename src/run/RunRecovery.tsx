import { useEffect, useRef, useState } from 'react'
import { ArrowRight, FileDiff, FlaskConical, History } from 'lucide-react'
import { isApiExecutor, statusLabels } from '../../shared/contracts.ts'
import type { Run } from '../../shared/contracts.ts'
import { interruptedSession } from '../../shared/continuations.ts'
import { CopyButton } from '../components/CopyButton.tsx'
import { DisclosureSummary } from '../components/ui.tsx'
import { fileCheckIssue } from './run-summary.ts'

export function RunRecovery({ run, onResume, onInspect, busy, focus }: {
  run: Run; onResume?: () => void; onInspect: (stage: number, tab: 'files' | 'test') => void; busy: boolean; focus?: boolean
}) {
  const [manualCopy, setManualCopy] = useState('')
  const region = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!focus) return
    region.current?.scrollIntoView({ block: 'nearest' })
    region.current?.focus({ preventScroll: true })
  }, [focus])
  const stage = run.stages[run.stageIndex]
  const attempt = run.attempts[run.stageIndex]?.at(-1)
  const files = attempt?.fileChanges
  const source = interruptedSession(run)
  const drafts = run.recovery?.followups ?? []
  const unconfirmed = run.recovery?.unconfirmed ?? []
  const interrupted = run.status === 'interrupted'
  return <section ref={region} tabIndex={-1} className="run-recovery-card" aria-label="中断恢复">
    <header className="run-recovery-header">
      <span className="run-recovery-icon" aria-hidden="true"><History size={16} /></span>
      <div className="run-recovery-heading">
        <h3>{interrupted ? '恢复中断任务' : '上次中断保留的消息'}</h3>
        {interrupted && <p>{[stage?.name, attempt && `第 ${attempt.number} 次尝试`, run.recovery && `中断前状态 ${statusLabels[run.recovery.status]}`].filter(Boolean).join(' · ')}</p>}
      </div>
      {onResume && <button type="button" className="button compact primary run-recovery-resume" disabled={busy}
        onClick={onResume}>继续此任务<ArrowRight size={14} aria-hidden="true" /></button>}
      {interrupted && <div className="run-recovery-context">
        <p>{source && !isApiExecutor(source.engine) ? '可续接原会话或用交接开启新会话。' : '可用交接摘要开启新会话。'}</p>
        <div className="run-recovery-evidence">
          {files && files.coverage !== 'unavailable'
            ? <button type="button" onClick={() => onInspect(run.stageIndex, 'files')}><FileDiff size={14} aria-hidden="true" />{files.total} 项文件变更</button>
            : <span>{fileCheckIssue(files?.issue) ?? '文件改动尚未核对'}</span>}
          {attempt?.test && <button type="button" onClick={() => onInspect(run.stageIndex, 'test')}><FlaskConical size={14} aria-hidden="true" />测试退出码 {attempt.test.code ?? '未知'}</button>}
        </div>
      </div>}
    </header>
    {(!!drafts.length || !!unconfirmed.length) && <div className="run-recovery-messages">
      {!!drafts.length && <details>
        <DisclosureSummary>{drafts.length} 条未发送的补充消息</DisclosureSummary>
        <div className="run-recovery-message-body">{drafts.map(item => <div key={item.id} className="recovery-draft">
          <p>{item.text}</p>
          <CopyButton text={item.text} className="button compact" label="复制此条补充" onError={() => setManualCopy(item.id)}>复制</CopyButton>
          {manualCopy === item.id && <textarea className="mono" aria-label="手动复制此条补充" value={item.text} readOnly autoFocus onFocus={event => event.currentTarget.select()} />}
        </div>)}</div>
      </details>}
      {!!unconfirmed.length && <details>
        <DisclosureSummary>{unconfirmed.length} 条补充已开始发送，结果待确认</DisclosureSummary>
        <div className="run-recovery-message-body">
          <p className="caption">请先查看原会话，再决定是否补发。</p>
          {unconfirmed.map(item => <p key={item.id}>{item.text}</p>)}
        </div>
      </details>}
    </div>}
  </section>
}
