import { useEffect, useId, useRef, useState } from 'react'
import { ListEnd, Send } from 'lucide-react'
import { runFollowupMaxLength } from '../../shared/contracts.ts'
import type { QueuedRunFollowup, RunFollowupDelivery } from '../../shared/contracts.ts'
import { RunBorderRibbon } from './RunBorderRibbon.tsx'

export function GuidanceComposer({ currentUnavailable, nextAvailable, waitingForGate, available, disabled, running, submitting, queuedFollowups, onSend, onRevoke }: {
  currentUnavailable?: string
  nextAvailable: boolean
  waitingForGate: boolean
  available: boolean
  disabled: boolean
  running: boolean
  submitting: boolean
  queuedFollowups?: QueuedRunFollowup[]
  onSend: (text: string, delivery: RunFollowupDelivery, onError: (error: string) => void) => Promise<boolean>
  onRevoke: (id: string, onError: (error: string) => void) => Promise<boolean>
}) {
  const [{ draft, revoked }, setDrafts] = useState<{ draft: string; revoked: QueuedRunFollowup[] }>({ draft: '', revoked: [] })
  const [error, setError] = useState('')
  const [receipt, setReceipt] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const tooltipId = useId()
  const text = draft.trim()
  const canSubmit = !disabled && !submitting && !!text
  const canSendCurrent = canSubmit && !currentUnavailable
  const canSendNext = canSubmit && nextAvailable
  const hint = !currentUnavailable ? '引导当前执行，回车追加到当前轮'
    : nextAvailable ? '输入指令后可提交到下一轮' : '输入引导指令'
  const actions = [
    { value: 'next', label: '下一轮处理', Icon: ListEnd, enabled: canSendNext,
      detail: !nextAvailable ? 'Agent 开始或继续执行后可提交到下一轮' : waitingForGate ? '在当前阶段开启新一轮' : undefined },
    { value: 'current', label: '追加到当前会话', Icon: Send, enabled: canSendCurrent,
      detail: currentUnavailable ?? '回车追加到当前轮', shortcut: 'Enter' },
  ]

  useEffect(() => {
    if (!input.current || submitting) return
    input.current.setCustomValidity(error)
    if (error) input.current.reportValidity()
  }, [error, submitting])

  if (!available && !submitting && !text && !error && !receipt && !queuedFollowups?.length && !revoked.length) return null

  return <>
    {(!!queuedFollowups?.length || !!revoked.length) && <section className="run-followup-queue" aria-label="下一轮消息">
      {queuedFollowups?.map(item => <div className="run-followup-row" key={item.id}>
        <span>等待下一轮</span><p>{item.text}</p>
        <button className="button compact plain" type="button" disabled={disabled} onClick={async () => {
          setError('')
          if (!await onRevoke(item.id, setError)) return
          setDrafts(current => current.draft.trim()
            ? { ...current, revoked: [...current.revoked, item] }
            : { ...current, draft: item.text })
          setReceipt('已撤销下一轮消息')
        }}>撤销</button>
      </div>)}
      {revoked.map(item => <div className="run-followup-row" key={item.id}>
        <span>已撤销</span><p>{item.text}</p>
        <button className="button compact plain" type="button" disabled={submitting} onClick={() => {
          setDrafts(current => {
            const remaining = current.revoked.filter(saved => saved.id !== item.id)
            if (current.draft.trim()) remaining.push({ ...item, text: current.draft })
            return { draft: item.text, revoked: remaining }
          })
          setError('')
          input.current?.focus()
        }}>恢复为草稿</button>
      </div>)}
    </section>}
    <form className="run-guidance" aria-label="引导当前执行" noValidate onSubmit={async event => {
      event.preventDefault()
      const submitter = (event.nativeEvent as SubmitEvent).submitter
      const delivery = submitter instanceof HTMLButtonElement && submitter.value === 'next' ? 'next' : 'current'
      if (!(delivery === 'next' ? canSendNext : canSendCurrent)) return
      setError('')
      setReceipt('')
      if (await onSend(text, delivery, setError)) {
        setDrafts(current => ({ ...current, draft: '' }))
        setReceipt(delivery === 'current' ? '已追加到当前轮' : '已提交到下一轮')
      }
    }}>
      {running && <RunBorderRibbon />}
      <input ref={input} type="text" aria-label="引导当前执行" aria-invalid={!!error} aria-busy={submitting}
        autoComplete="off" enterKeyHint="send" maxLength={runFollowupMaxLength} readOnly={submitting} value={draft}
        placeholder={receipt || hint} title={error || receipt || hint} onChange={event => {
          const value = event.target.value
          setDrafts(current => ({ ...current, draft: value }))
          setError('')
          setReceipt('')
        }} onKeyDown={event => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
          event.preventDefault()
          if (canSendCurrent && !event.repeat) event.currentTarget.form?.requestSubmit()
        }} />
      {actions.map(({ value, label, Icon, enabled, detail, shortcut }) => <span className="run-guidance-control" key={value}>
        <button type="submit" value={value} className="run-guidance-action" disabled={!enabled} aria-label={label}
          aria-describedby={`${tooltipId}-${value}`} aria-keyshortcuts={shortcut}><Icon size={17} aria-hidden="true" /></button>
        <span id={`${tooltipId}-${value}`} className="run-guidance-tooltip" role="tooltip">
          {label}{detail && <small>{detail}</small>}
        </span>
      </span>)}
    </form>
  </>
}
