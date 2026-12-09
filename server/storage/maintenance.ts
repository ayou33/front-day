import { statSync } from 'node:fs'
import { dirname } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { terminalStatuses } from '../../shared/contracts.ts'
import type { StorageCleanupKind, StorageUsage } from '../../shared/storage-management.ts'
import { disposableNativeEventFilter } from './event-blocks.ts'

const finishedRuns = 'SELECT id FROM run_summaries WHERE status IN (SELECT value FROM json_each(?))'
const statuses = JSON.stringify([...terminalStatuses])
const sources = {
  'native-events': [
    { table: 'run_native_event_blocks', where: `run_id IN (${finishedRuns})`, size: 'length(payload)' },
    { table: 'run_events', where: `run_id IN (${finishedRuns}) AND (${disposableNativeEventFilter})`,
      size: 'length(CAST(json AS BLOB))' },
  ],
  'file-previews': [
    { table: 'run_file_previews', where: `run_id IN (${finishedRuns})`, size: 'length(CAST(json AS BLOB))' },
  ],
} satisfies Record<StorageCleanupKind, { table: string; where: string; size: string }[]>

export function storageUsage(db: DatabaseSync, filename: string): StorageUsage {
  function measure(kind: StorageCleanupKind) {
    let records = 0
    let bytes = 0
    for (const { table, where, size } of sources[kind]) {
      const row = db.prepare(`SELECT count(*) AS records, coalesce(sum(${size}), 0) AS bytes FROM ${table} WHERE ${where}`).get(statuses)!
      records += Number(row.records)
      bytes += Number(row.bytes)
    }
    return { records, bytes }
  }
  const pages = db.prepare('PRAGMA freelist_count').get()!
  const page = db.prepare('PRAGMA page_size').get()!
  return {
    dataDirectory: dirname(filename),
    databaseBytes: statSync(filename, { throwIfNoEntry: false })?.size ?? 0,
    walBytes: statSync(`${filename}-wal`, { throwIfNoEntry: false })?.size ?? 0,
    reusableBytes: Number(pages.freelist_count) * Number(page.page_size),
    cleanup: { 'native-events': measure('native-events'), 'file-previews': measure('file-previews') },
  }
}

// The caller deletes all selected categories in one transaction.
export function deleteOptionalStorage(db: DatabaseSync, kinds: StorageCleanupKind[]) {
  let deleted = 0
  for (const kind of new Set(kinds)) {
    for (const { table, where } of sources[kind]) {
      deleted += Number(db.prepare(`DELETE FROM ${table} WHERE ${where}`).run(statuses).changes)
    }
  }
  return deleted
}
