import { useEffect, useState } from 'react'
import { ChevronDown, ChevronUp, Crosshair, GitFork, MessageSquare } from 'lucide-react'
import { executionStatusLabels } from '../../shared/contracts.ts'
import type { Conversation, ConversationBranch, ConversationTurn } from '../../shared/contracts.ts'
import { RichTextContent } from '../rich-text/RichTextContent.tsx'
import { taskGoalValue } from '../tasks/task-goal.ts'
import { dateTime, Empty, ErrorLine, message, Status } from '../components/ui.tsx'
import { read } from '../api.ts'
import { AgentResult, MessageText } from './Transcript.tsx'
import { turnTitle } from './turn-title.ts'

export function turnLink(turn: ConversationTurn, execution?: string) {
  return `#/runs/${encodeURIComponent(turn.runId)}?turn=${encodeURIComponent(turn.id)}${execution ? `&execution=${execution}` : ''}`
}

function recordsLink(id: string) {
  return `#/runs/${encodeURIComponent(id)}?records=1`
}

export function branchPath(conversation: Conversation, branch: ConversationBranch): ConversationTurn[] {
  if (branch.source?.kind !== 'fork') return branch.turns
  const parent = conversation.branches.find(item => item.id === branch.source?.branchId)
  if (!parent) return branch.turns
  const previous = branchPath(conversation, parent)
  const index = previous.findIndex(turn => turn.id === branch.source?.turnId)
  return index < 0 ? branch.turns : [...previous.slice(0, index + 1), ...branch.turns]
}

function BranchSelector({ conversation, branch }: { conversation: Conversation; branch: ConversationBranch }) {
  return <label className="conversation-branch-select"><GitFork size={15} /><span>查看分支</span>
    <select aria-label="查看分支" value={branch.id} onChange={event => {
      const next = conversation.branches.find(item => item.id === event.target.value)
      if (next) window.location.hash = recordsLink(next.latestRunId)
    }}>{conversation.branches.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select>
  </label>
}

function TurnDetails({ turn }: { turn: ConversationTurn }) {
  const [loaded, setLoaded] = useState<ConversationTurn>()
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const { id, runId, end, status, detailsPending } = turn
  useEffect(() => {
    if (!detailsPending) return
    const controller = new AbortController()
    read<ConversationTurn>(`/runs/${encodeURIComponent(runId)}/conversation-turn?turn=${encodeURIComponent(id)}`, controller.signal)
      .then(value => { if (!controller.signal.aborted) setLoaded(value) })
      .catch(error => { if (!controller.signal.aborted) setError(message(error)) })
    return () => controller.abort()
  }, [runId, id, end, status, detailsPending, retry])
  const detail = detailsPending ? loaded : turn
  return <>
    <section><h4>目标</h4>{detail?.goalImages?.length
      ? <RichTextContent value={taskGoalValue({ id: runId, goal: detail.input, goalImages: detail.goalImages })} />
      : <MessageText text={detail?.input ?? turn.input} />}</section>
    {detail?.reply && <section><h4>结果</h4><AgentResult text={detail.reply} handoff={detail.handoff} /></section>}
    {error ? <><ErrorLine text={error} /><button type="button" className="button compact" onClick={() => { setError(''); setRetry(value => value + 1) }}>重新加载本轮</button></>
      : !detail && <p className="caption" role="status">正在加载本轮详情…</p>}
  </>
}

export function ExecutionRecords({ conversation, branch, turns, activeTurnId, focus }: {
  conversation: Conversation; branch: ConversationBranch; turns: ConversationTurn[]; activeTurnId?: string; focus?: string
}) {
  const [expansion, setExpansion] = useState<{ activeTurnId?: string; overrides: Record<string, boolean> }>()
  const sourceBranch = conversation.branches.find(item => item.id === branch.source?.branchId)
  const sourcePath = sourceBranch ? branchPath(conversation, sourceBranch) : []
  const sourceIndex = sourcePath.findIndex(turn => turn.id === branch.source?.turnId)
  const sourceTurn = sourcePath[sourceIndex]
  const focused = turns.some(turn => turn.id === focus) ? focus : undefined
  useEffect(() => {
    setExpansion(current => current?.activeTurnId === activeTurnId ? current : undefined)
  }, [activeTurnId])
  useEffect(() => {
    if (focused) document.getElementById(`conversation-turn-${focused}`)?.scrollIntoView({ block: 'nearest' })
  }, [focused, branch.id])
  return <section className="execution-records" aria-label="执行轮次">
    {conversation.branches.length > 1 && <div className="conversation-branch-bar">
      <BranchSelector conversation={conversation} branch={branch} />
    </div>}
    <div className="execution-records-body">
      {branch.source && sourceBranch && <p className="conversation-origin">
        {branch.source.kind === 'fork' ? '创建于' : branch.source.kind === 'handoff' ? '通过交接摘要继续自' : '来源记录'}
        {' '}{sourceTurn ? <a href={turnLink(sourceTurn)}>{sourceBranch.title} · 第 {sourceIndex + 1} 轮</a> : sourceBranch.title}
        {branch.source.kind === 'handoff' && ' · 另开的会话'}
      </p>}
      {!turns.length && <Empty icon={MessageSquare} title="暂无会话轮次" />}
      {turns.map((turn, index) => {
        const active = turn.id === activeTurnId
        const expanded = (expansion?.activeTurnId === activeTurnId ? expansion?.overrides[turn.id] : undefined) ?? active
        const detailsId = `conversation-details-${turn.id}`
        const title = turnTitle(`${turn.legacy ? '早期执行记录' : `第 ${index + 1} 轮`} · ${turn.input}`)
        const related = conversation.branches.filter(item => item.source?.turnId === turn.id)
        return <article key={turn.id} id={`conversation-turn-${turn.id}`} className="conversation-turn">
          <header className="conversation-turn-header">
            <div className="conversation-turn-heading">
              <h3><a className="conversation-turn-title" href={turnLink(turn)} title={title.original} aria-current={active ? 'true' : undefined}>
                {active && <Crosshair size={15} aria-hidden="true" />}
                <span>{title.parts.map(({ text, url }, index) => url
                  ? <span className="conversation-turn-url" key={index} title={url}>{text}</span> : text)}</span>
              </a></h3>
              <span className="caption">{[turn.stageName, dateTime(turn.at)].filter(Boolean).join(' · ')}</span>
              <Status status={turn.status} label={executionStatusLabels[turn.status]} />
            </div>
            <button type="button" className="conversation-turn-toggle" aria-expanded={expanded} aria-controls={detailsId}
              onClick={() => setExpansion(current => ({ activeTurnId, overrides: {
                ...(current?.activeTurnId === activeTurnId && current?.overrides), [turn.id]: !expanded,
              } }))}>
              {expanded ? '收起详情' : '显示详情'}
              {expanded ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
            </button>
          </header>
          <div id={detailsId} className="conversation-evidence" hidden={!expanded}>{expanded && <TurnDetails turn={turn} />}</div>
          {related.map(item => <a className="conversation-child" key={item.id} href={recordsLink(item.latestRunId)}>
            <GitFork size={15} />{item.source?.kind === 'fork' ? '分支' : '另开的会话'} · {item.title}
          </a>)}
        </article>
      })}
    </div>
  </section>
}
