import { promptInstructions, promptTemplateDetail } from './prompts/templates.ts'
import { createHash, randomUUID } from 'node:crypto'
import { open } from 'node:fs/promises'
import { z } from 'zod'
import { canArchiveTask } from '../shared/contracts.ts'
import type { ConversationTurn, Project, Run } from '../shared/contracts.ts'
import { apiGuideSourceRestricted, canShareGuide } from '../shared/agent-guides.ts'
import { usesProjectFiles } from '../shared/task-context.ts'
import { experienceRuleSchema } from '../shared/project-experience-schemas.ts'
import type { experienceSourceSchema, experienceUpdateSchema } from '../shared/project-experience-schemas.ts'
import { experiencePromptBudget, experiencePromptLimit } from '../shared/project-experiences.ts'
import type { AppliedExperience, ExperienceFeedback, ExperienceOrigin, ExperienceRule, ExperienceSource, ProjectExperience } from '../shared/project-experiences.ts'
import { HttpError } from './errors.ts'
import { object, string } from './rpc.ts'
import type { TextGenerator } from './executors/api/model.ts'
import { resolveGuideFile, resolveGuideScope } from './resources/guide-files.ts'
import type { Store } from './storage/index.ts'
import { parse } from './storage/parse.ts'
import { conversation, conversationTurns } from './run/conversation-branches.ts'

type StoredExperience = Omit<ProjectExperience, 'feedback'> & { awaitingEvidence?: true }
type SourceId = z.infer<typeof experienceSourceSchema>

export function experienceProject(store: Store, id: string, writable = false) {
  const project = store.getConfig('projects', id)
  if (!project) throw new HttpError(404, '找不到项目')
  if (writable && project.archivedAt) throw new HttpError(409, '请先恢复归档项目')
  return project
}

function storedExperiences(store: Store, projectId?: string) {
  return store.db.prepare('SELECT json FROM project_experiences WHERE (? IS NULL OR project_id = ?) ORDER BY updated_at DESC, id')
    .all(projectId ?? null, projectId ?? null).map(parse<StoredExperience>)
}

export function pendingExperienceCount(store: Store): number {
  const row = store.db.prepare(`SELECT COUNT(*) AS count FROM project_experiences
    WHERE json_extract(json, '$.status') = 'pending'`).get()
  return Number(row?.count ?? 0)
}

export function listProjectExperiences(store: Store, projectId?: string): ProjectExperience[] {
  if (projectId) experienceProject(store, projectId)
  const counts = store.db.prepare(`WITH latest_feedback AS (
    SELECT f.experience_id, f.value, ROW_NUMBER() OVER (PARTITION BY f.experience_id, f.run_id ORDER BY f.revision DESC) AS position
    FROM project_experience_feedback f JOIN project_experiences e ON e.id = f.experience_id
    WHERE (? IS NULL OR e.project_id = ?)
      AND f.revision = COALESCE(json_extract(e.json, '$.contentRevision'), json_extract(e.json, '$.revision'))
  ) SELECT experience_id, value, COUNT(*) AS count FROM latest_feedback WHERE position = 1 GROUP BY experience_id, value`).all(projectId ?? null, projectId ?? null)
  const feedback = new Map<string, ProjectExperience['feedback']>()
  for (const row of counts) {
    const id = String(row.experience_id)
    const current = feedback.get(id) ?? { helpful: 0, inapplicable: 0 }
    if (row.value === 'helpful' || row.value === 'inapplicable') current[row.value] = Number(row.count)
    feedback.set(id, current)
  }
  return storedExperiences(store, projectId).map(item => ({ ...item, feedback: feedback.get(item.id) ?? { helpful: 0, inapplicable: 0 } }))
}

function fingerprint({ text, iterationId, taskType }: ExperienceRule) {
  const normalized = text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').replace(/[。.!！]+$/, '').trim()
  return createHash('sha256').update(JSON.stringify([iterationId ?? '', taskType ?? '', normalized])).digest('hex')
}

function writeDraft(store: Store, projectId: string, rule: ExperienceRule, sources: ExperienceSource[], guideNote?: string,
  status: StoredExperience['status'] = 'pending', awaitingEvidence?: true) {
  const draft: StoredExperience = { ...rule, id: randomUUID(), projectId, status, revision: 1, sources, guideNote, awaitingEvidence }
  const result = store.db.prepare(`INSERT INTO project_experiences VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_id, fingerprint) DO NOTHING`)
    .run(draft.id, projectId, draft.iterationId ?? null, fingerprint(draft), new Date().toISOString(), JSON.stringify(draft))
  return Number(result.changes)
}

function writableIteration(store: Store, projectId: string, iterationId?: string) {
  if (!iterationId) return
  const iteration = store.getConfig('iterations', iterationId)
  if (iteration?.projectId !== projectId || iteration.archivedAt) throw new HttpError(409, '请选择该项目下未归档的迭代')
}

export function updateExperience(store: Store, projectId: string | undefined, id: string, input: z.infer<typeof experienceUpdateSchema>) {
  const row = store.db.prepare('SELECT json FROM project_experiences WHERE (? IS NULL OR project_id = ?) AND id = ?')
    .get(projectId ?? null, projectId ?? null, id)
  if (!row) throw new HttpError(404, '找不到项目经验')
  const current = parse<StoredExperience>(row)
  if (input.revision !== current.revision) throw new HttpError(409, '经验已变更，请刷新后重试')
  const target = input.global ? '' : input.projectId ?? current.projectId
  if (!target && input.status === 'active' && containsSensitiveText(input.text)) throw new HttpError(409, '请先移除经验中的疑似凭据信息')
  const iterationId = target ? input.iterationId : undefined
  if (target && (input.status === 'active' || target !== current.projectId || iterationId !== current.iterationId)) {
    experienceProject(store, target, true)
    writableIteration(store, target, iterationId)
  }
  const revision = current.revision + 1
  const preserveVersion = current.status !== 'pending' && input.text === current.text && current.projectId === target
    && current.iterationId === iterationId && current.taskType === input.taskType
  const updated: StoredExperience = { ...current, text: input.text, status: input.status, projectId: target, iterationId, awaitingEvidence: undefined,
    taskType: input.taskType, revision, contentRevision: preserveVersion ? current.contentRevision ?? current.revision : revision }
  const key = fingerprint(updated)
  if (store.db.prepare('SELECT 1 FROM project_experiences WHERE project_id = ? AND fingerprint = ? AND id <> ?').get(target, key, id)) {
    throw new HttpError(409, '已有同范围、同正文的经验')
  }
  store.db.prepare('UPDATE project_experiences SET project_id = ?, iteration_id = ?, fingerprint = ?, updated_at = ?, json = ? WHERE id = ?')
    .run(target, iterationId ?? null, key, new Date().toISOString(), JSON.stringify(updated), id)
  return { ok: true }
}

export function deleteExperience(store: Store, id: string, revision: number) {
  const result = store.db.prepare(`DELETE FROM project_experiences WHERE id = ?
    AND json_extract(json, '$.status') IN ('pending', 'dismissed', 'disabled')
    AND json_extract(json, '$.revision') = ?`).run(id, revision)
  if (result.changes) return { ok: true }
  const row = store.db.prepare('SELECT json FROM project_experiences WHERE id = ?').get(id)
  if (!row) throw new HttpError(404, '找不到项目经验')
  if (parse<StoredExperience>(row).status === 'active') throw new HttpError(409, '请先停用经验，再删除')
  throw new HttpError(409, '经验已变更，请关闭编辑后重试')
}

function runSources(store: Store, run: Run): ExperienceSource[] {
  const rootId = store.runRootId(run.id) ?? run.id
  const base = { runId: run.id, rootId, title: run.title, iterationId: run.iteration?.id, taskType: run.taskType || undefined }
  const events = store.db.prepare(`SELECT seq, COALESCE(json_extract(json, '$.data.turn'), seq) AS turn,
    json_extract(json, '$.data.text') AS text FROM run_events WHERE run_id = ?
    AND json_extract(json, '$.kind') = 'turn' AND (json_extract(json, '$.name') = 'supplement'
      OR (json_extract(json, '$.name') = 'started' AND json_extract(json, '$.data.followup') IS NOT NULL))
    ORDER BY seq DESC LIMIT 30`).all(run.id)
  const sources: ExperienceSource[] = events.flatMap(({ seq, turn, text }) => typeof text === 'string' && text.trim()
    ? [{ ...base, seq: Number(seq), turn: Number(turn), text: text.trim().slice(0, 1600).toWellFormed() }] : [])
  if (run.continuation && run.goal?.trim()) sources.unshift({ ...base, text: run.goal.trim().slice(0, 1600).toWellFormed() })
  return sources
}

function agentSummary(source: string | undefined) {
  if (!source) return ''
  const safe = safeAgentText(source)
  return (safe.length <= 1200 ? safe : `${safe.slice(0, 600)}\n…\n${safe.slice(-596)}`).toWellFormed()
}

function safeAgentText(source: string) {
  return source.split(/(?<=[。！？])|\r?\n/).filter(part => !containsSensitiveText(part)).join('\n').trim()
}

function agentProgress(store: Store, turn: ConversationTurn) {
  if (turn.legacy || turn.seq === undefined || turn.end === undefined) return
  const messages = new Map<unknown, string>()
  const selection = { stage: turn.stage, attempt: turn.attempt, through: turn.end }
  let after = turn.seq
  for (;;) {
    const events = store.history(turn.runId, after, 500, { ...selection, kinds: ['agent_text'] })
    if (!events.length) break
    for (const event of events) {
      const data = object(event.data)
      const id = data.id ?? turn.id
      const text = string(data.text)
      messages.set(id, data.replace ? text : (messages.get(id) ?? '') + text)
    }
    after = events.at(-1)!.seq
  }
  const reply = turn.reply?.trim()
  const progress = [...messages.values()].map(message => {
    // Some engines stream intermediate messages and the final reply under one ID.
    const text = reply && message.trimEnd().endsWith(reply) ? message.trimEnd().slice(0, -reply.length) : message
    return safeAgentText(text.replace(/```[\s\S]*?(?:```|$)/g, ''))
  }).filter(Boolean).join('\n\n')
  return progress.length > 2400 ? `${progress.slice(0, 1198)}\n…\n${progress.slice(-1199)}`.toWellFormed()
    : progress || undefined
}

function hasShareableAgentContext(store: Store, run: Run) {
  const project = store.getConfig('projects', run.project.id)
  if (!project || !usesProjectFiles(project, run) || !usesProjectFiles(run.project, run) || run.apiExcluded?.length) return false
  if (run.attempts.some(attempts => attempts.some(attempt =>
    attempt.projectExperiences?.some(experience => containsSensitiveText(experience.text))))) return false
  const iteration = run.iteration && store.getConfig('iterations', run.iteration.id)
  if ([run.project.agentGuide, project.agentGuide, run.iteration?.agentGuide, iteration?.agentGuide]
    .some(guide => guide && guide.share !== 'shared')) return false
  return ![...run.resources, ...store.listConfig('resources').filter(resource => resource.projectId === project.id
    && (!resource.iterationId || resource.iterationId === run.iteration?.id))].some(resource => apiGuideSourceRestricted(resource, run))
}

function mayShareAgentEvidence(store: Store, run: Run) {
  // A continuation can echo restricted context supplied by an earlier run.
  const seen = new Set<string>()
  let source: Run | undefined = run
  while (source && !seen.has(source.id)) {
    if (!hasShareableAgentContext(store, source)) return false
    seen.add(source.id)
    source = source.continuation ? store.getRun(source.continuation.parentId) : undefined
  }
  return true
}

function agentSources(store: Store, run: Run, external = false, turn?: ConversationTurn, includeProgress = false) {
  if (external && !mayShareAgentEvidence(store, run)) return []
  const turns = includeProgress ? conversationTurns(store, run) : []
  return run.attempts.flatMap((attempts, stageIndex) => {
    if (turn && (turn.stage !== stageIndex || turn.status !== 'succeeded')) return []
    const attempt = turn ? attempts.find(item => item.number === turn.attempt) : attempts.at(-1)
    if (!attempt || attempt.status !== 'succeeded' || !run.stages[stageIndex]?.engine
      || attempt.acceptance?.status === 'failed' || attempt.acceptance?.status === 'blocked') return []
    const stageResult = !turn || turn.legacy || (!!turn.reply && turn.reply === attempt.output)
    const reported = agentSummary(stageResult ? attempt.handoff?.verification : undefined).split('\n')
      .filter(line => !/未验证|未运行|无法验证|尚未验证|not (?:run|verified|tested)/i.test(line)).join('\n').trim()
    const verification = (stageResult ? attempt.test?.code : turn?.test?.code) === 0 ? 'test'
      : stageResult && attempt.acceptance?.status === 'passed' ? 'acceptance' : reported ? 'reported' : undefined
    if (!verification) return []
    const reply = agentSummary(turn ? turn.reply : attempt.output)
    const changes = agentSummary(stageResult ? attempt.handoff?.changes : undefined)
    if (!reply && !changes) return []
    const text = [changes && changes !== reply && changes.slice(0, 240), reply, reported && `Agent 自报验证：${reported.slice(0, 200)}`]
      .filter(Boolean).join('\n')
    const evidenceTurn = turn ?? turns.findLast(item => item.stage === stageIndex && item.attempt === attempt.number && item.status === 'succeeded')
    const source = { runId: run.id, rootId: store.runRootId(run.id) ?? run.id, title: run.title, text, verification,
      turnId: evidenceTurn?.id, turn: evidenceTurn?.seq, iterationId: run.iteration?.id, taskType: run.taskType || undefined } satisfies ExperienceSource
    return [{ ...source, agentProgress: includeProgress && evidenceTurn ? agentProgress(store, evidenceTurn) : undefined }]
  })
}

export function experienceSources(store: Store, runId: string) {
  const run = store.getRun(runId)
  if (!run || run.archivedAt || !canArchiveTask(run)) throw new HttpError(404, '找不到已结束的来源任务')
  return { run, sources: runSources(store, run) }
}

function experienceSession(store: Store, run: Run) {
  const session = conversation(store, run.id)
  const branch = session?.branches.find(branch => branch.id === session.activeBranchId)
  const turns = branch?.turns ?? conversationTurns(store, run)
  const sources = new Map([[run.id, run]])
  for (const id of new Set(turns.map(turn => turn.runId))) {
    if (id === run.id) continue
    const source = store.getRun(id)
    if (source && !source.archivedAt && canArchiveTask(source) && source.project.id === run.project.id
      && source.iteration?.id === run.iteration?.id) sources.set(id, source)
  }
  return { sources, turns: turns.filter(turn => sources.has(turn.runId)) }
}

export function experienceTurns(store: Store, runId: string) {
  const { run } = experienceSources(store, runId)
  return experienceSession(store, run).turns.map(({ id, stageName, input }) => ({
    id, label: [stageName, input.replace(/\s+/g, ' ').slice(0, 80)].filter(Boolean).join(' · '),
  }))
}

function extractionSource(store: Store, runId: string, turnId?: string) {
  const { run } = experienceSources(store, runId)
  experienceProject(store, run.project.id, true)
  const session = turnId ? experienceSession(store, run) : undefined
  const selectedTurn = session?.turns.find(turn => turn.id === turnId)
  if (turnId && !selectedTurn) throw new HttpError(404, '找不到当前会话的该轮次')
  const sourceRun = selectedTurn ? session!.sources.get(selectedTurn.runId)! : run
  const goal = (run.goal ?? run.title).slice(0, 1600).toWellFormed()
  const source: ExperienceSource = { runId: sourceRun.id, rootId: store.runRootId(sourceRun.id) ?? sourceRun.id, title: sourceRun.title,
    text: (selectedTurn?.input ?? goal).slice(0, 1600).toWellFormed(), seq: selectedTurn?.seq,
    turn: selectedTurn?.seq, turnId: selectedTurn?.id, iterationId: sourceRun.iteration?.id, taskType: sourceRun.taskType || undefined }
  return { run, source, sourceRun, selectedTurn, goal }
}

export async function suggestExperience(store: Store, runId: string, turnId: string | undefined, generate: TextGenerator, external: boolean) {
  const { run, sourceRun, selectedTurn, goal } = extractionSource(store, runId, turnId)
  const selected = selectedTurn ? [selectedTurn] : conversationTurns(store, run)
  const selectedTurns = selected.length > 24 ? [selected[0], ...selected.slice(-23)] : selected
  const shareAgentEvidence = !external || mayShareAgentEvidence(store, sourceRun)
  const turns = selectedTurns.map(turn => ({
    seq: turn.seq, input: turn.input.slice(0, 500), supplements: turn.supplements?.slice(0, 4).map(text => text.slice(0, 400)),
    test: turn.test?.code, agentProgress: shareAgentEvidence ? agentProgress(store, turn) : undefined,
  }))
  const material = { goal: turnId ? undefined : goal, turns,
    agentSummaries: shareAgentEvidence ? agentSources(store, sourceRun, false, selectedTurn).map(({ text, verification }) => ({ text, verification })) : [] }
  if (external && containsSensitiveText(JSON.stringify(material))) throw new HttpError(409, '所选轮次包含疑似凭据，请使用本机引擎或手动输入')
  const version = promptTemplateDetail(store, 'experience-extract', run.project.id).effective
  const answer = await generate(JSON.stringify(material), promptInstructions('experience-extract', version))
  return parseSuggestion(answer, z.array(experienceRuleSchema.shape.text).max(5)).filter(text => !containsSensitiveText(text))
}

export function submitExperiences(store: Store, runId: string, origin: ExperienceOrigin, texts: string[]) {
  const { run, source } = extractionSource(store, runId, origin.turn)
  if (origin.scope === 'iteration' && !run.iteration) throw new HttpError(409, '当前任务没有所属迭代')
  const iterationId = origin.scope === 'iteration' ? run.iteration?.id : undefined
  writableIteration(store, run.project.id, iterationId)
  return store.transaction(() => {
    const projectId = origin.scope === 'global' ? '' : run.project.id
    let created = 0
    for (const text of texts) {
      if (origin.scope === 'global' && containsSensitiveText(text)) throw new HttpError(409, '请先移除经验中的疑似凭据信息')
      created += writeDraft(store, projectId, { text, iterationId, taskType: origin.taskType }, [source], undefined, 'active')
    }
    return { created }
  })
}

export async function draftFromSource(store: Store, source: SourceId, text: string) {
  const { run, sources } = experienceSources(store, source.runId)
  const evidence = sources.find(item => item.seq === source.seq)
  if (!evidence) throw new HttpError(404, '找不到对应的用户补充消息或续改目标')
  const project = experienceProject(store, run.project.id, true)
  writableIteration(store, project.id, evidence.iterationId)
  const iteration = evidence.iterationId && store.getConfig('iterations', evidence.iterationId)
  const [projectGuide, iterationGuide] = await Promise.all([
    guideText(project, run.project.directory), iteration ? guideText(iteration, run.project.directory) : '',
  ])
  experienceProject(store, project.id, true)
  writableIteration(store, project.id, evidence.iterationId)
  experienceSources(store, source.runId)
  const covered = [projectGuide.includes(text) && '项目指引', iterationGuide.includes(text) && '迭代指引'].filter(Boolean)
  const guideNote = covered.length ? `${covered.join('和')}已包含相同正文。` : undefined
  return { created: writeDraft(store, project.id, { text, iterationId: evidence.iterationId, taskType: evidence.taskType }, [evidence], guideNote) }
}

async function guideText(project: Pick<Project, 'agentGuide'>, directory: string) {
  const guide = project.agentGuide
  if (guide?.text) return guide.text.slice(0, 6000)
  if (!guide?.path) return ''
  try {
    const { target } = await resolveGuideFile(directory, guide.path)
    const file = await open(target, 'r')
    try {
      const buffer = Buffer.alloc(12_000)
      const { bytesRead } = await file.read(buffer)
      return buffer.subarray(0, bytesRead).toString('utf8').slice(0, 6000)
    } finally { await file.close() }
  } catch { return '' }
}

const evidenceIndex = z.union([z.number(), z.string().trim().regex(/^\d+$/).transform(Number)]).pipe(z.number().int().nonnegative().safe())
const scanSuggestion = z.object({
  text: experienceRuleSchema.shape.text,
  evidence: z.array(evidenceIndex).transform(items => [...new Set(items)]).pipe(z.array(z.number()).min(1).max(6)),
  guideNote: z.string().trim().max(300).nullish(),
  assessment: z.enum(['reusable', 'uncertain', 'conflict', 'covered']).catch('uncertain'),
})

function decodeSuggestion(answer: string): unknown {
  const body = answer.trim()
  try { return JSON.parse(body) }
  catch {
    const block = body.match(/```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```/i)
    if (!block) return undefined
    try { return JSON.parse(block[1]) } catch { return undefined }
  }
}

function parseSuggestion<T>(answer: string, schema: z.ZodType<T>) {
  const decoded = decodeSuggestion(answer)
  if (decoded === undefined) throw new HttpError(502, '执行器未返回有效的经验结果，请重试')
  const result = schema.safeParse(decoded)
  if (!result.success) throw new HttpError(502, '执行器返回的经验格式不符，请重试')
  return result.data
}

function scanSuggestions(answer: string, evidence: ExperienceSource[]) {
  const decoded = decodeSuggestion(answer)
  const entries = Array.isArray(decoded) ? decoded : z.object({ experiences: z.array(z.unknown()) }).safeParse(decoded).data?.experiences
  if (!entries) return
  const result = entries.flatMap(entry => {
    const parsed = scanSuggestion.safeParse(entry)
    if (!parsed.success) return []
    const cited = parsed.data.evidence
    return cited.every(index => index < evidence.length) && (cited.length > 1 || evidence[cited[0]].verification) ? [parsed.data] : []
  }).slice(0, 8)
  if (result.length || !entries.length) return result
}

function containsSensitiveText(text: string) {
  return /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk|ghp|github_pat)[-_][A-Za-z0-9_-]{12,}|\b(?:api[_ -]?key|password|secret|token|set-cookie|cookie|authorization)["']?\s*[:=]\s*["']?[^\s"']{4,}|Bearer\s+[A-Za-z0-9_.-]{10,}|cookies\.sqlite|logins\.json|key4\.db|(?:会话|浏览器|cookie|token|鉴权材料).{0,32}(?:导出|提取|获取鉴权|获得鉴权|复制凭据|重放)|(?:导出|提取|复制|重放).{0,24}(?:cookie|token|会话凭据|鉴权材料))/i.test(text)
}

type ScanOptions = {
  iterationId?: string; newRuns?: string[]; since?: string; external?: boolean; automatic?: boolean; current?: () => boolean
}

export async function scanProjectExperiences(store: Store, projectId: string, generate: TextGenerator, options: ScanOptions = {}) {
  const project = experienceProject(store, projectId, true)
  const iterationById = new Map(store.listConfig('iterations').filter(item => item.projectId === projectId && !item.archivedAt).map(item => [item.id, item]))
  const evidenceCounts = new Map<string, number>()
  const recent = store.db.prepare(`SELECT id FROM run_summaries WHERE project_id = ? AND archived = 0
    AND (? IS NULL OR iteration_id = ?) AND updated_at >= ?
    AND status IN ('succeeded', 'failed', 'stopped', 'interrupted') ORDER BY updated_at DESC, id LIMIT 40`)
    .all(projectId, options.iterationId ?? null, options.iterationId ?? null, options.since ?? '').map(row => String(row.id))
  const newIds = new Set(options.newRuns)
  const runs = new Map<string, Run>()
  const evidence = [...new Set([...(options.newRuns ?? []), ...recent])].flatMap(id => {
      const run = store.getRun(id)
      if (!run || !canArchiveTask(run) || (run.iteration && !iterationById.has(run.iteration.id))) return []
      if (run.archivedAt || (options.iterationId && run.iteration?.id !== options.iterationId)) return []
      const tests = run.attempts.flat().flatMap(attempt => attempt.test ? [attempt.test.code] : []).slice(-6)
      const rootId = store.runRootId(run.id) ?? run.id
      const count = evidenceCounts.get(rootId) ?? 0
      if (count >= 6) return []
      const corrections = runSources(store, run).filter(source => !containsSensitiveText(source.text))
        .map(source => ({ ...source, agentProgress: undefined }))
      const summaries = agentSources(store, run, options.external, undefined, true)
      const sources = [...corrections.slice(0, 3), ...summaries, ...corrections.slice(3)].slice(0, Math.min(4, 6 - count))
      evidenceCounts.set(rootId, count + sources.length)
      if (sources.length) runs.set(run.id, run)
      return sources.map(source => ({ ...source, tests }))
    }).slice(0, 36)
  if (new Set(evidence.map(item => item.rootId)).size < 2 && !evidence.some(item => item.verification)) return { created: 0, enoughEvidence: false }
  if (options.newRuns && !evidence.some(item => newIds.has(item.runId))) return { created: 0, enoughEvidence: true }
  const iterations = [...new Set(evidence.flatMap(item => item.iterationId ?? []))].slice(0, 5)
  const guideOwners = [project, ...iterations.map(id => iterationById.get(id)!)]
  const activeResources = options.external ? store.listConfig('resources').filter(item => item.projectId === projectId) : []
  const guides = await Promise.all(guideOwners.map(async (owner, index) => {
    const guide = owner.agentGuide
    if (!guide) return ''
    if (!options.external) return guideText(owner, project.directory)
    const iteration = index ? iterationById.get(owner.id) : undefined
    const relevant = [...runs.values()].filter(run => !iteration || run.iteration?.id === iteration.id)
    const restricted = [...activeResources, ...relevant.flatMap(run => run.resources)].filter(resource =>
      (!resource.iterationId || resource.iterationId === iteration?.id)
      && relevant.some(run => apiGuideSourceRestricted(resource, run)))
    if (!canShareGuide(guide, iteration ? 'iteration' : 'project', restricted, () => true)) return ''
    const { scope } = await resolveGuideScope({ project, iteration }, project.directory, restricted)
    return guideText(iteration ? scope.iteration! : scope.project, project.directory)
  }))
  const guideUnavailable = guideOwners.some((owner, index) => owner.agentGuide && (!guides[index] || guides[index].length > 2200 || containsSensitiveText(guides[index])))
    || evidence.some(item => item.iterationId && !iterations.includes(item.iterationId) && iterationById.get(item.iterationId)?.agentGuide)
  const visibleGuides = guides.map((text, index) => !containsSensitiveText(text) && (!options.external || guideOwners[index].agentGuide?.share === 'shared') ? text.slice(0, 2200) : '')
  const existing = options.external ? [] : storedExperiences(store, projectId).filter(item => !containsSensitiveText(item.text))
    .slice(0, 30).map(({ text, iterationId, taskType, status, awaitingEvidence }) => ({ text, iterationId, taskType, status, awaitingEvidence }))
  if (options.current && !options.current()) return { created: 0, enoughEvidence: true }
  const input = JSON.stringify({ guides: [{ text: visibleGuides[0] }, ...iterations.map((id, index) => ({ iterationId: id, text: visibleGuides[index + 1] }))],
    existing, evidence: evidence.map(({ rootId, iterationId, taskType, text, tests, verification, agentProgress }, index) =>
      ({ rootId, iterationId, taskType, tests, verification, agentProgress, index, text: verification ? text : text.slice(0, 600) })) })
  const version = promptTemplateDetail(store, 'experience-scan', projectId).effective
  const instructions = promptInstructions('experience-scan', version)
  let result = scanSuggestions(await generate(input, instructions), evidence)
  if (!result) {
    if (options.current && !options.current()) return { created: 0, enoughEvidence: true }
    result = scanSuggestions(await generate(input, `${instructions}\n上次结果无法读取。请直接输出有效的 JSON 数组，省略 Markdown 和解释。证据不足时输出 []。`), evidence)
  }
  if (!result) throw new HttpError(502, '执行器重试后仍未返回可读取的经验。请检查默认执行器，或更换模型后再执行。')
  return store.transaction(() => {
    if (options.current && !options.current()) return { created: 0, enoughEvidence: true }
    experienceProject(store, projectId, true)
    let created = 0
    for (const suggestion of result) {
      if (containsSensitiveText(suggestion.text)) continue
      const cited = suggestion.evidence.map(index => evidence[index])
      const independent = [...new Map(cited.map(item => [item.rootId, item])).values()]
      if ((independent.length < 2 && !cited.some(item => item.verification)) || new Set(cited.map(item => item.taskType)).size !== 1) continue
      if (options.newRuns && !cited.some(item => newIds.has(item.runId))) continue
      if (cited.some(item => {
        const run = store.getRun(item.runId)
        const iteration = item.iterationId ? store.getConfig('iterations', item.iterationId) : undefined
        return !run || run.archivedAt || !canArchiveTask(run) || (item.iterationId && (!iteration || iteration.archivedAt))
      })) continue
      const iterationId = new Set(cited.map(item => item.iterationId)).size === 1 ? cited[0].iterationId : undefined
      writableIteration(store, projectId, iterationId)
      const sources = independent.map(({ tests: _tests, agentProgress: _progress, ...source }) => source)
      const rule = { text: suggestion.text, taskType: cited[0].taskType, iterationId }
      const covered = guides.some(text => text.includes(rule.text))
      const guideNote = covered ? '现有 Agent 指引包含相同正文。' : suggestion.guideNote ?? undefined
      const corroborated = new Set(cited.filter(item => item.verification !== 'reported').map(item => item.rootId)).size >= 2
      const active = options.automatic && corroborated && suggestion.assessment === 'reusable' && !guideNote && !guideUnavailable
      const awaiting = !corroborated && !covered && !suggestion.guideNote && ['reusable', 'uncertain'].includes(suggestion.assessment)
      const added = writeDraft(store, projectId, rule, sources, guideNote, active ? 'active' : 'pending', awaiting ? true : undefined)
      created += added
      const enabled = active && (added || activateCorroboratedExperience(store, projectId, rule, sources))
      if (enabled && !iterationId) created += proposeSharedExperience(store, projectId, rule, sources)
    }
    return { created, enoughEvidence: true }
  })
}

function activateCorroboratedExperience(store: Store, projectId: string, rule: ExperienceRule, sources: ExperienceSource[]) {
  const row = store.db.prepare(`SELECT json FROM project_experiences WHERE project_id = ? AND fingerprint = ?
    AND json_extract(json, '$.status') = 'pending' AND json_extract(json, '$.awaitingEvidence') = 1`).get(projectId, fingerprint(rule))
  if (!row) return false
  const current = parse<StoredExperience>(row)
  const updated: StoredExperience = { ...current, status: 'active', revision: current.revision + 1, sources, awaitingEvidence: undefined }
  store.db.prepare('UPDATE project_experiences SET json = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(updated), new Date().toISOString(), current.id)
  return true
}

function proposeSharedExperience(store: Store, projectId: string, rule: ExperienceRule, sources: ExperienceSource[]) {
  const other = store.db.prepare(`SELECT e.json FROM project_experiences e JOIN configs c ON c.kind = 'projects' AND c.id = e.project_id
    WHERE e.project_id <> ? AND e.fingerprint = ? AND json_extract(e.json, '$.status') = 'active'
    AND json_extract(c.json, '$.archivedAt') IS NULL LIMIT 1`).get(projectId, fingerprint(rule))
  if (!other) return 0
  return writeDraft(store, '', rule, [...sources, ...parse<StoredExperience>(other).sources].slice(0, 12), '多个项目记录了相同规则。共享前请检查是否含项目专用信息。')
}

export function matchingExperiences(store: Store, run: Run): AppliedExperience[] {
  const project = store.getConfig('projects', run.project.id)
  if (!project || project.archivedAt) return []
  const iteration = run.iteration && store.getConfig('iterations', run.iteration.id)
  const candidates = store.db.prepare(`SELECT json FROM project_experiences WHERE project_id IN ('', ?)
    AND (iteration_id IS NULL OR iteration_id = ?) AND json_extract(json, '$.status') = 'active'
    AND (json_extract(json, '$.taskType') IS NULL OR json_extract(json, '$.taskType') = ?)
    ORDER BY updated_at DESC, id`)
    .all(project.id, iteration && !iteration.archivedAt ? iteration.id : null, run.taskType ?? null)
    .map(parse<StoredExperience>)
  if (!candidates.length) return []
  const votes = store.db.prepare(`WITH votes AS (
    SELECT f.experience_id, f.value, r.project_id, json_extract(r.json, '$.taskType') AS task_type,
      ROW_NUMBER() OVER (PARTITION BY f.experience_id, r.root_id ORDER BY r.updated_at DESC, r.id) AS position
    FROM project_experience_feedback f JOIN run_summaries r ON r.id = f.run_id
    JOIN project_experiences e ON e.id = f.experience_id
    WHERE e.project_id IN ('', ?) AND json_extract(e.json, '$.status') = 'active'
      AND f.revision = COALESCE(json_extract(e.json, '$.contentRevision'), json_extract(e.json, '$.revision'))
  ) SELECT experience_id, project_id, task_type, value, COUNT(*) AS count FROM votes WHERE position = 1
    GROUP BY experience_id, project_id, task_type, value`).all(project.id)
  const weights = new Map<string, { local: number; elsewhere: number; rejected: number }>()
  for (const vote of votes) {
    const id = String(vote.experience_id)
    const weight = weights.get(id) ?? { local: 0, elsewhere: 0, rejected: 0 }
    if (vote.project_id === project.id && (vote.task_type ?? null) === (run.taskType ?? null)) {
      weight.local += Number(vote.count) * (vote.value === 'helpful' ? 1 : -2)
      if (vote.value === 'inapplicable') weight.rejected += Number(vote.count)
    } else if (vote.value === 'helpful') weight.elsewhere += Number(vote.count) * 0.2
    weights.set(id, weight)
  }
  function score(item: StoredExperience) {
    const weight = weights.get(item.id)
    return (item.iterationId ? 2 : item.projectId ? 1 : 0) + (item.taskType ? 1 : 0)
      + Math.max(-6, Math.min(6, weight?.local ?? 0)) + Math.min(1, weight?.elsewhere ?? 0)
  }
  const selected: AppliedExperience[] = []
  const seen = new Set<string>()
  let remaining = experiencePromptBudget
  for (const item of candidates.sort((a, b) => score(b) - score(a))) {
    const key = fingerprint({ text: item.text })
    const weight = weights.get(item.id)
    if ((weight && weight.rejected >= 2 && weight.local <= -3) || seen.has(key) || item.text.length > remaining) continue
    selected.push({ id: item.id, revision: item.contentRevision ?? item.revision, text: item.text })
    seen.add(key)
    remaining -= item.text.length
    if (selected.length === experiencePromptLimit) break
  }
  return selected
}

export function hasLocalExperienceContext(run: Run) {
  return run.attempts.some(attempts => attempts.some(attempt => attempt.localExperienceContext || attempt.projectExperiences?.length))
}

export function feedbackForRun(store: Store, runId: string) {
  return Object.fromEntries(store.db.prepare('SELECT experience_id, revision, value FROM project_experience_feedback WHERE run_id = ?')
    .all(runId).map(row => [`${row.experience_id}:${row.revision}`, row.value]))
}

export function saveExperienceFeedback(store: Store, run: Run, id: string, revision: number, value: ExperienceFeedback) {
  if (!run.attempts.some(attempts => attempts.some(attempt => attempt.projectExperiences?.some(item => item.id === id && item.revision === revision)))) {
    throw new HttpError(404, '该任务未使用此版本的经验')
  }
  if (!store.db.prepare('SELECT 1 FROM project_experiences WHERE id = ?').get(id)) {
    throw new HttpError(404, '该经验已经移除')
  }
  store.db.prepare(`INSERT INTO project_experience_feedback VALUES (?, ?, ?, ?)
    ON CONFLICT(experience_id, run_id, revision) DO UPDATE SET value = excluded.value`).run(id, run.id, revision, value)
  return { ok: true }
}
