import { useEffect, useRef } from 'react'
import { Activity, Bot, ClipboardList, FlaskConical, Send, Terminal } from 'lucide-react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { splitHandoff } from '../../shared/continuations.ts'
import type { Handoff } from '../../shared/continuations.ts'
import { details, readable, textOf } from './run-text.ts'
import type { Frame, RecordData } from './run-text.ts'
import type { RunActivity } from './run-log.ts'
import { ThreeBodyIcon } from './ThreeBodyIcon.tsx'

export type ExpandSignal = { version: number; open: boolean }

const itemLabels: Record<string, string> = {
  commandExecution: '执行命令', fileChange: '文件变更', mcpToolCall: 'MCP 工具', dynamicToolCall: '工具调用',
  reasoning: '推理摘要', plan: '执行计划', tool_call: '工具调用', tool_call_update: '工具更新',
  webSearch: '网页搜索', 'turn/diff/updated': '文件差异', 'turn/plan/updated': '执行计划', 'cursor/update_todos': '执行计划',
  'cursor/task': '子任务', 'cursor/generate_image': '生成图片',
  'item/commandExecution/outputDelta': '执行命令', 'item/fileChange/outputDelta': '文件变更',
  agent_thought_chunk: '思考摘要', error: 'Agent 事件',
}

const statusMap: Record<string, { label: string; tone?: 'ok' | 'warn' | 'danger' }> = {
  in_progress: { label: '进行中', tone: 'warn' },
  inProgress: { label: '进行中', tone: 'warn' },
  pending: { label: '等待中', tone: 'warn' },
  completed: { label: '已完成', tone: 'ok' },
  succeeded: { label: '已完成', tone: 'ok' },
  failed: { label: '失败', tone: 'danger' },
  error: { label: '失败', tone: 'danger' },
  cancelled: { label: '已取消' },
  declined: { label: '已拒绝', tone: 'danger' },
}

const changeKindLabels: Record<string, string> = {
  add: '新增', added: '新增', create: '新增',
  modify: '修改', modified: '修改', update: '修改',
  delete: '删除', deleted: '删除', remove: '删除',
}

function previewText(value: string, limit = 72) {
  const clean = readable(value).replace(/\s+/g, ' ').trim()
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean
}

function firstText(data: RecordData, keys: string[]) {
  for (const key of keys) {
    const value = textOf(data[key])
    if (value) return value
  }
  return ''
}

function extractPlanItems(data: RecordData) {
  const raw = Array.isArray(data.entries) ? data.entries : Array.isArray(data.plan) ? data.plan : Array.isArray(data.todos) ? data.todos : []
  return raw.map(entry => {
    const item = details(entry)
    return {
      text: firstText(item, ['content', 'step', 'title', 'text']) || JSON.stringify(entry),
      status: textOf(item.status),
    }
  }).filter(item => item.text)
}

function extractFileChanges(data: RecordData) {
  if (!Array.isArray(data.changes)) return []
  return data.changes.map(entry => {
    const item = details(entry)
    return {
      path: firstText(item, ['path', 'filePath']),
      kind: textOf(item.kind),
      diff: textOf(item.diff),
    }
  }).filter(item => item.path || item.diff)
}

function extractThoughtText(data: RecordData, text?: string) {
  if (text) return text
  const parts: string[] = []
  if (Array.isArray(data.summary)) parts.push(...data.summary.map(item => typeof item === 'string' ? item : textOf(details(item).text)))
  else if (typeof data.summary === 'string') parts.push(data.summary)
  if (Array.isArray(data.content)) parts.push(...data.content.map(item => typeof item === 'string' ? item : textOf(details(item).text)))
  else if (typeof data.content === 'string') parts.push(data.content)
  else if (textOf(details(data.content).text)) parts.push(textOf(details(data.content).text))
  return parts.filter(Boolean).join('\n\n')
}

function AgentItem({ frame, expandSignal }: { frame: Frame; expandSignal?: ExpandSignal }) {
  const ref = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    if (expandSignal && expandSignal.version > 0 && ref.current) ref.current.open = expandSignal.open
  }, [expandSignal])

  const { data, title, text } = frame
  const type = textOf(data.type ?? data.sessionUpdate) || title
  const label = itemLabels[type] || type
  const rawInput = details(data.rawInput)
  const rawStatus = textOf(data.status)
  const statusInfo = statusMap[rawStatus] ?? (rawStatus ? { label: rawStatus } : undefined)
  const isThought = type === 'agent_thought_chunk' || type === 'reasoning'
  const planItems = extractPlanItems(data)
  const fileChanges = extractFileChanges(data)
  const thoughtText = isThought ? extractThoughtText(data, text) : ''

  const locations = Array.isArray(data.locations) ? data.locations.map(loc => textOf(details(loc).path)).filter(Boolean) : []
  const mcpName = type === 'mcpToolCall' ? [textOf(data.server), textOf(data.tool)].filter(Boolean).join(' / ') : ''
  let summaryName = mcpName
    || firstText(data, ['title', 'command'])
    || firstText(rawInput, ['command', 'cmd', 'path', 'filePath', 'file_path', 'pattern', 'query', 'url'])
    || locations[0]
    || firstText(data, ['query', 'tool'])
  if (!summaryName && fileChanges.length) {
    summaryName = fileChanges.length === 1 ? fileChanges[0].path : `${fileChanges[0].path} 等 ${fileChanges.length} 个文件`
  }
  if (!summaryName && planItems.length) {
    const doneCount = planItems.filter(item => item.status === 'completed').length
    summaryName = `${doneCount} / ${planItems.length} 项`
  }
  if (!summaryName && thoughtText) {
    summaryName = previewText(thoughtText, 76)
  }
  if (!summaryName) summaryName = textOf(data.kind)

  const content = Array.isArray(data.content) ? data.content.map(value => {
    const item = details(value)
    return item.type === 'diff' ? [item.path, item.newText].filter(Boolean).join('\n') : textOf(details(item.content).text)
  }).filter(Boolean).join('\n') : textOf(details(data.content).text)
  const rawOutput = details(data.rawOutput)
  const errorText = textOf(data.error) || textOf(details(data.error).message)
  const output = isThought ? '' : textOf(data.aggregatedOutput ?? data.diff)
    || text
    || content
    || [textOf(rawOutput.stdout), textOf(rawOutput.stderr)].filter(Boolean).join('\n')
    || errorText

  const hasStructured = Boolean(thoughtText || planItems.length || fileChanges.length || output)

  return <details className="event-item" ref={ref}>
    <summary>
      <Terminal size={16} />
      <strong>{label}</strong>
      {summaryName && <code className="ellipsis">{summaryName}</code>}
      {statusInfo && <span className={`chip${statusInfo.tone ? ` ${statusInfo.tone}` : ''}`}>{statusInfo.label}</span>}
    </summary>
    {thoughtText && <div className="thought-body"><MessageText text={readable(thoughtText)} /></div>}
    {planItems.length > 0 && <ul className="plan-item-list">
      {planItems.map((item, index) => {
        const badge = statusMap[item.status]
        return <li key={index}>
          <span className={`chip${badge?.tone ? ` ${badge.tone}` : ''}`}>{badge?.label || item.status || '待处理'}</span>
          <span>{item.text}</span>
        </li>
      })}
    </ul>}
    {fileChanges.length > 0 && <div className="file-change-items">
      {fileChanges.map((item, index) => <div className="file-change-item" key={index}>
        <div className="file-change-item-head">
          <code>{item.path || '文件变更'}</code>
          {item.kind && <span className="chip">{changeKindLabels[item.kind] || item.kind}</span>}
        </div>
        {item.diff && <pre className="console">{readable(item.diff)}</pre>}
      </div>)}
    </div>}
    {output && <pre className="console">{readable(output)}</pre>}
    {hasStructured
      ? <details className="event-raw-toggle"><summary>原始载荷</summary><pre>{JSON.stringify(data, null, 2)}</pre></details>
      : <pre>{JSON.stringify(data, null, 2)}</pre>}
  </details>
}

export function MessageText({ text }: { text: string }) {
  return <div className="markdown"><Markdown skipHtml remarkPlugins={[remarkGfm]} components={{
    img: ({ alt }) => <span>{alt}</span>,
    a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
    table: ({ node: _node, ...props }) => <div className="markdown-table"><table {...props} /></div>,
  }}>{text}</Markdown></div>
}

export function HandoffSummary({ handoff }: { handoff: Handoff }) {
  return <details className="event-item"><summary>交接摘要</summary>
    <dl className="project-facts handoff-facts">
      {[['已完成', handoff.changes], ['关键约束', handoff.constraints], ['相关文件', handoff.files], ['验证结果', handoff.verification]].map(([label, value]) =>
        <div key={label}><dt>{label}</dt><dd>{value || '未记录'}</dd></div>)}
    </dl>
  </details>
}

export function AgentResult({ text, handoff }: { text: string; handoff?: Handoff }) {
  const output = splitHandoff(readable(text))
  const summary = handoff ?? output.handoff
  return <div className="agent-result">
    {output.text && <MessageText text={output.text} />}
    {summary && <HandoffSummary handoff={summary} />}
  </div>
}

const activityLabels: Record<RunActivity, string> = { thinking: '正在思考', output: '正在输出', executing: '正在执行' }

export function Transcript({ frames, expandSignal, activity, compact }: { frames: Frame[]; expandSignal?: ExpandSignal; activity?: RunActivity; compact?: boolean }) {
  return <div className={compact ? 'transcript transcript--compact' : 'transcript'}>{frames.map(frame => {
    const count = frame.occurrences && <span className="message-count" title={`共出现 ${frame.occurrences} 次`}>x{frame.occurrences}</span>
    if (frame.kind === 'cursor_plan' && frame.text) return <details className="event-item transcript-entry transcript-plan" key={frame.id}>
      <summary><ClipboardList size={14} /><strong>Cursor 方案</strong><span>{frame.title}</span>{count}</summary>
      <MessageText text={frame.text} />
    </details>
    if (frame.kind === 'agent_text') return frame.text && <div className="message-card" key={frame.id}>
      <span className="message-agent-icon" role="img" aria-label="Agent" title="Agent"><Bot size={14} aria-hidden="true" /></span>
      <AgentResult text={frame.text} />{count}
    </div>
    if (frame.kind === 'agent_item') return <AgentItem key={frame.id} frame={frame} expandSignal={expandSignal} />
    if (frame.kind === 'test_output') return <div className="output-card" key={frame.id}><span>{frame.title}</span><pre className="console">{readable(frame.text ?? '')}</pre></div>
    if (frame.kind === 'test_result') return <div className="system-event transcript-test-result" key={frame.id}>
      <FlaskConical size={14} /><strong>测试结果</strong><span className={frame.data.code === 0 ? 'test-passed' : 'test-failed'}>{frame.data.code === 0 ? '通过' : '未通过'}</span>
      <span>退出码 {String(frame.data.code ?? '—')}</span>{count}
    </div>
    if (frame.kind === 'input') return <details className="event-item transcript-entry transcript-input" key={frame.id}>
      <summary><Send size={14} /><strong>{frame.title}</strong>{count}</summary><pre>{frame.text}</pre>
    </details>
    return <div className="system-event" key={frame.id}><Activity size={14} /><strong>{frame.title}</strong><span>{frame.text}</span>{count}</div>
  })}
    {activity && <div className="transcript-activity" role="status"><ThreeBodyIcon />{activityLabels[activity]}</div>}
  </div>
}
