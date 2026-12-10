import type { Run } from '../../shared/contracts.ts'
import type { DeliveryItem, TaskDelivery } from '../../shared/task-review.ts'

export function isActiveContinuation(run: Pick<Run, 'status' | 'archivedAt'>) {
  return !run.archivedAt && run.status !== 'saved' && run.status !== 'stopped'
}

export function verificationBlockers(run: Pick<Run, 'id' | 'stages' | 'attempts'>): TaskDelivery['blockers'] {
  return run.stages.flatMap((stage, index) => {
    const attempt = run.attempts[index]?.at(-1)
    const acceptance = attempt?.acceptance
    if (!attempt || !acceptance || !(acceptance.status === 'failed' || acceptance.status === 'blocked'
      || acceptance.status === 'unchecked' && !!stage.acceptance)) return []
    return [{
      runId: run.id, stage: index, attempt: attempt.number, name: stage.name, message: acceptance.message,
      kind: attempt.test ? 'test' : attempt.fileChanges || acceptance.files?.length ? 'files' : 'timeline',
    }]
  })
}

// Runs are supplied newest first. Only a continuation linked to the same checklist item may replace its result.
export function taskChainDelivery(root: Run, runs: Run[], selected?: Run): TaskDelivery {
  const continuations = new Map<string, Map<string, Run>>()
  for (const run of runs) {
    const link = run.continuation
    if (!link?.reviewItemId || !isActiveContinuation(run)) continue
    const children = continuations.get(link.parentId) ?? new Map<string, Run>()
    if (!children.has(link.reviewItemId)) children.set(link.reviewItemId, run)
    continuations.set(link.parentId, children)
  }
  const evidenceRuns = new Set([root])
  if (selected?.status === 'succeeded' && !selected.continuation?.reviewItemId) evidenceRuns.add(selected)
  const items: DeliveryItem[] = (root.reviewItems ?? []).map(item => {
    let run = root
    let current = item
    const seen = new Set([root.id])
    while (run.status === 'succeeded') {
      const child = continuations.get(run.id)?.get(item.id)
      if (!child || seen.has(child.id)) break
      const review = child.reviewItems?.find(candidate => candidate.id === item.id)
      if (!review) break
      seen.add(child.id)
      run = child
      current = review
    }
    evidenceRuns.add(run)
    return { id: item.id, text: item.text, runId: run.id, runStatus: run.status,
      review: run.status === 'succeeded' ? current.review : undefined }
  })
  return { rootId: root.id, items, blockers: [...evidenceRuns].flatMap(verificationBlockers) }
}
