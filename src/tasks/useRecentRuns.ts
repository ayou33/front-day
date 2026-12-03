import { useEffect, useState } from 'react'
import type { RunGroup } from '../../shared/contracts.ts'
import { read } from '../api.ts'
import { pollVisible } from '../poll-visible.ts'

const emptyRuns: RunGroup[] = []

export function useRecentRuns(projectId: string, iterationId: string, limit: number, dataDirectory: string) {
  const query = projectId ? new URLSearchParams({ projectId, limit: String(limit), ...(iterationId && { iterationId }) }).toString() : ''
  const key = JSON.stringify([dataDirectory, query])
  const [result, setResult] = useState<{ key: string; records: RunGroup[] }>()

  useEffect(() => {
    setResult(undefined)
    if (!query) return
    return pollVisible(async signal => {
      try {
        const records = await read<RunGroup[]>(`/runs/recent-groups?${query}`, signal)
        if (!signal.aborted) setResult({ key, records })
      } catch { /* Keep the most recent results until the next refresh. */ }
    })
  }, [key, query])

  return result?.key === key ? result.records : emptyRuns
}
