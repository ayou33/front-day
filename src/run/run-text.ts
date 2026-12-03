import type { RunEvent } from '../../shared/contracts.ts'

export type RecordData = Record<string, unknown>
export const details = (value: unknown): RecordData => value && typeof value === 'object' ? value as RecordData : {}
export const textOf = (value: unknown) => typeof value === 'string' ? value : ''
export const readable = (value: string) => value.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')

export type Frame = { id: number; kind: RunEvent['kind']; title: string; data: RecordData; text?: string }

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

export function timeline(events: RunEvent[]) {
  const frames: Frame[] = []
  const messages = new Map<unknown, Frame>()
  const tools = new Map<unknown, Frame>()
  const snapshots = new Map<string, Frame>()
  let lastTurnSeq = -Infinity
  for (const event of events) {
    if (event.kind === 'turn') {
      if (event.name === 'started' || event.name === 'finished') lastTurnSeq = event.seq
      continue
    }
    const data = details(event.data)
    const last = frames.at(-1)
    if (event.kind === 'agent_text') {
      const adjacent = frames.findLast(frame => frame.kind !== 'system' || !automaticApprovalNames.has(frame.title))
      const sameMessage = adjacent?.kind === 'agent_text' && adjacent.id > lastTurnSeq && adjacent.data.id === data.id
      const previous = data.replace ? messages.get(data.id) : sameMessage ? adjacent : undefined
      if (previous && data.replace) Object.assign(previous, { text: textOf(data.text), data })
      else if (previous) previous.text = (previous.text ?? '') + textOf(data.text)
      else {
        const frame = { id: event.seq, kind: event.kind, title: 'Agent', data, text: textOf(data.text) }
        messages.set(data.id, frame)
        frames.push(frame)
      }
    } else if (event.kind === 'agent_item') {
      const subtype = textOf(data.type ?? data.sessionUpdate) || event.name
      if (ignoredAcpUpdates.has(subtype)) continue

      if (subtype === 'agent_thought_chunk') {
        const delta = chunkText(data)
        if (!delta) continue
        if (last?.kind === 'agent_item' && last.title === 'agent_thought_chunk') {
          last.text = (last.text ?? '') + delta
        } else {
          frames.push({ id: event.seq, kind: event.kind, title: 'agent_thought_chunk', data, text: delta })
        }
        continue
      }

      const toolId = data.id ?? data.toolCallId
      if (['item/started', 'item/completed', 'tool_call', 'tool_call_update'].includes(event.name) && toolId != null) {
        const previous = tools.get(toolId)
        if (previous) {
          previous.data = mergeItemData(previous.data, data)
          if (previous.title.includes('/outputDelta')) previous.title = event.name
        } else {
          const frame = { id: event.seq, kind: event.kind, title: event.name, data }
          tools.set(toolId, frame)
          frames.push(frame)
        }
      } else if (event.name.includes('/outputDelta') && data.itemId != null) {
        const delta = textOf(data.delta)
        const previous = tools.get(data.itemId)
        if (previous) {
          previous.text = (previous.text ?? '') + delta
        } else {
          const type = event.name.includes('fileChange') ? 'fileChange' : 'commandExecution'
          const frame: Frame = { id: event.seq, kind: event.kind, title: event.name, data: { id: data.itemId, type }, text: delta }
          tools.set(data.itemId, frame)
          frames.push(frame)
        }
      } else if (planEventNames.has(subtype) || subtype === 'turn/diff/updated') {
        const key = subtype === 'turn/diff/updated' ? 'diff' : 'plan'
        const previous = snapshots.get(key)
        if (previous) {
          previous.title = event.name
          previous.data = data
        } else {
          const frame = { id: event.seq, kind: event.kind, title: event.name, data }
          snapshots.set(key, frame)
          frames.push(frame)
        }
      } else {
        frames.push({ id: event.seq, kind: event.kind, title: event.name, data })
      }
    } else if (event.kind === 'test_output' && last?.kind === 'test_output' && last.title === event.name) {
      last.text = (last.text ?? '') + textOf(data.text)
    } else if (!['native', 'state'].includes(event.kind)) {
      frames.push({ id: event.seq, kind: event.kind, title: event.name, data, text: textOf(data.text) })
    }
  }
  return frames
}
