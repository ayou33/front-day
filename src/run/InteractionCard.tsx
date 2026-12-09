import { useId, useState } from 'react'
import { LoaderCircle, MessageSquare, Send, ShieldCheck } from 'lucide-react'
import type { Interaction } from '../../shared/contracts.ts'
import { DisclosureSummary, ErrorLine, Field } from '../components/ui.tsx'
import type { RecordData } from './run-text.ts'

const emptyReply = { choices: [] as string[], text: '', custom: false }

export function InteractionCard({ interaction, disabled, submitting, onAnswer }: {
  interaction: Interaction; disabled: boolean; submitting: boolean; onAnswer: (body: RecordData, onError: (error: string) => void) => void
}) {
  const group = useId()
  const [replies, setReplies] = useState<Record<string, typeof emptyReply>>({})
  const [form, setForm] = useState(interaction.defaultValue ?? '')
  const [error, setError] = useState('')
  const questions = interaction.questions ?? []
  const questionRequest = interaction.type === 'question'
  const Icon = interaction.type === 'approval' ? ShieldCheck : MessageSquare
  const answerEntries = questions.map(question => {
    const reply = replies[question.id] ?? emptyReply
    const values = question.freeText && (reply.custom || !question.choices.length)
      ? (reply.text.trim() ? [reply.text] : [])
      : reply.choices
    return [question.id, values] as const
  })
  const answered = answerEntries.filter(([, values]) => values.length > 0).length
  const canSend = !disabled && answered === questions.length
  const hasText = questions.some(question => question.freeText)
  const legacyRaw = interaction.type === 'approval' && !interaction.raw && /^[\[{]/.test(interaction.detail.trim())
  const raw = interaction.raw || (legacyRaw ? interaction.detail : '')

  function update(id: string, patch: Partial<typeof emptyReply>) {
    setReplies(current => ({ ...current, [id]: { ...(current[id] ?? emptyReply), ...patch } }))
  }

  function send(body: RecordData) {
    if (disabled) return
    setError('')
    onAnswer(body, setError)
  }

  return <form className={`interaction interaction--${interaction.type}`} aria-label={interaction.title} onSubmit={event => {
    event.preventDefault()
    if (questionRequest && canSend) send({ answers: Object.fromEntries(answerEntries) })
  }} onKeyDown={event => {
    if (!questionRequest || event.nativeEvent.isComposing || event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return
    event.preventDefault()
    if (canSend && !event.repeat) event.currentTarget.requestSubmit()
  }}>
    <div className="icon-heading"><Icon size={20} aria-hidden="true" /><h3>{interaction.title}</h3></div>
    <div className="interaction-body">
      {interaction.detail && !legacyRaw && <p className="interaction-description">{interaction.detail}</p>}
      {!!interaction.fields?.length && <dl className="approval-fields">{interaction.fields.map(({ label, value, code }) =>
        <div key={label}><dt>{label}</dt><dd className={code ? 'mono' : undefined}>{value}</dd></div>)}</dl>}
      {interaction.change && <details className="resource-detail">
        <DisclosureSummary>查看文件差异 · {interaction.change.beforeBytes.toLocaleString()} → {interaction.change.afterBytes.toLocaleString()} 字节</DisclosureSummary>
        <pre className="approval-diff">{interaction.change.preview}</pre>
      </details>}
      {raw && <details className="resource-detail"><DisclosureSummary>查看原始请求</DisclosureSummary><pre>{raw}</pre></details>}
      {interaction.type === 'form' && <Field label="JSON 回复"><textarea rows={5} className="mono" value={form} readOnly={disabled}
        onChange={event => setForm(event.target.value)} /></Field>}
      {questions.map((question, index) => {
        const reply = replies[question.id] ?? emptyReply
        const name = `${group}-${index}`
        const hasChoices = question.choices.length > 0
        const textLabel = hasChoices ? `${question.label} · 文字回复` : question.label
        return <fieldset className="question" key={question.id} disabled={disabled}>
          <legend>{question.label}</legend>
          {question.choices.map(choice => <label className="checkbox question-choice" key={choice.id}>
            <input type={question.multiple ? 'checkbox' : 'radio'} name={name}
              checked={!reply.custom && reply.choices.includes(choice.id)} onChange={event => {
                let choices = [choice.id]
                if (!reply.custom && question.multiple) choices = event.target.checked
                  ? [...reply.choices, choice.id] : reply.choices.filter(id => id !== choice.id)
                update(question.id, { choices, custom: false })
              }} /><span>{choice.label}</span>
          </label>)}
          {question.freeText && hasChoices && <label className="checkbox question-choice">
            <input type={question.multiple ? 'checkbox' : 'radio'} name={name} checked={reply.custom}
              onChange={event => update(question.id, { custom: event.target.checked })} /><span>{question.multiple ? '仅使用文字回复' : '使用文字回复'}</span>
          </label>}
          {question.freeText && (reply.custom || !hasChoices) && (question.secret
            ? <input type="password" aria-label={textLabel} autoComplete="off" placeholder="输入回复" value={reply.text}
                onChange={event => update(question.id, { text: event.target.value })} />
            : <textarea rows={3} aria-label={textLabel} placeholder="输入回复" value={reply.text}
                onChange={event => update(question.id, { text: event.target.value })} />)}
        </fieldset>
      })}
    </div>
    <ErrorLine text={error} />
    {questionRequest ? <div className="interaction-reply-actions">
      {questions.length > 1 && <span className="caption" role="status">已回答 {answered} / {questions.length}</span>}
      <div className="action-row">
        {hasText && <span className="caption reply-shortcut">Ctrl / ⌘ + Enter 发送</span>}
        <button type="submit" className="button primary" disabled={!canSend} aria-keyshortcuts="Control+Enter Meta+Enter">
          {submitting ? <LoaderCircle size={15} className="run-status-spinner" aria-hidden="true" /> : <Send size={15} aria-hidden="true" />}
          {submitting ? '发送中…' : '发送回复'}
        </button>
      </div>
    </div> : <div className="action-row interaction-actions">{interaction.choices?.map((choice, index) =>
      <button type="button" key={choice.id} disabled={disabled} className={`button ${index === 0 ? 'primary' : ''}`}
        onClick={() => send({ choice: choice.id, value: form })}>{choice.label}</button>)}</div>}
  </form>
}
