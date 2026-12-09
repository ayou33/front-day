import type { RunEvent } from '../../shared/contracts.ts'
import { createTimeline, cursorPlanApproval, details, textOf } from './run-text.ts'

type RawChunk = { previous?: RawChunk; events: RunEvent[] }
const makeBucket = () => ({ timeline: createTimeline(), raw: undefined as RawChunk | undefined })
type Bucket = ReturnType<typeof makeBucket>
export type RunActivity = 'thinking' | 'output' | 'executing'
type Stage = { all: Bucket; active?: { seq: number; log: Bucket }; latestTurn?: RunEvent; firstInput?: RunEvent; activity?: RunActivity }

function activityFromEvent(event: RunEvent): RunActivity | undefined {
  if (event.kind === 'agent_text' && textOf(details(event.data).text)) return 'output'
  if (event.kind !== 'agent_item') return
  if (event.name === 'agent_thought_chunk') return 'thinking'
  if (event.name === 'item/started') return details(event.data).type === 'reasoning' ? 'thinking' : 'executing'
  if (event.name === 'tool_call' || event.name === 'tool_call_update' || event.name.endsWith('/outputDelta')) return 'executing'
}

export function stageLogKey(stage: number, attempt: number) { return `stage:${stage}:${attempt}` }
export function turnLogKey(seq: number) { return `turn:${seq}` }

export function rawLogEvents(chunk?: RawChunk) {
  const chunks: RunEvent[][] = []
  for (let current = chunk; current; current = current.previous) chunks.push(current.events)
  return chunks.reverse().flat()
}

export function createRunLog() {
  const stages = new Map<string, Stage>()
  const logs = new Map<string, { frames: ReturnType<Bucket['timeline']['read']>; raw?: RawChunk; latestTurn?: RunEvent; firstInput?: RunEvent; activity?: RunActivity }>()
  let turnRevision: number | undefined

  function append(events: RunEvent[]) {
    const changed = new Map<string, { bucket: Bucket; raw: RunEvent[]; stage?: Stage }>()
    function add(key: string, bucket: Bucket, event: RunEvent, stage?: Stage) {
      let update = changed.get(key)
      if (!update) {
        update = { bucket, raw: [], stage }
        changed.set(key, update)
      }
      if (event.kind === 'native') update.raw.push(event)
      else bucket.timeline.append(event)
    }
    for (const event of events) {
      if (event.kind === 'state' && !cursorPlanApproval(event)) continue
      const key = stageLogKey(event.stageIndex, event.attempt)
      let stage = stages.get(key)
      if (!stage) {
        stage = { all: makeBucket() }
        stages.set(key, stage)
      }
      if (event.kind === 'input' && event.name !== '补充消息') stage.firstInput ??= event
      add(key, stage.all, event, stage)
      if (event.kind === 'turn') {
        turnRevision = event.seq
        if (event.name === 'started') {
          stage.latestTurn = event
          stage.active = { seq: event.seq, log: makeBucket() }
          stage.activity = 'thinking'
          continue
        }
        if (event.name === 'finished') {
          stage.latestTurn = event
          if (Number(details(event.data).turn) === stage.active?.seq) {
            stage.active = undefined
            stage.activity = undefined
          }
          continue
        }
      }
      if (stage.active) {
        stage.activity = activityFromEvent(event) ?? stage.activity
        add(turnLogKey(stage.active.seq), stage.active.log, event)
      }
    }
    for (const [key, { bucket, raw, stage }] of changed) {
      if (raw.length) bucket.raw = { previous: bucket.raw, events: raw }
      logs.set(key, { frames: bucket.timeline.read(), raw: bucket.raw, latestTurn: stage?.latestTurn,
        firstInput: stage?.firstInput, activity: stage?.activity })
    }
    return { logs: new Map(logs), turnRevision }
  }

  return { append }
}

export type RunLog = ReturnType<ReturnType<typeof createRunLog>['append']>
