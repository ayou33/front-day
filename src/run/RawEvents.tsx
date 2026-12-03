import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Search, Terminal } from 'lucide-react'
import type { RunEvent } from '../../shared/contracts.ts'
import { Check, Empty } from '../components/ui.tsx'
import { classifyRawEvent, groupRawEvents, rawCategoryLabels } from './raw-events.ts'
import type { RawEventCategory, RawEventEntry } from './raw-events.ts'
import { readable } from './run-text.ts'

type FilterCategory = 'all' | RawEventCategory

function LazyDetails({ className, summary, children }: { className: string; summary: ReactNode; children: () => ReactNode }) {
  const [open, setOpen] = useState(false)
  return <details className={className} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{summary}</summary>{open && children()}
  </details>
}

function RawEntryItem({ entry, expandSignal }: { entry: RawEventEntry; expandSignal: { version: number; open: boolean } }) {
  const ref = useRef<HTMLDetailsElement>(null)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (expandSignal.version > 0 && ref.current) ref.current.open = expandSignal.open
  }, [expandSignal])

  if (entry.kind === 'single') {
    const { event, meta } = entry
    return <details className="event-item" ref={ref} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>
        <code>{event.name}</code>
        {meta.subtype && <span className="chip">{meta.subtype}</span>}
        {meta.summary && <span className="raw-preview ellipsis">{meta.summary}</span>}
        <small>#{event.seq}</small>
      </summary>
      <div className="raw-meta-line">
        <span>{rawCategoryLabels[meta.category]}</span>
        {event.at && <span>{event.at}</span>}
      </div>
      {open && <pre>{JSON.stringify(event.data, null, 2)}</pre>}
    </details>
  }

  const { events, meta, combinedText, firstSeq, lastSeq, firstAt, lastAt } = entry
  return <details className="event-item raw-group" ref={ref} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>
      <code>{events[0].name}</code>
      {meta.subtype && <span className="chip">{meta.subtype}</span>}
      <span className="chip raw-count">× {events.length}</span>
      {meta.summary && <span className="raw-preview ellipsis">{meta.summary}</span>}
      <small>#{firstSeq}–#{lastSeq}</small>
    </summary>
    <div className="raw-meta-line">
      <span>{rawCategoryLabels[meta.category]} · 已合并 {events.length} 条连续分片</span>
      {firstAt && <span>{firstAt}{lastAt && lastAt !== firstAt ? ` → ${lastAt}` : ''}</span>}
    </div>
    {open && combinedText && <pre className="console">{readable(combinedText)}</pre>}
    {open && <LazyDetails className="event-raw-toggle" summary={`逐条原始载荷（${events.length} 条）`}>{() =>
      <div className="raw-group-items">
        {events.map(event => <LazyDetails className="event-item" key={event.seq} summary={<><code>{event.name}</code><small>#{event.seq}</small></>}>
          {() => <pre>{JSON.stringify(event.data, null, 2)}</pre>}
        </LazyDetails>)}
      </div>
    }</LazyDetails>}
  </details>
}

export function RawEvents({ events }: { events: RunEvent[] }) {
  const [category, setCategory] = useState<FilterCategory>('all')
  const [query, setQuery] = useState('')
  const [foldStreams, setFoldStreams] = useState(true)
  const [expandSignal, setExpandSignal] = useState({ version: 0, open: false })

  const classified = useMemo(() => events.map(event => ({ event, meta: classifyRawEvent(event) })), [events])

  const counts = useMemo(() => {
    const result: Record<FilterCategory, number> = { all: events.length, lifecycle: 0, tool: 0, stream: 0, meta: 0 }
    for (const item of classified) result[item.meta.category]++
    return result
  }, [classified, events.length])

  const filteredEvents = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    return classified.filter(({ meta }) => {
      if (category !== 'all' && meta.category !== category) return false
      if (!keyword) return true
      return meta.searchText.includes(keyword)
    }).map(item => item.event)
  }, [classified, category, query])

  const entries = useMemo(() => groupRawEvents(filteredEvents, foldStreams), [filteredEvents, foldStreams])

  if (!events.length) return <Empty icon={Terminal} title="暂无原始事件" />

  const nextExpand = expandSignal.version > 0 ? !expandSignal.open : true

  return <div className="log-view">
    <div className="log-toolbar">
      <div className="history-switch" role="group" aria-label="原始事件分类">
        {(['all', 'lifecycle', 'tool', 'stream', 'meta'] as const).map(key => {
          if (key !== 'all' && counts[key] === 0) return null
          return <button type="button" className="button" key={key} aria-pressed={category === key} onClick={() => setCategory(key)}>
            {key === 'all' ? '全部' : rawCategoryLabels[key]} ({counts[key]})
          </button>
        })}
      </div>
      <label className="search log-search">
        <Search size={14} aria-hidden="true" />
        <input type="search" value={query} placeholder="筛选事件名、序号或内容…" onChange={event => setQuery(event.target.value)} />
      </label>
      <Check checked={foldStreams} onChange={setFoldStreams}>合并连续分片</Check>
      {entries.length > 1 && <button type="button" className="button compact"
        onClick={() => setExpandSignal(prev => ({ version: prev.version + 1, open: nextExpand }))}>
        {nextExpand ? '全部展开' : '全部收起'}
      </button>}
    </div>
    {entries.length
      ? <div className="raw-events">{entries.map(entry => <RawEntryItem key={entry.key} entry={entry} expandSignal={expandSignal} />)}</div>
      : <Empty icon={Terminal} title="没有匹配的原始事件">试试切换分类或清空筛选关键词。</Empty>}
  </div>
}
