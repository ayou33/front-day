import { useEffect, useState } from 'react'
import { archivedRun } from '../../shared/contracts.ts'
import type { Run, RunEvent, RunRecord, RunState } from '../../shared/contracts.ts'
import { request } from '../api.ts'
import { message } from '../components/ui.tsx'
import { createRunLog } from './run-log.ts'
import type { RunLog } from './run-log.ts'

function isCurrent(next: Pick<Run, 'revision' | 'updatedAt'>, current: RunRecord) {
  if (next.revision !== undefined || current.revision !== undefined) return (next.revision ?? 0) >= (current.revision ?? 0)
  return next.updatedAt >= current.updatedAt
}

export function useRun(id: string) {
  const [record, setRecord] = useState<RunRecord | null>(null)
  const [turnRevision, setTurnRevision] = useState<number>()
  const [streamVersion, setStreamVersion] = useState(0)
  const [error, setError] = useState('')
  const [connected, setConnected] = useState(false)
  useEffect(() => {
    let disposed = false
    let es: EventSource | undefined
    let last = 0
    let frame = 0
    let batch: RunEvent[] = []
    function flush() {
      frame = 0
      const next = batch
      batch = []
      const states = next.filter(event => event.kind === 'state').map(event => event.data as RunState)
      if (states.length) setRecord(current => current && states.reduce<RunRecord>((latest, state) => {
        if (!isCurrent(state, latest) || !('attempts' in latest)) return latest
        const { context, task, error, archivedAt, ...status } = state
        if (archivedAt) return archivedRun({ ...latest, ...status }, archivedAt)
        const updatedTask = task && { title: task.title, hasCustomTitle: task.hasCustomTitle, goal: task.goal, goalImages: task.goalImages, taskType: task.taskType, brief: task.brief, details: task.details, dueDate: task.dueDate, taskPlan: task.taskPlan,
          apiFiles: task.apiFiles, apiExcluded: task.apiExcluded, extraResourceIds: task.extraResourceIds, workspaceDirectory: task.workspaceDirectory }
        return { ...latest, ...context, ...updatedTask, ...status, error: error ?? undefined, approvalMode: state.approvalMode, archivedAt: undefined }
      }, current))
      const latestTurn = next.findLast(event => event.kind === 'turn')
      if (latestTurn) setTurnRevision(latestTurn.seq)
    }
    void request<RunRecord | { record: RunRecord; cursor: number }>(`/runs/${id}?view=1`).then(snapshot => {
      if (disposed) return
      const { record: result, cursor } = 'record' in snapshot ? snapshot : { record: snapshot, cursor: 0 }
      setRecord(current => !current || isCurrent(result, current) ? result : current)
      if (result.archivedAt) return
      last = cursor
      es = new EventSource(`/api/runs/${id}/events?scope=meta&after=${cursor}`)
      es.onopen = () => setConnected(true)
      es.onerror = () => setConnected(false)
      es.onmessage = message => {
        const event = JSON.parse(message.data) as RunEvent
        if (event.seq <= last || (event.kind !== 'state' && event.kind !== 'turn')) return
        last = event.seq
        batch.push(event)
        if (!frame) frame = window.requestAnimationFrame(flush)
      }
    }).catch(error => { if (!disposed) setError(message(error)) })
    return () => { disposed = true; es?.close(); if (frame) window.cancelAnimationFrame(frame) }
  }, [id, streamVersion])
  function accept(next: RunRecord) {
    if (record && !isCurrent(next, record)) return
    setRecord(current => !current || isCurrent(next, current) ? next : current)
    if (record?.archivedAt && !next.archivedAt) setStreamVersion(version => version + 1)
  }
  const run = record && 'attempts' in record && !record.archivedAt ? record : null
  const archived = record?.archivedAt ? record : null
  return { run, archived, turnRevision, connected, error, accept }
}

type LogScope = 'timeline' | 'context' | 'tools' | 'test' | 'native'

export function useExecutionLog(id: string, scope: LogScope | undefined, stage: number, attempt: number, turn?: number, finished = false) {
  const query = scope && new URLSearchParams({ scope, stage: String(stage), attempt: String(attempt), ...(turn && { turn: String(turn) }) })
  const key = query && `${id}/events?${query}`
  const [state, setState] = useState<{ key: string; log?: RunLog; ready?: boolean; failed?: boolean }>()
  useEffect(() => {
    if (!key) { setState(undefined); return }
    setState({ key })
    const source = new EventSource(`/api/runs/${key}`)
    const log = createRunLog()
    let frame = 0
    let last = 0
    let batch: RunEvent[] = []
    function flush() {
      frame = 0
      if (!batch.length) return
      const next = log.append(batch)
      batch = []
      setState(current => ({ ...(current?.key === key && current), key: key!, log: next, failed: false }))
    }
    source.onmessage = message => {
      const event = JSON.parse(message.data) as RunEvent
      if (event.seq <= last) return
      last = event.seq
      batch.push(event)
      if (!frame) frame = requestAnimationFrame(flush)
    }
    source.addEventListener('ready', () => {
      if (frame) cancelAnimationFrame(frame)
      flush()
      setState(current => ({ ...(current?.key === key && current), key, ready: true, failed: false }))
      if (finished) source.close()
    })
    source.onopen = () => setState(current => ({ ...(current?.key === key && current), key, failed: false }))
    source.onerror = () => setState(current => ({ ...(current?.key === key && current), key, failed: true }))
    return () => { source.close(); if (frame) cancelAnimationFrame(frame) }
  }, [key, finished])
  return state?.key === key ? state : undefined
}
