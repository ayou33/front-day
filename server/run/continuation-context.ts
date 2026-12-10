import { createHash } from 'node:crypto'
import { isApiExecutor } from '../../shared/contracts.ts'
import type { Attempt, Executor, Run, RunEvent, StageSnapshot } from '../../shared/contracts.ts'
import { continuationSession, sessionFrom, splitHandoff } from '../../shared/continuations.ts'
import type { ContextStamp, Handoff } from '../../shared/continuations.ts'
import { legacyIterationElements, projectFields } from '../../shared/context.ts'

export const resumeHistoryLimit = 24_000
export const resumeDeltaLimit = 6_000

export function excerpt(value: string | undefined, limit: number) {
  const text = value?.trim() ?? ''
  return text.length > limit ? text.slice(0, limit) + '…' : text
}

export function saveHandoff(attempt: Attempt, text: string) {
  const result = splitHandoff(text)
  if (!result.handoff) return text
  attempt.handoff = compactHandoff(result.handoff)
  return result.text || attempt.handoff.changes
}

function compactHandoff({ changes, constraints, files, verification }: Handoff): Handoff {
  return { changes: excerpt(changes, 650), constraints: excerpt(constraints, 420), files: excerpt(files, 380), verification: excerpt(verification, 380) }
}

export function compatibleSession(parent: Run, directory: string, stage?: StageSnapshot) {
  const source = continuationSession(parent)
  const engine = stage?.engine
  if (parent.project.directory !== directory || !source || !engine || stage.kind !== 'agent') return undefined
  return sameSessionEngine(source.engine, engine) ? source : undefined
}

export function sameSessionEngine(previous: Executor, engine: Executor) {
  return !isApiExecutor(engine) && !isApiExecutor(previous) && engine.id === previous.id && engine.provider === previous.provider
    && engine.executable === previous.executable && engine.model === previous.model && engine.mode === previous.mode
}

export function handoffText(parent: Run) {
  if (parent.status === 'interrupted') {
    const stage = parent.stages[parent.stageIndex]
    const attempt = parent.attempts[parent.stageIndex]?.at(-1)
    const latestOutput = attempt?.handoff?.changes || splitHandoff(attempt?.output ?? '').text
    const files = attempt?.fileChanges
    const test = attempt?.test
    return [
      `原任务：${excerpt(parent.title, 150)}`,
      `原目标：${excerpt(parent.goal || parent.title, 600)}`,
      `中断阶段：${stage?.name ?? '任务执行'}。请先检查当前工作区，再继续未完成的工作。`,
      latestOutput && `已保存的输出：${excerpt(latestOutput, 650)}`,
      files && files.coverage !== 'unavailable'
        ? `已记录文件改动：${files.total} 项。${excerpt(files.files.slice(0, 8).map(file => file.path).join('、'), 380)}`
        : '该阶段的文件改动尚未核对。',
      test ? `已记录测试退出码：${test.code ?? '未知'}` : '该阶段没有测试结果。',
    ].filter(Boolean).join('\n')
  }
  const previous = sessionFrom(parent)?.attempt ?? parent.attempts.flat().findLast(item => item.status === 'succeeded' && item.output)
  const output = splitHandoff(previous?.output ?? '')
  const summary: Handoff = previous?.handoff ?? (output.handoff && compactHandoff(output.handoff)) ?? {
    changes: excerpt(output.text, 650) || excerpt(parent.goal ?? parent.title, 250),
    constraints: excerpt(parent.project.context?.constraints, 420),
    files: excerpt(output.text.match(/`[^`\n]*[\/\\][^`\n]*`/g)?.slice(0, 6).join('、'), 380),
    verification: '',
  }
  const tests = parent.stages.flatMap((stage, index) => {
    const attempt = parent.attempts[index]?.findLast(item => item.status === 'succeeded' && item.test)
    return attempt?.test ? [`${stage.name} · 退出码 ${attempt.test.code ?? '未知'}`] : []
  }).join('；')
  return [
    `原任务：${excerpt(parent.title, 150)}`,
    `已完成：${summary.changes || '详见工作区现有改动'}`,
    `关键约束：${summary.constraints || '查阅当前任务的约束'}`,
    `相关文件：${summary.files || '根据本次目标定位'}`,
    `验证结果：${[summary.verification, excerpt(tests, 300)].filter(Boolean).join('；') || '原任务未记录验证结论，执行时请核实'}`,
  ].join('\n')
}

export function readOnlyOutputs(parent: Run, events: RunEvent[]) {
  return parent.stages.flatMap((stage, index) => {
    if (stage.kind !== 'agent' || !stage.engine || stage.engine.mode === 'agent') return []
    for (const attempt of [...(parent.attempts[index] ?? [])].reverse()) {
      const label = `只读产出 · ${stage.name} · 第 ${attempt.number} 次尝试`
      const id = `output:${index}:${attempt.number}`
      const turns = events.flatMap(event => {
        if (event.stageIndex !== index || event.attempt !== attempt.number || event.kind !== 'turn' || event.name !== 'finished') return []
        const data = event.data as { status?: string; text?: string; turn?: number } | undefined
        const value = data?.status === 'succeeded' && typeof data.text === 'string' ? splitHandoff(data.text).text : ''
        return value.trim() ? [{ id: `${id}:${data?.turn ?? event.seq}`, label, value }] : []
      })
      if (turns.length) return turns.map((turn, i) => turns.length === 1 ? turn : { ...turn, label: `${label} · 第 ${i + 1} 份输出` })
      const value = splitHandoff(attempt.output ?? '').text
      if (value.trim()) return [{ id, label, value }]
    }
    return []
  })
}

export type ContextEntry = { id: string; label: string; value: string; version?: string }

export function projectEntries(run: Pick<Run, 'project' | 'iteration'>): ContextEntry[] {
  return [
    { id: 'project:name', label: '项目名称', value: run.project.name },
    { id: 'project:description', label: '项目说明', value: run.project.description },
    ...projectFields.map(({ key, label }) => ({ id: `project:${key}`, label, value: run.project.context?.[key] ?? '' })),
    { id: 'project:test', label: '项目测试命令', value: run.project.testCommand ? JSON.stringify(run.project.testCommand) : '' },
    { id: 'iteration:name', label: '迭代名称', value: run.iteration?.name ?? '' },
    { id: 'iteration:description', label: '迭代说明', value: run.iteration?.description ?? '' },
    ...legacyIterationElements(run.iteration).map(({ name, value }) => ({ id: `iteration:${name}`, label: name, value })),
  ].filter(entry => entry.value.trim())
}

export function stamp(entry: ContextEntry): ContextStamp {
  return { id: entry.id, label: entry.label, digest: createHash('sha256').update(JSON.stringify([entry.label, entry.value, entry.version])).digest('hex') }
}

export function contextChanges(current: ContextEntry[], previous: ContextStamp[]) {
  const before = new Map(previous.map(item => [item.id, item]))
  const changed = current.filter(entry => before.get(entry.id)?.digest !== stamp(entry).digest)
  const currentIds = new Set(current.map(item => item.id))
  const removed = previous.filter(item => !currentIds.has(item.id))
  return { changed, removed }
}
