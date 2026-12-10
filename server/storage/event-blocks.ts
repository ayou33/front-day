import type { DatabaseSync } from 'node:sqlite'
import { brotliCompressSync, brotliDecompressSync, constants, gunzipSync, gzipSync } from 'node:zlib'
import type { EventKind, RunEvent } from '../../shared/contracts.ts'
import { parse } from './parse.ts'

export const sessionUsageFilter = `json_extract(json, '$.kind') = 'native'
  AND (json_extract(json, '$.name') = 'thread/tokenUsage/updated'
    OR (json_extract(json, '$.name') = 'session/update'
      AND json_extract(json, '$.data.update.sessionUpdate') = 'usage_update'))`

export const disposableNativeEventFilter = `json_extract(json, '$.kind') = 'native'
  AND json_extract(json, '$.name') IS NOT 'turn/completed'
  AND NOT coalesce((${sessionUsageFilter}), 0)`

const blockFormats = {
  native: { table: 'run_native_event_blocks', filter: disposableNativeEventFilter, maxEvents: 256, maxBytes: 256 * 1024,
    compress: gzipSync, decompress: gunzipSync },
  display: { table: 'run_display_event_blocks', filter: "json_extract(json, '$.kind') IN ('agent_text', 'agent_item')",
    maxEvents: 1024, maxBytes: 1024 * 1024, decompress: brotliDecompressSync,
    compress: (input: string) => brotliCompressSync(input, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }) },
}
type BlockKind = keyof typeof blockFormats
export type EventSelection = { kinds?: EventKind[]; stage?: number; attempt?: number; through?: number }

export function selectedEvent(event: RunEvent, selection: EventSelection) {
  return (!selection.kinds || selection.kinds.includes(event.kind))
    && (selection.stage === undefined || event.stageIndex === selection.stage && event.attempt === selection.attempt)
    && (selection.through === undefined || event.seq <= selection.through)
}

// The caller owns the transaction that moves each event out of the live table.
export function packRunEvents(db: DatabaseSync, runId: string) {
  packEvents(db, runId, 'native')
  packEvents(db, runId, 'display')
}

function packEvents(db: DatabaseSync, runId: string, kind: BlockKind) {
  const { table, filter, maxEvents, maxBytes, compress } = blockFormats[kind]
  let after = Number(db.prepare(`SELECT max(last_seq) AS seq FROM ${table} WHERE run_id = ?`).get(runId)?.seq ?? 0)
  const select = db.prepare(`SELECT seq, json FROM run_events WHERE run_id = ? AND seq > ?
    AND (${filter})
    ORDER BY seq LIMIT ?`)
  const insert = db.prepare(`INSERT INTO ${table} (run_id, last_seq, payload) VALUES (?, ?, ?)`)
  const remove = db.prepare('DELETE FROM run_events WHERE seq IN (SELECT value FROM json_each(?))')
  const addHistorySize = kind === 'display' ? db.prepare(`
    INSERT INTO run_display_event_sizes (run_id, stage, attempt, chars)
    SELECT run_id, json_extract(json, '$.stageIndex'), json_extract(json, '$.attempt'), sum(length(json))
    FROM run_events WHERE seq IN (SELECT value FROM json_each(?))
      AND json_type(json, '$.stageIndex') IN ('integer', 'real')
      AND json_type(json, '$.attempt') IN ('integer', 'real')
    GROUP BY 1, 2, 3
    ON CONFLICT (run_id, stage, attempt) DO UPDATE SET chars = chars + excluded.chars
  `) : undefined

  let entries: string[] = []
  let sequences: number[] = []
  let bytes = 0
  function flush() {
    if (!entries.length) return
    insert.run(runId, sequences.at(-1)!, compress(`[${entries.join(',')}]`))
    const ids = JSON.stringify(sequences)
    addHistorySize?.run(ids)
    remove.run(ids)
    entries = []
    sequences = []
    bytes = 0
  }

  for (;;) {
    const rows = select.all(runId, after, maxEvents)
    for (const row of rows) {
      after = Number(row.seq)
      const entry = `[${after},${String(row.json)}]`
      const size = Buffer.byteLength(entry) + 1
      if (bytes + size > maxBytes) flush()
      entries.push(entry)
      sequences.push(after)
      bytes += size
      if (entries.length === maxEvents) flush()
    }
    if (rows.length < maxEvents) break
  }
  flush()
}

function* readLiveEvents(db: DatabaseSync, runId: string, after: number, selection: EventSelection): Generator<RunEvent, void> {
  const conditions = ['run_id = ?', 'seq > ?']
  const bindings: (number | string)[] = [runId, after]
  if (selection.through !== undefined) { conditions.push('seq <= ?'); bindings.push(selection.through) }
  if (selection.stage !== undefined) {
    conditions.push("json_extract(json, '$.stageIndex') = ? AND json_extract(json, '$.attempt') = ?")
    bindings.push(selection.stage, selection.attempt!)
  }
  if (selection.kinds) {
    conditions.push(`json_extract(json, '$.kind') IN (${selection.kinds.map(() => '?').join(',')})`)
    bindings.push(...selection.kinds)
  }
  const select = db.prepare(`SELECT seq, json FROM run_events WHERE ${conditions.join(' AND ')} ORDER BY seq`)
  for (const row of select.iterate(...bindings)) yield { ...parse<RunEvent>(row), seq: Number(row.seq) }
}

function* readPackedEvents(db: DatabaseSync, runId: string, after: number, kind: BlockKind, selection: EventSelection): Generator<RunEvent, void> {
  const { table, decompress } = blockFormats[kind]
  const blocks = db.prepare(`SELECT last_seq, payload FROM ${table} WHERE run_id = ? AND last_seq > ? ORDER BY last_seq`)
  for (const row of blocks.iterate(runId, after)) {
    const entries = JSON.parse(decompress(row.payload as Uint8Array).toString()) as [number, Omit<RunEvent, 'seq'>][]
    for (const [seq, event] of entries) {
      if (selection.through !== undefined && seq > selection.through) return
      if (seq > after && selectedEvent({ ...event, seq }, selection)) yield { ...event, seq }
    }
    if (selection.through !== undefined && Number(row.last_seq) >= selection.through) return
  }
}

export function readEventPage(db: DatabaseSync, runId: string, after: number, limit: number, selection: EventSelection = {}): RunEvent[] {
  if (limit === 0 || selection.through !== undefined && after >= selection.through) return []
  const streams = [readLiveEvents(db, runId, after, selection)]
  if (!selection.kinds || selection.kinds.includes('native')) streams.push(readPackedEvents(db, runId, after, 'native', selection))
  if (!selection.kinds || selection.kinds.includes('agent_text') || selection.kinds.includes('agent_item')) {
    streams.push(readPackedEvents(db, runId, after, 'display', selection))
  }
  const result: RunEvent[] = []
  try {
    const next = streams.map(stream => stream.next().value)
    while (result.length !== limit) {
      let first = -1
      for (let index = 0; index < next.length; index++) {
        const event = next[index]
        if (event && (first === -1 || event.seq < next[first]!.seq)) first = index
      }
      if (first === -1) break
      result.push(next[first]!)
      if (result.length === limit) break
      next[first] = streams[first].next().value
    }
    return result
  } finally {
    for (const stream of streams) stream.return(undefined)
  }
}
