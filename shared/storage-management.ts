export const storageCleanupKinds = ['native-events', 'file-previews'] as const
export type StorageCleanupKind = typeof storageCleanupKinds[number]

export type StorageUsage = {
  dataDirectory: string
  databaseBytes: number
  walBytes: number
  reusableBytes: number
  cleanup: Record<StorageCleanupKind, { records: number; bytes: number }>
}

export type StorageCleanupResult = { usage: StorageUsage; deleted: number }
export type StorageCompactResult = { usage: StorageUsage; checkpointPending: boolean }
export type StorageBackupResult = {
  directory: string
  preferencesFile: string
  counts: { projects: number; runs: number; templates: number; credentials: number }
}
