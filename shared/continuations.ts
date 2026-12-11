import type { Run } from './contracts.ts'

export const continuationModes = ['auto', 'resume', 'handoff', 'fork'] as const
export type ContinuationMode = typeof continuationModes[number]
export type SessionContextUsage =
  | { source: 'reported'; used: number; limit?: number }
  | { source: 'estimated'; used: number }
  | { source: 'unavailable' }

export const continuationLabels: Record<ContinuationMode, string> = {
  auto: '自动选择', resume: '继续当前会话', handoff: '用交接摘要开启新会话', fork: '从此轮创建分支',
}

export function handoffRetrySource(run: Run) {
  if (run.status !== 'failed' || run.stageIndex !== 0 || run.continuation?.mode !== 'resume') return
  const attempt = run.attempts[0]?.at(-1)
  if (attempt?.status === 'failed' && !attempt.sessionId) return run.continuation
}

export function sessionFrom(run: Run) {
  for (let index = run.stages.length - 1; index >= 0; index--) {
    const stage = run.stages[index]
    const attempt = run.attempts[index]?.findLast(item => item.status === 'succeeded' && item.sessionId)
    if (stage.kind === 'agent' && stage.engine && attempt) return { index, stage, engine: stage.engine, attempt }
  }
}

export function interruptedSession(run: Run) {
  if (run.status !== 'interrupted') return
  const index = run.stageIndex
  const stage = run.stages[index]
  const attempt = run.attempts[index]?.at(-1)
  if (stage?.kind === 'agent' && stage.engine && attempt?.sessionId
    && (attempt.status === 'interrupted' || attempt.status === 'succeeded')) return { index, stage, engine: stage.engine, attempt }
}

export function continuationSession(run: Run) {
  return run.status === 'interrupted' ? interruptedSession(run) : sessionFrom(run)
}

export type Handoff = { changes: string; constraints: string; files: string; verification: string }
export type ContextStamp = { id: string; label: string; digest: string }

function handoffField(value: unknown) {
  if (typeof value === 'string') return value
  if (Array.isArray(value) && value.every(item => typeof item === 'string')) return value.join('、')
}

export function splitHandoff(text: string): { text: string; handoff?: Handoff } {
  let handoff: Handoff | undefined
  const body = text.replace(/<(octoday-handoff|front-day-handoff)>\s*([\s\S]*?)\s*<\/\1>/gi, (block, _tag: string, json: string) => {
    try {
      const payload = json.trim().replace(/^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i, '$1')
      const parsed = JSON.parse(payload) as Record<string, unknown>
      const changes = handoffField(parsed.changes)
      const constraints = handoffField(parsed.constraints)
      const files = handoffField(parsed.files)
      const verification = handoffField(parsed.verification)
      if (changes === undefined || constraints === undefined || files === undefined || verification === undefined) return block
      handoff = { changes, constraints, files, verification }
      return '\n\n'
    } catch { return block }
  })
  return handoff ? { text: body.trim(), handoff } : { text }
}
