import { useEffect, useRef, useState } from 'react'
import { Send } from 'lucide-react'
import { runFollowupMaxLength } from '../../shared/contracts.ts'
import type { RunFollowupDelivery } from '../../shared/contracts.ts'

export function GuidanceComposer({ currentUnavailable, nextAvailable, waitingForGate, available, disabled, submitting, onSend }: {
  currentUnavailable?: string
  nextAvailable: boolean
  waitingForGate: boolean
  available: boolean
  disabled: boolean
  submitting: boolean
  onSend: (text: string, delivery: RunFollowupDelivery, onError: (error: string) => void) => Promise<boolean>
}) {
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [delivery, setDelivery] = useState<RunFollowupDelivery>('current')
  const [receipt, setReceipt] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const text = draft.trim()
  const canSubmit = !disabled && !!text
  const unavailable = delivery === 'current' ? currentUnavailable
    : nextAvailable ? undefined : 'Agent 开始或继续执行后可发送。'
  const hint = unavailable ?? (delivery === 'current' ? '引导当前执行，回车追加到当前轮'
    : waitingForGate ? '输入引导指令，回车在当前阶段开启新一轮' : '输入引导指令，回车提交到下一轮')

  useEffect(() => {
    if (!input.current || submitting) return
    input.current.setCustomValidity(error)
    if (error) input.current.reportValidity()
  }, [error, submitting])

  if (!available && !submitting && !text && !error && !receipt) return null

  return <form className="run-guidance" aria-label="引导当前执行" noValidate onSubmit={async event => {
    event.preventDefault()
    if (!canSubmit) return
    if (unavailable) {
      if (error === unavailable) input.current?.reportValidity()
      else setError(unavailable)
      return
    }
    setError('')
    setReceipt('')
    if (await onSend(text, delivery, setError)) {
      setDraft('')
      setReceipt(delivery === 'current' ? '已追加到当前轮' : '已提交到下一轮')
    }
  }}>
    <select aria-label="发送方式" value={delivery} disabled={submitting} onChange={event => {
      setDelivery(event.target.value === 'next' ? 'next' : 'current')
      setError('')
      setReceipt('')
    }}><option value="current">仅追加到当前轮</option><option value="next">下一轮处理</option></select>
    <input ref={input} type="text" aria-label="引导当前执行" aria-invalid={!!error} aria-busy={submitting}
      autoComplete="off" enterKeyHint="send" maxLength={runFollowupMaxLength} readOnly={submitting} value={draft}
      placeholder={receipt || hint} title={error || receipt || hint} onChange={event => {
        setDraft(event.target.value)
        setError('')
        setReceipt('')
      }} onKeyDown={event => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
        event.preventDefault()
        if (canSubmit && !event.repeat) event.currentTarget.form?.requestSubmit()
      }} />
    {(text || submitting) && <button type="submit" className="button primary" disabled={!canSubmit}
      aria-label={submitting ? '正在提交' : '发送引导指令'} title={submitting ? '正在提交' : '发送引导指令'} aria-keyshortcuts="Enter">
      <Send size={15} aria-hidden="true" />
    </button>}
  </form>
}
