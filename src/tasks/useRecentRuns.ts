import { useEffect, useState } from 'react'
import type { RecentProjectTasks, RunGroup } from '../../shared/contracts.ts'
import { read } from '../api.ts'
import { pollVisible } from '../poll-visible.ts'

const emptyRuns: RunGroup[] = []
const emptyProjectTasks: RecentProjectTasks = {}

export function useRecentRuns(projectId: string, iterationId: string, limit: number, dataDirectory: string) {
  const query = projectId ? new URLSearchParams({ projectId, limit: String(limit), ...(iterationId && { iterationId }) }).toString() : ''
  return useRecentRunData(query, dataDirectory, emptyRuns)
}

export function useRecentProjectTasks(enabled: boolean, dataDirectory: string) {
  return useRecentRunData(enabled ? 'scope=overview&limit=5' : '', dataDirectory, emptyProjectTasks)
}

function useRecentRunData<T>(query: string, dataDirectory: string, empty: T) {
  const key = JSON.stringify([dataDirectory, query])
  const [result, setResult] = useState<{ key: string; records: T }>()

  useEffect(() => {
    setResult(undefined)
    if (!query) return
    return pollVisible(async signal => {
      try {
        const records = await read<T>(`/runs/recent-groups?${query}`, signal)
        if (!signal.aborted) setResult({ key, records })
      } catch { /* Keep the most recent results until the next refresh. */ }
    })
  }, [key, query])

  return result?.key === key ? result.records : empty
}
