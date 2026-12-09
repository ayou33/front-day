import type { RunEvent, RunState } from '../../shared/contracts.ts'

export type RecordData = Record<string, unknown>
export const details = (value: unknown): RecordData => value && typeof value === 'object' ? value as RecordData : {}
export const textOf = (value: unknown) => typeof value === 'string' ? value : ''
export const readable = (value: string) => value.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')

export type Frame = { id: number; kind: RunEvent['kind'] | 'cursor_plan'; title: string; data: RecordData; text?: string; occurrences?: number }

export function cursorPlanApproval(event: RunEvent, seen?: ReadonlySet<string>) {
  if (event.kind !== 'state') return undefined
  // Cursor plan approvals have these decision IDs even in older stored snapshots.
  return (event.data as RunState).pending?.find(item => item.type === 'approval' && !seen?.has(item.id) && item.detail?.trim()
    && item.choices?.length === 2 && item.choices.some(choice => choice.id === 'accepted')
    && item.choices.some(choice => choice.id === 'rejected'))
}

export function transcriptMessages(frames: Frame[]) {
  const firstByMessage = new Map<string, number>()
  const grouped: Frame[] = []
  for (const frame of frames) {
    if (frame.kind === 'agent_item' || frame.kind === 'test_output') continue
    const key = JSON.stringify([frame.kind, frame.title, frame.text ?? '', frame.kind === 'test_result' ? frame.data.code : undefined])
    const firstIndex = firstByMessage.get(key)
    if (firstIndex === undefined) {
      firstByMessage.set(key, grouped.length)
      grouped.push(frame)
    } else {
      const first = grouped[firstIndex]
      grouped[firstIndex] = { ...first, occurrences: (first.occurrences ?? 1) + 1 }
    }
  }
  return grouped
}

const ignoredAcpUpdates = new Set([
  'available_commands_update', 'current_mode_update', 'config_option_update',
  'session_info_update', 'user_message_chunk', 'usage_update',
])

const planEventNames = new Set(['plan', 'turn/plan/updated', 'cursor/update_todos'])
const automaticApprovalNames = new Set(['自动允许授权', '自动拒绝授权'])

function chunkText(data: RecordData) {
  return textOf(details(data.content).text) || textOf(data.text) || textOf(data.delta)
}

function mergeItemData(previous: RecordData, next: RecordData): RecordData {
  const merged: RecordData = { ...previous }
  for (const [key, value] of Object.entries(next)) {
    if (value === undefined) continue
    if (typeof value === 'string' && !value && typeof previous[key] === 'string' && previous[key]) continue
    if (Array.isArray(value) && !value.length && Array.isArray(previous[key]) && previous[key].length) continue
    merged[key] = value
  }
  if (previous.sessionUpdate === 'tool_call' && next.sessionUpdate === 'tool_call_update') {
    merged.sessionUpdate = 'tool_call'
  }
  return merged
}

export function createTimeline() {
  const frames: Frame[] = []
  const messages = new Map<unknown, Frame>()
  const tools = new Map<unknown, Frame>()
  const snapshots = new Map<string, Frame>()
  const planApprovals = new Set<string>()
  let lastTurnSeq = -Infinity
  const copies = new WeakMap<Frame, Frame>()
  let snapshot: Frame[] = []
  let dirty = false
  let adjacent: Frame | undefined

  function push(frame: Frame) {
    frames.push(frame)
    if (frame.kind !== 'system' || !automaticApprovalNames.has(frame.title)) adjacent = frame
    dirty = true
  }

  function update(frame: Frame, changes: Partial<Frame>) {
    Object.assign(frame, changes)
    copies.delete(frame)
    dirty = true
  }

  function append(event: RunEvent) {
    if (event.kind === 'state') {
      const plan = cursorPlanApproval(event, planApprovals)
      if (plan) {
        planApprovals.add(plan.id)
        push({ id: event.seq, kind: 'cursor_plan', title: plan.title, text: plan.detail, data: {} })
      }
      return
    }
    if (event.kind === 'turn') {
      if (event.name === 'started' || event.name === 'finished') lastTurnSeq = event.seq
      if (event.name === 'started') planApprovals.clear()
      return
    }
    const data = details(event.data)
    const last = frames.at(-1)
    if (event.kind === 'agent_text') {
      const sameMessage = adjacent?.kind === 'agent_text' && adjacent.id > lastTurnSeq && adjacent.data.id === data.id
      const previous = data.replace ? messages.get(data.id) : sameMessage ? adjacent : undefined
      if (previous && data.replace) update(previous, { text: textOf(data.text), data })
      else if (previous) update(previous, { text: (previous.text ?? '') + textOf(data.text) })
      else {
        const frame = { id: event.seq, kind: event.kind, title: 'Agent', data, text: textOf(data.text) }
        messages.set(data.id, frame)
        push(frame)
      }
    } else if (event.kind === 'agent_item') {
      const subtype = textOf(data.type ?? data.sessionUpdate) || event.name
      if (ignoredAcpUpdates.has(subtype)) return

      if (subtype === 'agent_thought_chunk') {
        const delta = chunkText(data)
        if (!delta) return
        if (last?.kind === 'agent_item' && last.title === 'agent_thought_chunk') {
          update(last, { text: (last.text ?? '') + delta })
        } else {
          push({ id: event.seq, kind: event.kind, title: 'agent_thought_chunk', data, text: delta })
        }
        return
      }

      const toolId = data.id ?? data.toolCallId
      if (['item/started', 'item/completed', 'tool_call', 'tool_call_update'].includes(event.name) && toolId != null) {
        const previous = tools.get(toolId)
        if (previous) {
          update(previous, { data: mergeItemData(previous.data, data),
            title: previous.title.includes('/outputDelta') ? event.name : previous.title })
        } else {
          const frame = { id: event.seq, kind: event.kind, title: event.name, data }
          tools.set(toolId, frame)
          push(frame)
        }
      } else if (event.name.includes('/outputDelta') && data.itemId != null) {
        const delta = textOf(data.delta)
        const previous = tools.get(data.itemId)
        if (previous) {
          update(previous, { text: (previous.text ?? '') + delta })
        } else {
          const type = event.name.includes('fileChange') ? 'fileChange' : 'commandExecution'
          const frame: Frame = { id: event.seq, kind: event.kind, title: event.name, data: { id: data.itemId, type }, text: delta }
          tools.set(data.itemId, frame)
          push(frame)
        }
      } else if (planEventNames.has(subtype) || subtype === 'turn/diff/updated') {
        const key = subtype === 'turn/diff/updated' ? 'diff' : 'plan'
        const previous = snapshots.get(key)
        if (previous) {
          update(previous, { title: event.name, data })
        } else {
          const frame = { id: event.seq, kind: event.kind, title: event.name, data }
          snapshots.set(key, frame)
          push(frame)
        }
      } else {
        push({ id: event.seq, kind: event.kind, title: event.name, data })
      }
    } else if (event.kind === 'test_output' && last?.kind === 'test_output' && last.title === event.name) {
      update(last, { text: (last.text ?? '') + textOf(data.text) })
    } else if (event.kind === 'system' && data.method === 'session/load' && event.name.startsWith('Agent 会话请求')
      && typeof data.elapsedMs === 'number' && typeof data.historyUpdates === 'number') {
      const lastUpdate = typeof data.lastUpdateMs === 'number' ? ` · 最后一条在第 ${(data.lastUpdateMs / 1000).toFixed(2)} 秒` : ''
      const text = `session/load · ${(data.elapsedMs / 1000).toFixed(2)} 秒 · 历史回放 ${data.historyUpdates} 条更新${lastUpdate}`
      push({ id: event.seq, kind: event.kind, title: event.name, text,
        data: { method: data.method, provider: data.provider, timeoutMs: data.timeoutMs, elapsedMs: data.elapsedMs,
          historyUpdates: data.historyUpdates, lastUpdateMs: data.lastUpdateMs, text } })
    } else if (!['native', 'state'].includes(event.kind)) {
      push({ id: event.seq, kind: event.kind, title: event.name, data, text: textOf(data.text) })
    }
  }
  function read() {
    if (!dirty) return snapshot
    snapshot = frames.map(frame => {
      const existing = copies.get(frame)
      if (existing) return existing
      const copy = { ...frame }
      copies.set(frame, copy)
      return copy
    })
    dirty = false
    return snapshot
  }

  return { append, read }
}

export function timeline(events: RunEvent[]) {
  const projection = createTimeline()
  for (const event of events) projection.append(event)
  return projection.read()
}
