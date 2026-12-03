import type { RunEvent } from '../../shared/contracts.ts'
import { details, readable, textOf } from './run-text.ts'
import type { RecordData } from './run-text.ts'

export type RawEventCategory = 'lifecycle' | 'tool' | 'stream' | 'meta'

export type RawEventMeta = {
  category: RawEventCategory
  subtype: string
  summary: string
  streamKey?: string
  streamText?: string
  searchText: string
}

export type RawEventEntry =
  | { kind: 'single'; key: string; event: RunEvent; meta: RawEventMeta }
  | {
    kind: 'group'; key: string; events: RunEvent[]; meta: RawEventMeta
    combinedText: string; firstSeq: number; lastSeq: number; firstAt: string; lastAt: string
  }

export const rawCategoryLabels: Record<RawEventCategory, string> = {
  lifecycle: '生命周期与错误',
  tool: '工具与交互',
  stream: '流式分片',
  meta: '会话状态',
}

function clip(value: string, limit = 120) {
  const normalized = readable(value).replace(/\s+/g, ' ').trim()
  if (!normalized) return ''
  return normalized.length > limit ? `${normalized.slice(0, limit - 1)}…` : normalized
}

function firstString(data: RecordData, keys: string[]) {
  for (const key of keys) {
    const value = textOf(data[key])
    if (value) return value
  }
  return ''
}

function summarizeInput(input: RecordData) {
  return firstString(input, ['command', 'cmd', 'path', 'filePath', 'file_path', 'pattern', 'query', 'url', 'title'])
}

function summarizeItem(item: RecordData) {
  const type = textOf(item.type)
  const status = textOf(item.status)
  const input = details(item.rawInput)
  const target = summarizeInput(item) || summarizeInput(input)
  const mcp = type === 'mcpToolCall' ? [textOf(item.server), textOf(item.tool)].filter(Boolean).join('/') : ''
  const files = Array.isArray(item.changes) ? `${item.changes.length} 个文件` : ''
  const text = textOf(item.text) || (Array.isArray(item.summary) ? item.summary.map(textOf).filter(Boolean).join(' ') : '')
  return [mcp || target || files || clip(text, 80), status].filter(Boolean).join(' · ')
}

const classifiedEvents = new WeakMap<RunEvent, RawEventMeta>()

export function classifyRawEvent(event: RunEvent): RawEventMeta {
  const cached = classifiedEvents.get(event)
  if (cached) return cached
  const data = details(event.data)
  const name = event.name
  let category: RawEventCategory = 'meta'
  let subtype = ''
  let summary = ''
  let streamKey: string | undefined
  let streamText: string | undefined

  if (name === 'session/update') {
    const update = details(data.update)
    subtype = textOf(update.sessionUpdate) || 'update'
    if (subtype === 'agent_message_chunk' || subtype === 'agent_thought_chunk' || subtype === 'user_message_chunk') {
      category = 'stream'
      const text = textOf(details(update.content).text) || textOf(update.text)
      streamKey = `acp:${subtype}`
      streamText = text
      summary = clip(text)
    } else if (subtype === 'tool_call' || subtype === 'tool_call_update' || subtype === 'plan') {
      category = 'tool'
      const input = details(update.rawInput)
      const target = textOf(update.title) || summarizeInput(input) || textOf(details(Array.isArray(update.locations) ? update.locations[0] : undefined).path)
      const status = textOf(update.status)
      const entries = Array.isArray(update.entries) ? `${update.entries.length} 项计划` : ''
      summary = [target || entries || textOf(update.kind), status].filter(Boolean).join(' · ')
    } else if (subtype === 'available_commands_update') {
      category = 'meta'
      const count = Array.isArray(update.availableCommands) ? update.availableCommands.length : 0
      summary = `${count} 个可用命令`
    } else if (subtype === 'current_mode_update') {
      category = 'meta'
      summary = textOf(update.currentModeId)
    } else if (subtype === 'config_option_update') {
      category = 'meta'
      const count = Array.isArray(update.configOptions) ? update.configOptions.length : 0
      summary = `${count} 项配置`
    } else {
      category = 'meta'
      summary = clip(firstString(update, ['title', 'status', 'message']) || JSON.stringify(update))
    }
  } else if (name === 'stderr') {
    category = 'lifecycle'
    const text = textOf(data.text)
    streamKey = 'stderr'
    streamText = text
    summary = clip(text)
  } else if (name === 'session/prompt:result') {
    category = 'lifecycle'
    summary = textOf(data.stopReason) ? `stopReason: ${textOf(data.stopReason)}` : ''
  } else if (name === 'turn/started' || name === 'turn/completed') {
    category = 'lifecycle'
    const turn = details(data.turn)
    const err = textOf(details(turn.error).message)
    summary = [textOf(turn.status), err || textOf(turn.id)].filter(Boolean).join(' · ')
  } else if (name === 'thread/started' || name === 'error') {
    category = 'lifecycle'
    summary = firstString(data, ['message', 'threadId']) || textOf(details(data.thread).id) || textOf(details(data.error).message)
  } else if (name === 'item/started' || name === 'item/completed') {
    const item = details(data.item)
    subtype = textOf(item.type)
    category = subtype === 'agentMessage' ? 'lifecycle' : 'tool'
    summary = summarizeItem(item)
  } else if (name === 'item/agentMessage/delta' || name.includes('reasoning/') && name.endsWith('Delta')) {
    category = 'stream'
    const delta = textOf(data.delta)
    const itemId = textOf(data.itemId)
    subtype = itemId ? `#${itemId.slice(-6)}` : ''
    streamKey = `${name}:${itemId}`
    streamText = delta
    summary = clip(delta)
  } else if (name.includes('/outputDelta')) {
    category = 'tool'
    const delta = textOf(data.delta)
    const itemId = textOf(data.itemId)
    subtype = itemId ? `#${itemId.slice(-6)}` : ''
    streamKey = `${name}:${itemId}`
    streamText = delta
    summary = clip(delta)
  } else if (name === 'session/request_permission' || name.includes('requestApproval') || name.includes('ask_question') || name.includes('requestUserInput')) {
    category = 'tool'
    const tool = details(data.toolCall)
    summary = firstString(tool, ['title']) || firstString(data, ['title', 'command', 'question'])
  } else if (name === 'turn/diff/updated' || name === 'turn/plan/updated' || name.startsWith('cursor/')) {
    category = 'tool'
    summary = firstString(data, ['title', 'explanation']) || (Array.isArray(data.plan) ? `${data.plan.length} 项计划` : '') || (Array.isArray(data.todos) ? `${data.todos.length} 项待办` : '')
  } else {
    category = 'meta'
    summary = clip(firstString(data, ['status', 'title', 'message']) || JSON.stringify(data))
  }

  let searchText: string | undefined
  const meta = { category, subtype, summary, streamKey, streamText,
    get searchText() { return searchText ??= `${name} ${subtype} ${summary} #${event.seq} ${JSON.stringify(event.data)}`.toLowerCase() },
  }
  classifiedEvents.set(event, meta)
  return meta
}

export function groupRawEvents(events: RunEvent[], foldStreams: boolean): RawEventEntry[] {
  const entries: RawEventEntry[] = []
  let index = 0
  while (index < events.length) {
    const event = events[index]
    const meta = classifyRawEvent(event)
    if (foldStreams && meta.streamKey) {
      let end = index + 1
      const chunks = [meta.streamText ?? '']
      while (end < events.length) {
        const nextMeta = classifyRawEvent(events[end])
        if (nextMeta.streamKey !== meta.streamKey) break
        chunks.push(nextMeta.streamText ?? '')
        end++
      }
      if (end - index > 1) {
        const slice = events.slice(index, end)
        const combinedText = chunks.join('')
        const preview = clip(combinedText) || meta.summary
        entries.push({
          kind: 'group',
          key: `single-${event.seq}`,
          events: slice,
          meta: { category: meta.category, subtype: meta.subtype, summary: preview,
            streamKey: meta.streamKey, streamText: meta.streamText, get searchText() { return meta.searchText } },
          combinedText,
          firstSeq: event.seq,
          lastSeq: slice.at(-1)!.seq,
          firstAt: event.at,
          lastAt: slice.at(-1)!.at,
        })
        index = end
        continue
      }
    }
    entries.push({ kind: 'single', key: `single-${event.seq}`, event, meta })
    index++
  }
  return entries
}
