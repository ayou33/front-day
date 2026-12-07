import { isApiExecutor } from '../../shared/contracts.ts'
import type { Run } from '../../shared/contracts.ts'
import { sessionFrom } from '../../shared/continuations.ts'
import type { SessionContextUsage } from '../../shared/continuations.ts'
import { object } from '../rpc.ts'
import type { Store } from '../storage/index.ts'

const tokenCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

export function sessionContextUsage(store: Store, run: Run): SessionContextUsage {
  const source = sessionFrom(run)
  if (!source || isApiExecutor(source.engine) || run.status !== 'succeeded') return { source: 'unavailable' }
  const { attempt, index, engine } = source
  const codex = engine.provider === 'codex'
  for (const event of store.sessionUsageEvents(run.id, index, attempt.number)) {
    const data = object(event.data)
    if (codex ? event.name !== 'thread/tokenUsage/updated' || data.threadId !== attempt.sessionId
      : event.name !== 'session/update' || data.sessionId !== attempt.sessionId) continue
    const usage = object(codex ? data.tokenUsage : data.update)
    const used = codex ? object(usage.last).totalTokens : usage.used
    const limit = codex ? usage.modelContextWindow : usage.size
    if (tokenCount(used)) return { source: 'reported', used, ...(tokenCount(limit) && limit > 0 && { limit }) }
  }

  const chars = attempt.historyChars ?? store.attemptHistorySize(run.id, index, attempt.number)
  // Recorded payload sizes are a rough proxy and cannot reflect engine-side compaction.
  return chars > 0 ? { source: 'estimated', used: Math.ceil(chars / 3) } : { source: 'unavailable' }
}
