import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, relative } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { GoalImageContent } from '../../shared/goal-images.ts'
import { maxGoalImageBytes } from '../../shared/goal-images.ts'
import { reviewAttentionId, reviewImageId } from '../../shared/task-review.ts'
import type { ArchivedRun, Attempt, Dispatch, FileChangePreview, PlanCalendarData, PlanDayMarks, PlanTaskCandidatePage, RecentProjectTasks } from '../../shared/contracts.ts'
import { canArchiveTask, terminalStatuses } from '../../shared/contracts.ts'
import type { Account, Catalog, Config, ConfigKind, Entity, EventKind, Executor, InheritedArchive, Iteration, IterationAction, ProjectAction, Run, RunEvent, RunGroup, RunPage, RunState, RunStatus, RunSummary, ScheduledTask } from '../../shared/contracts.ts'
import { byPlanOrder, planDatesOverlap, scheduledPlanStatus } from '../../shared/plans.ts'
import type { PlanDates, PlanStatus } from '../../shared/plans.ts'
import { taskTypeLabel } from '../../shared/context.ts'
import type { TaskNotification } from '../../shared/task-notifications.ts'
import type { StorageCleanupKind } from '../../shared/storage-management.ts'
import type { ModelApiProfileDraft, PromptOptimizerSelection, PromptOptimizerSettings } from '../../shared/prompt-optimizer.ts'
import { HttpError } from '../errors.ts'
import { AccountSecrets } from '../secrets.ts'
import { taskNotices } from '../run/notice-state.ts'
import type { WorkspaceSettings } from '../workspace/sharing.ts'
import { deleteOptionalStorage, storageUsage } from './maintenance.ts'
import { conversationEventFilter, initializeStorage } from './migrations.ts'
import { taskChainDelivery, verificationBlockers } from '../run/task-delivery.ts'
import { deliveryCounts, deliveryLabel } from '../../shared/task-review.ts'
import { ModelApiSettings } from './model-apis.ts'
import { packRunEvents, readEventPage, sessionUsageFilter } from './event-blocks.ts'
import type { EventSelection } from './event-blocks.ts'
import { parse } from './parse.ts'
import { deleteProjectData, deleteRunData, removePlanOrderItems, removeRunExperienceSources } from './project-cleanup.ts'
import { archivedRunParentSql } from './run-archive.ts'

function accountBinding(account: Account) {
  return JSON.stringify([account.id, account.origin, account.username])
}

type HistoryFilters = { archived: boolean; limit: number; projectId?: string; iterationId?: string; status?: string; query?: string; cursor?: string }

function historyScope({ archived, projectId, iterationId }: HistoryFilters, alias = 'run_summaries', inherited = true) {
  const where = [inherited ? `(${alias}.archived = 1 OR ${archivedRunParentSql(alias)}) = ?` : `${alias}.archived = ?`]
  const params: (string | number)[] = [Number(archived)]
  if (projectId !== undefined) { where.push(`${alias}.project_id = ?`); params.push(projectId) }
  if (iterationId !== undefined) { where.push(`${alias}.iteration_id = ?`); params.push(iterationId === 'unassigned' ? '' : iterationId) }
  return { sql: where.join(' AND '), params }
}

function recentHistoryScope(filters: HistoryFilters) {
  const scope = historyScope(filters, 'run_summaries', false)
  return { ...scope, sql: `${scope.sql} AND NOT ${archivedRunParentSql('run_summaries', filters.iterationId === undefined)}` }
}
const taskNoticeEvent = Symbol('task-notifications')
const taskPlanStart = "COALESCE(json_extract(root.json, '$.taskPlan.startDate'), json_extract(root.json, '$.dueDate'))"
const taskPlanOverlap = `json_extract(root.json, '$.dueDate') >= ? AND ${taskPlanStart} <= ?`

function lockDatabase(file: string) {
  const lock = new DatabaseSync(`${file}.lock`)
  try { lock.exec('BEGIN EXCLUSIVE'); return lock }
  catch (error) {
    lock.close()
    if (error instanceof Error && /database is locked/i.test(error.message)) throw new HttpError(409, '已有 OctoDay 服务使用此数据目录')
    throw error
  }
}

export class Store {
  readonly db: DatabaseSync
  private runnerLock?: DatabaseSync
  private secrets: AccountSecrets
  private filename: string
  private events = new EventEmitter().setMaxListeners(0)
  private outputBatch: { id: string; json: string }[] = []
  private outputTimer?: NodeJS.Timeout
  private modelApiSettings: ModelApiSettings
  private pendingFilePreviews = new WeakMap<Attempt, Map<string, FileChangePreview>>()

  constructor(file: string, lock?: DatabaseSync) {
    this.filename = file
    this.secrets = new AccountSecrets(file === ':memory:' ? undefined : `${file}.key`)
    if (file !== ':memory:') {
      mkdirSync(dirname(file), { recursive: true })
      this.runnerLock = lock ?? lockDatabase(file)
    }
    this.db = new DatabaseSync(file, { open: false })
    this.modelApiSettings = new ModelApiSettings(this.db, this.secrets, id => this.getConfig('engines', id), run => this.transaction(run))
    try {
      this.db.open()
      this.db.function('same_workspace', { deterministic: true }, (directory, path) =>
        Number(typeof path === 'string' && isAbsolute(path) && relative(String(directory), path) === ''))
      this.db.function('fold_task_title', { deterministic: true }, value => String(value ?? '').toLowerCase())
      initializeStorage(this)
    }
    catch (error) { this.close(); throw error }
  }

  copyTo(filename: string, commit: () => void) {
    this.flushOutput()
    const lock = lockDatabase(filename)
    const sidecars = ['-wal', '-shm', '-journal']
    const keyFile = `${filename}.key`
    let ownsDatabase = false
    let ownsKey = false
    let target: Store | undefined
    try {
      if (['', '.key', ...sidecars].some(suffix => lstatSync(filename + suffix, { throwIfNoEntry: false }))) {
        throw new HttpError(409, '目标目录已有 OctoDay 数据，请选择其他目录')
      }
      const destination = openSync(filename, 'wx', 0o600)
      ownsDatabase = true
      closeSync(destination)
      this.db.prepare('VACUUM INTO ?').run(filename)
      const sourceKey = `${this.filename}.key`
      if (lstatSync(sourceKey, { throwIfNoEntry: false })) {
        const key = readFileSync(sourceKey)
        if (key.length !== 32) throw new HttpError(409, '当前数据目录中的账户密钥无效')
        const keyDestination = openSync(keyFile, 'wx', 0o600)
        ownsKey = true
        try { writeFileSync(keyDestination, key) } finally { closeSync(keyDestination) }
      } else if (this.modelApiSettings.hasSecrets()) {
        throw new HttpError(409, '当前数据目录缺少凭据密钥')
      }
      target = new Store(filename, lock)
      commit()
      return target
    } catch (error) {
      if (target) target.close()
      else if (lock.isOpen) lock.close()
      if (ownsDatabase) for (const suffix of ['', ...sidecars]) rmSync(filename + suffix, { force: true })
      if (ownsKey) rmSync(keyFile, { force: true })
      throw error
    }
  }

  hasQueuedRuns() {
    return !!this.db.prepare("SELECT 1 FROM run_summaries WHERE status = 'queued' AND archived = 0 LIMIT 1").get()
  }

  storageUsage() {
    return storageUsage(this.db, this.filename)
  }

  get dataDirectory() {
    return dirname(this.filename)
  }

  cleanStorage(kinds: StorageCleanupKind[]) {
    this.flushOutput()
    const deleted = this.transaction(() => deleteOptionalStorage(this.db, kinds))
    return { deleted, usage: this.storageUsage() }
  }

  compactStorage() {
    this.flushOutput()
    this.db.exec('VACUUM')
    const checkpointPending = Number(this.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()?.busy) === 1
    return { usage: this.storageUsage(), checkpointPending }
  }

  transaction<T>(run: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = run()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  listConfig<K extends ConfigKind>(kind: K): Entity<K>[] {
    return this.db.prepare('SELECT json FROM configs WHERE kind = ? ORDER BY rowid').all(kind).map(parse<Entity<K>>)
  }

  reorderPlans(ids: string[]) {
    return this.transaction(() => {
      const startDate = this.getConfig('plan-items', ids[0])?.startDate
      const items = this.listConfig('plan-items').filter(item => item.startDate === startDate)
      if (!startDate || ids.length !== items.length || new Set(ids).size !== ids.length || items.some(item => !ids.includes(item.id))) {
        throw new HttpError(409, '当天的计划项已变更，请刷新后再调整顺序')
      }
      return this.persistCalendarOrder(startDate, ids).items
    })
  }

  setLegacyPlanOrder(id: string, order: number) {
    return this.transaction(() => {
      const item = this.getConfig('plan-items', id)
      if (!item) throw new HttpError(404, '计划项已删除')
      const updated = this.saveConfig('plan-items', { ...item, order }, id)
      const ids = this.listConfig('plan-items').filter(plan => plan.startDate === item.startDate).sort(byPlanOrder).map(plan => plan.id)
      this.persistCalendarOrder(item.startDate, ids, false)
      return updated
    })
  }

  getConfig<K extends ConfigKind>(kind: K, id: string): Entity<K> | undefined {
    const row = this.db.prepare('SELECT json FROM configs WHERE kind = ? AND id = ?').get(kind, id)
    return row && parse<Entity<K>>(row)
  }

  saveConfig<K extends ConfigKind>(kind: K, config: Config<K>, id = randomUUID() as string): Entity<K> {
    const entity = { ...config, id } as Entity<K>
    this.db.prepare('INSERT INTO configs VALUES (?, ?, ?) ON CONFLICT(kind, id) DO UPDATE SET json = excluded.json').run(kind, id, JSON.stringify(entity))
    return entity
  }

  private activeIteration(projectId: string) {
    const row = this.db.prepare(`SELECT json FROM configs WHERE kind = 'iterations' AND json_extract(json, '$.projectId') = ?
      AND json_extract(json, '$.active') = 1 AND json_extract(json, '$.archivedAt') IS NULL`).get(projectId)
    return row && parse<Iteration>(row)
  }

  saveAgentGuide(kind: 'projects' | 'iterations', id: string, guide: NonNullable<Config<'projects'>['agentGuide']> | null) {
    if (kind === 'iterations') {
      const iteration = this.getConfig(kind, id)
      if (!iteration) throw new HttpError(404, '迭代已删除')
      return this.saveIteration({ ...iteration, agentGuide: guide }, id)
    }
    const project = this.getConfig(kind, id)
    if (!project) throw new HttpError(404, '项目已删除')
    if (project.archivedAt) throw new HttpError(409, '请先恢复归档项目')
    return this.saveConfig(kind, { ...project, agentGuide: guide }, id)
  }

  saveIteration(input: Pick<Iteration, 'projectId' | 'name' | 'description' | 'agentGuide' | 'schedule'>, id?: string) {
    const { projectId, name, description } = input
    return this.transaction(() => {
      const project = this.getConfig('projects', projectId)
      if (!project) throw new HttpError(400, '请选择迭代所属的项目')
      if (project.archivedAt) throw new HttpError(409, '请先恢复归档项目')
      if (id) {
        const current = this.getConfig('iterations', id)
        if (!current) throw new HttpError(404, '找不到迭代')
        if (current.projectId !== projectId) throw new HttpError(409, '迭代所属项目已锁定')
        if (current.archivedAt) throw new HttpError(409, '请先恢复归档迭代')
        return this.saveConfig('iterations', { ...current, name, description, schedule: input.schedule === undefined ? current.schedule : input.schedule,
          agentGuide: input.agentGuide === undefined ? current.agentGuide : input.agentGuide }, id)
      }
      return this.saveConfig('iterations', { ...input, active: !this.activeIteration(projectId) })
    })
  }

  changeIteration(id: string, action: IterationAction) {
    return this.transaction(() => {
      const current = this.getConfig('iterations', id)
      if (!current) throw new HttpError(404, '找不到迭代')
      if (this.getConfig('projects', current.projectId)?.archivedAt) throw new HttpError(409, '请先恢复归档项目')
      if (action === 'archive') {
        if (current.archivedAt) return current
        if (this.hasActiveRuns(current.projectId, id)) {
          throw new HttpError(409, '迭代还有进行中的执行，请等待结束或停止后再归档')
        }
        return this.saveConfig('iterations', { ...current, active: false, archivedAt: new Date().toISOString() }, id)
      }
      if (action === 'restore') return !current.archivedAt ? current
        : this.saveConfig('iterations', { ...current, active: false, archivedAt: undefined }, id)
      if (current.archivedAt) throw new HttpError(409, '请先恢复归档迭代')
      const previous = this.activeIteration(current.projectId)
      if (previous?.id === id) return current
      if (previous) this.saveConfig('iterations', { ...previous, active: false }, previous.id)
      return this.saveConfig('iterations', { ...current, active: true }, id)
    })
  }

  changeProject(id: string, action: ProjectAction) {
    return this.transaction(() => {
      const current = this.getConfig('projects', id)
      if (!current) throw new HttpError(404, '找不到项目')
      if (action === 'restore') return !current.archivedAt ? current
        : this.saveConfig('projects', { ...current, archivedAt: undefined }, id)
      if (current.archivedAt) return current
      if (this.hasActiveRuns(id)) {
        throw new HttpError(409, '项目还有进行中的执行，请等待结束或停止后再归档')
      }
      return this.saveConfig('projects', { ...current, archivedAt: new Date().toISOString() }, id)
    })
  }

  runArchiveParent(run: Pick<Run, 'project' | 'iteration'>): InheritedArchive | undefined {
    const project = this.getConfig('projects', run.project.id)
    if (project?.archivedAt) return { kind: 'project', archivedAt: project.archivedAt }
    const iteration = run.iteration && this.getConfig('iterations', run.iteration.id)
    if (iteration?.archivedAt) return { kind: 'iteration', archivedAt: iteration.archivedAt }
  }

  workspaceSettings(projectId: string): WorkspaceSettings {
    const row = this.db.prepare('SELECT value AS json FROM settings WHERE key = ?').get(`workspace-sharing:${projectId}`)
    return row ? parse<WorkspaceSettings>(row) : { iterations: {}, tokenHashes: [] }
  }

  saveWorkspaceSettings(projectId: string, settings: WorkspaceSettings) {
    this.db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(`workspace-sharing:${projectId}`, JSON.stringify(settings))
  }

  saveAccount(config: Config<'accounts'>, password?: string, id = randomUUID() as string) {
    return this.transaction(() => {
      const previous = this.getConfig('accounts', id)
      const account = this.saveConfig('accounts', config, id)
      if (account.credentialSource === 'saved') {
        if (password !== undefined) {
          const sealed = this.secrets.seal(password, accountBinding(account), !this.modelApiSettings.hasSecrets())
          this.db.prepare('INSERT INTO account_secrets VALUES (?, ?) ON CONFLICT(account_id) DO UPDATE SET sealed = excluded.sealed').run(id, sealed)
        } else if (previous?.credentialSource !== 'saved' || accountBinding(previous) !== accountBinding(account) || !this.sealedPassword(id)) {
          throw new HttpError(400, '请输入要保存的密码')
        }
      } else this.db.prepare('DELETE FROM account_secrets WHERE account_id = ?').run(id)
      return account
    })
  }

  private sealedPassword(id: string) {
    return this.db.prepare('SELECT sealed FROM account_secrets WHERE account_id = ?').get(id)?.sealed
  }

  modelApis() { return this.modelApiSettings.modelApis() }

  getExecutor(id: string, purpose: 'execution' | 'optimization' = 'execution'): Executor | undefined {
    return this.modelApiSettings.getExecutor(id, purpose)
  }

  promptOptimizer(): PromptOptimizerSettings { return this.modelApiSettings.promptOptimizer() }

  savePromptOptimizer(optimizer: PromptOptimizerSelection) { return this.modelApiSettings.savePromptOptimizer(optimizer) }

  saveModelApi(config: ModelApiProfileDraft, apiKey: string | null | undefined, id?: string) {
    return this.modelApiSettings.saveModelApi(config, apiKey, id)
  }

  deleteModelApi(id: string) { return this.modelApiSettings.deleteModelApi(id) }

  modelApiKey(profileId: string) { return this.modelApiSettings.modelApiKey(profileId) }

  readAccountPassword(account: Account) {
    const current = this.getConfig('accounts', account.id)
    const sealed = this.sealedPassword(account.id)
    if (current?.credentialSource !== 'saved' || accountBinding(current) !== accountBinding(account) || typeof sealed !== 'string') {
      throw new Error(`账户「${account.name}」的凭据已变更，请检查资料的账户绑定`)
    }
    try { return this.secrets.open(sealed, accountBinding(account)) }
    catch { throw new Error(`无法读取账户「${account.name}」保存的密码`) }
  }

  deleteConfig(kind: ConfigKind, id: string) {
    if (kind === 'projects') throw new HttpError(400, '删除项目需要二次确认')
    this.transaction(() => {
      if (kind === 'iterations') {
        this.db.prepare('DELETE FROM project_experiences WHERE iteration_id = ?').run(id)
        this.db.prepare("DELETE FROM configs WHERE kind = 'resources' AND json_extract(json, '$.iterationId') = ?").run(id)
      } else if (kind === 'accounts') {
        this.db.prepare('DELETE FROM account_secrets WHERE account_id = ?').run(id)
      } else if (kind === 'engines') {
        this.modelApiSettings.clearOptimizerIf(id)
      }
      this.db.prepare('DELETE FROM configs WHERE kind = ? AND id = ?').run(kind, id)
    })
  }

  deleteProject(id: string, confirmation: { name: string; archivedAt: string }) {
    this.flushOutput()
    this.transaction(() => {
      const project = this.getConfig('projects', id)
      if (!project) throw new HttpError(404, '找不到项目')
      if (!project.archivedAt) throw new HttpError(409, '仅可删除已归档的项目')
      if (project.archivedAt !== confirmation.archivedAt || project.name !== confirmation.name) {
        throw new HttpError(409, '项目已变更或名称不匹配，请重新确认')
      }
      if (this.hasActiveRuns(id)) throw new HttpError(409, '项目还有进行中的执行，请稍后再删除')
      deleteProjectData(this.db, id)
      this.db.prepare("DELETE FROM configs WHERE kind = 'projects' AND id = ?").run(id)
    })
    this.events.emit(taskNoticeEvent, [])
  }

  catalog(): Catalog {
    return {
      projects: this.listConfig('projects'), iterations: this.listConfig('iterations'),
      resources: this.listConfig('resources'), templates: this.listConfig('templates'),
      engines: this.listConfig('engines'), accounts: this.listConfig('accounts'), modelApis: this.modelApis(),
    }
  }

  listRuns(): Run[] {
    return this.db.prepare('SELECT json FROM runs ORDER BY created_at DESC, rowid DESC').all().map(parse<Run>)
  }

  queuedRuns(): Run[] {
    return this.db.prepare(`SELECT runs.json FROM run_summaries AS summary JOIN runs ON runs.id = summary.id
      WHERE summary.status = 'queued' AND summary.archived = 0
      ORDER BY runs.created_at ASC, runs.rowid ASC`).all().map(parse<Run>)
  }

  unfinishedRuns(): Run[] {
    return this.db.prepare(`SELECT runs.json FROM run_summaries AS summary JOIN runs ON runs.id = summary.id
      WHERE summary.archived = 0 AND summary.status IN ('queued', 'running', 'waiting_input', 'waiting_approval', 'waiting_stage', 'stopping')
      ORDER BY runs.created_at DESC, runs.rowid DESC`).all().map(parse<Run>)
  }

  summaries(): RunSummary[] {
    return this.db.prepare('SELECT json FROM run_summaries ORDER BY created_at DESC, rowid DESC').all().map(parse<RunSummary>)
  }

  saveSummary({ id, title, taskType, status, stageIndex, started, createdAt, updatedAt, durationMs, archivedAt,
    project, iteration, templateName, stages, continuation, attempts, reviewItems }: Run, rootId?: string) {
    const root = rootId ?? (continuation && this.db.prepare('SELECT root_id FROM run_summaries WHERE id = ?').get(continuation.parentId)?.root_id) ?? id
    const summary: RunSummary = {
      id, title, taskType, status, stageIndex, started, createdAt, updatedAt, durationMs, archivedAt, projectId: project.id, projectName: project.name, templateName,
      iterationId: iteration?.id, iterationName: iteration?.name,
      stageName: stages[stageIndex]?.name ?? '', stageCount: stages.length,
      continuation, contextMode: continuation && attempts.flat().findLast(attempt => attempt.contextMode)?.contextMode,
      openReviewIds: status === 'succeeded' ? reviewItems?.filter(item => item.review?.status !== 'passed').map(item => item.id) : undefined,
      stageNeedsReview: status === 'succeeded' && verificationBlockers({ id, stages, attempts }).length ? true : undefined,
    }
    const search = [title, project.name, iteration?.name, taskTypeLabel(taskType)].filter(Boolean).join(' ').toLowerCase()
    this.db.prepare(`INSERT INTO run_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET project_id = excluded.project_id, project_name = excluded.project_name,
      iteration_id = excluded.iteration_id, iteration_name = excluded.iteration_name, archived = excluded.archived,
      status = excluded.status, updated_at = excluded.updated_at, search = excluded.search, json = excluded.json`)
      .run(id, String(root), project.id, project.name, iteration?.id ?? '', iteration?.name ?? '', Number(!!archivedAt), status, updatedAt, createdAt, search, JSON.stringify(summary))
  }

  hasActiveRuns(projectId?: string, iterationId?: string) {
    const scope = projectId === undefined ? '' : 'AND project_id = ?'
    const iteration = iterationId === undefined ? '' : 'AND iteration_id = ?'
    return !!this.db.prepare(`SELECT 1 FROM run_summaries WHERE status IN ('queued', 'running', 'waiting_input', 'waiting_approval', 'waiting_stage', 'stopping')
      ${scope} ${iteration} LIMIT 1`).get(...(projectId === undefined ? [] : [projectId]), ...(iterationId === undefined ? [] : [iterationId]))
  }

  recentRuns(project: string, iteration: string | undefined, limit: number) {
    const where = iteration ? ' AND iteration_id = ?' : ''
    return this.db.prepare(`SELECT json FROM run_summaries WHERE archived = 0 AND project_id = ?${where}
      AND NOT ${archivedRunParentSql('run_summaries', !iteration)}
      ORDER BY CASE WHEN status = 'saved' THEN 0 ELSE 1 END, updated_at DESC, id DESC LIMIT ?`)
      .all(project, ...(iteration ? [iteration] : []), limit).map(parse<RunSummary>)
  }

  workspaceRunGroups(projectId: string, iterationId: string | undefined, directory: string, search: string, limit: number) {
    const rows = this.db.prepare(`WITH scoped AS (
        SELECT summary.root_id, summary.id, summary.rowid AS ordinal, summary.updated_at,
          summary.created_at, json_extract(summary.json, '$.title') AS title
        FROM run_summaries AS summary JOIN runs ON runs.id = summary.id
        WHERE summary.archived = 0 AND summary.project_id = ? AND summary.iteration_id = ?
          AND same_workspace(?, json_extract(runs.json, '$.project.directory'))
      ), grouped AS (
        SELECT id, title, updated_at, created_at, ordinal,
          ROW_NUMBER() OVER (PARTITION BY root_id ORDER BY created_at DESC, ordinal DESC) AS newest,
          COUNT(*) OVER (PARTITION BY root_id) AS rounds,
          MAX(CASE WHEN id = root_id THEN title END) OVER (PARTITION BY root_id) AS source_title,
          MAX(instr(fold_task_title(title), ?) > 0) OVER (PARTITION BY root_id) AS matched
        FROM scoped
      )
      SELECT run_summaries.json, source_title, rounds FROM grouped JOIN run_summaries ON run_summaries.id = grouped.id
      WHERE newest = 1 AND matched ORDER BY grouped.updated_at DESC, grouped.created_at DESC, grouped.ordinal DESC LIMIT ?`)
      .all(projectId, iterationId ?? '', directory, search, limit + 1)
    return {
      records: rows.slice(0, limit).map(row => {
        const latest = parse<RunSummary>(row)
        return { title: row.source_title === null ? latest.title : String(row.source_title), latest, roundCount: Number(row.rounds) }
      }),
      hasMore: rows.length > limit,
    }
  }

  sessionHasNewerTurns(directory: string, parentId: string, provider: Executor['provider'], source: Attempt) {
    return !!this.db.prepare(`SELECT 1 FROM runs
      JOIN json_each(runs.json, '$.stages') AS stage
      JOIN json_each(runs.json, '$.attempts[' || stage.key || ']') AS attempt
      WHERE json_extract(runs.json, '$.project.directory') = ? AND runs.id <> ?
        AND json_extract(stage.value, '$.engine.provider') = ?
        AND json_extract(attempt.value, '$.contextMode') = 'resume'
        AND json_extract(attempt.value, '$.sessionId') IS ?
        AND json_extract(attempt.value, '$.startedAt') >= ? LIMIT 1`)
      .get(directory, parentId, provider, source.sessionId ?? null, source.startedAt)
  }

  conversationRuns(rootId: string): Run[] {
    return this.db.prepare(`SELECT runs.json FROM run_summaries AS summary JOIN runs ON runs.id = summary.id
      WHERE summary.root_id = ? ORDER BY runs.created_at DESC, runs.rowid DESC`).all(rootId).map(parse<Run>)
  }

  taskDelivery(id: string, scope?: { projectId: string; iterationId?: string; directory: string }) {
    const rootId = this.runRootId(id)
    if (!rootId) return
    const runs = this.db.prepare(`SELECT runs.json FROM run_summaries AS summary JOIN runs ON runs.id = summary.id
      WHERE summary.root_id = ? AND (runs.id IN (?, ?) OR json_type(summary.json, '$.continuation.reviewItemId') = 'text')
      ${scope ? "AND summary.archived = 0 AND summary.project_id = ? AND summary.iteration_id = ? AND same_workspace(?, json_extract(runs.json, '$.project.directory'))" : ''}
      ORDER BY runs.created_at DESC, runs.rowid DESC`).all(rootId, rootId, id,
      ...(scope ? [scope.projectId, scope.iterationId ?? '', scope.directory] : [])).map(parse<Run>)
    const root = runs.find(run => run.id === rootId) ?? (scope && runs.find(run => run.id === id))
    if (root) return taskChainDelivery(root, runs, runs.find(run => run.id === id))
  }

  private scheduledTaskRows({ startDate, endDate }: PlanDates, brief: boolean) {
    return this.db.prepare(`SELECT summary.id AS root_id, summary.project_id, latest.id AS run_id, latest.status,
        json_extract(root.json, '$.title') AS title, json_extract(root.json, '$.dueDate') AS due_date, ${taskPlanStart} AS start_date,
        ${brief ? "json_extract(root.json, '$.taskPlan.status') AS plan_status" : "json_extract(root.json, '$.taskPlan') AS plan, latest_run.json"}
      FROM runs AS root JOIN run_summaries AS summary ON summary.id = root.id
      JOIN run_summaries AS latest ON latest.id = (SELECT recent.id FROM run_summaries AS recent
        WHERE recent.root_id = summary.id AND recent.archived = 0 ORDER BY recent.created_at DESC, recent.rowid DESC LIMIT 1)
      ${brief ? '' : 'JOIN runs AS latest_run ON latest_run.id = latest.id'}
      WHERE summary.id = summary.root_id AND summary.archived = 0 AND summary.iteration_id = ''
        AND ${taskPlanOverlap}
      ORDER BY due_date, title`).all(startDate, endDate)
  }

  scheduledTaskBrief() {
    const projects = new Set(this.listConfig('projects').filter(project => !project.archivedAt).map(project => project.id))
    return this.scheduledTaskRows({ startDate: '0001-01-01', endDate: '9999-12-31' }, true).flatMap(row => {
      if (!projects.has(String(row.project_id))) return []
      const status = String(row.status)
      const override = row.plan_status as PlanStatus | null
      const delivery = !override && status === 'succeeded' ? this.taskDelivery(String(row.run_id)) : undefined
      const counts = delivery && deliveryCounts(delivery)
      const planStatus = override ?? scheduledPlanStatus({ status, complete: !!counts && !counts.remaining && !counts.blockedStages })
      return planStatus === 'done' ? [] : [{ projectId: String(row.project_id), endDate: String(row.due_date), status: planStatus }]
    })
  }

  scheduledTasks(dates: PlanDates): ScheduledTask[] {
    return this.scheduledTaskRows(dates, false).map(row => {
      const run = parse<Run>(row)
      const rootId = String(row.root_id)
      const delivery = this.taskDelivery(run.id) ?? taskChainDelivery(run, [run])
      const { remaining, blockedStages } = deliveryCounts(delivery)
      return { rootId, runId: run.id, projectId: String(row.project_id), title: String(row.title),
        dueDate: String(row.due_date), status: run.status, ...(typeof row.plan === 'string' && { plan: JSON.parse(row.plan) as Run['taskPlan'] }),
        delivery: deliveryLabel(delivery), complete: run.status === 'succeeded' && !remaining && !blockedStages }
    })
  }

  unscheduledProjectTasks({ projectId, query, cursor }: { projectId: string; query?: string; cursor?: string }): PlanTaskCandidatePage {
    const project = this.getConfig('projects', projectId)
    if (!project || project.archivedAt) throw new HttpError(409, '请选择未归档的项目')
    const limit = 20
    const [updated, id] = cursor?.split('|', 2) ?? []
    const rows = this.db.prepare(`SELECT summary.id, summary.updated_at, json_extract(summary.json, '$.title') AS title
      FROM run_summaries AS summary JOIN runs ON runs.id = summary.id
      WHERE summary.project_id = ? AND summary.iteration_id = '' AND summary.archived = 0 AND summary.id = summary.root_id
        AND json_extract(runs.json, '$.dueDate') IS NULL
        ${query ? 'AND instr(summary.search, ?) > 0' : ''}
        ${updated && id ? 'AND (summary.updated_at, summary.id) < (?, ?)' : ''}
      ORDER BY summary.updated_at DESC, summary.id DESC LIMIT ?`).all(
      projectId, ...(query ? [query.toLowerCase()] : []), ...(updated && id ? [updated, id] : []), limit + 1)
    const page = rows.slice(0, limit)
    const last = page.at(-1)
    return { items: page.map(row => ({ id: String(row.id), title: String(row.title) })),
      next: last && rows.length > limit ? `${last.updated_at}|${last.id}` : undefined }
  }

  calendarPlanOrder({ startDate, endDate }: PlanDates) {
    const prefix = 'calendar-plan-order:'
    const rows = this.db.prepare("SELECT key, value AS json FROM settings WHERE key BETWEEN ? AND ?").all(prefix + startDate, prefix + endDate)
    return Object.fromEntries(rows.map(row => [String(row.key).slice(prefix.length), parse<string[]>(row)]))
  }

  private calendarProjects() {
    const projects = new Map(this.listConfig('projects').filter(project => !project.archivedAt).map(project => [project.id, project.name]))
    const iterations = this.listConfig('iterations').filter(iteration => !iteration.archivedAt && projects.has(iteration.projectId))
    return { projects, iterations }
  }

  calendar(dates: PlanDates): PlanCalendarData {
    const { projects, iterations } = this.calendarProjects()
    const items = this.listConfig('plan-items').filter(item => planDatesOverlap(item, dates))
    const scheduledIterations = iterations.filter(iteration => iteration.schedule && planDatesOverlap(iteration.schedule, dates))
    const tasks = this.scheduledTasks(dates).filter(task => projects.has(task.projectId))
    const datesWithPlans = new Set([
      ...items.map(item => item.startDate),
      ...scheduledIterations.map(item => item.schedule!.startDate),
      ...tasks.map(task => task.plan?.startDate ?? task.dueDate),
    ])
    const prefix = 'calendar-plan-order:'
    const orderRows = this.db.prepare('SELECT key, value AS json FROM settings WHERE key IN (SELECT value FROM json_each(?))')
      .all(JSON.stringify([...datesWithPlans].map(date => prefix + date)))
    const marks = this.db.prepare("SELECT json FROM configs WHERE kind = 'plan-day-marks' AND id BETWEEN ? AND ? ORDER BY id")
      .all(dates.startDate, dates.endDate).map(parse<PlanDayMarks>)
    return { items, iterations: scheduledIterations, tasks, projects: Object.fromEntries(projects), marks,
      order: Object.fromEntries(orderRows.map(row => [String(row.key).slice(prefix.length), parse<string[]>(row)])) }
  }

  saveCalendarPlanOrder(date: string, ids: string[]) {
    return this.transaction(() => this.persistCalendarOrder(date, ids).ids)
  }

  private persistCalendarOrder(date: string, ids: string[], updateManual = true) {
    const { projects, iterations } = this.calendarProjects()
    const manual = this.listConfig('plan-items').filter(item => item.startDate === date)
    const candidates = [...manual, ...iterations.flatMap(({ id, name, projectId, schedule }) => schedule?.startDate === date
      ? [{ id: `iteration:${id}`, name: `${projects.get(projectId)} / ${name}`, endDate: schedule.endDate }] : []),
    ...this.scheduledTaskRows({ startDate: date, endDate: date }, true).flatMap(row => row.start_date === date && projects.has(String(row.project_id))
      ? [{ id: `task:${row.root_id}`, name: `${projects.get(String(row.project_id))} / ${row.title}`, endDate: String(row.due_date) }] : [])]
    const valid = new Set(candidates.map(item => item.id))
    const changed = new Set(ids)
    if (changed.size !== ids.length || ids.some(id => !valid.has(id))) throw new HttpError(409, '计划日期已变化，请刷新后重排')
    const prior = this.calendarPlanOrder({ startDate: date, endDate: date })[date] ?? []
    const ranks = new Map(prior.map((id, index) => [id, index - prior.length]))
    let index = 0
    const merged = candidates.map(item => ({ ...item, calendarOrder: ranks.get(item.id) })).sort(byPlanOrder)
      .map(item => changed.has(item.id) ? ids[index++] : item.id)
    const manualById = new Map(manual.map(item => [item.id, item]))
    const items = merged.filter(id => manualById.has(id)).map((id, order) => {
      const item = manualById.get(id)!
      return !updateManual || (item.order ?? 0) === order ? item : this.saveConfig('plan-items', { ...item, order }, id)
    })
    this.db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(`calendar-plan-order:${date}`, JSON.stringify(merged))
    return { ids: merged, items }
  }

  planReportRuns(iterationIds: string[], from: string, until: string, scope: PlanDates & { projectId?: string; iterationId?: string }) {
    const rows = this.db.prepare(`SELECT runs.json, summary.root_id,
        COALESCE(json_extract(root.json, '$.title'), json_extract(runs.json, '$.title')) AS title,
        CASE WHEN summary.iteration_id = '' THEN json_extract(root.json, '$.dueDate') END AS due_date,
        (SELECT json FROM run_events WHERE run_id = runs.id
          AND json_extract(json, '$.kind') = 'state' AND json_extract(json, '$.at') < ?
          ORDER BY seq DESC LIMIT 1) AS state_at_end,
        (SELECT json FROM run_events WHERE run_id = runs.id
          AND json_extract(json, '$.kind') = 'state' AND json_extract(json, '$.at') < ?
          ORDER BY seq DESC LIMIT 1) AS prior_state
      FROM run_summaries AS summary JOIN runs ON runs.id = summary.id LEFT JOIN runs AS root ON root.id = summary.root_id
      WHERE summary.created_at < ?
        AND (summary.iteration_id IN (SELECT value FROM json_each(?))
          OR (summary.iteration_id = '' AND ${taskPlanOverlap}))
        ${scope.projectId ? 'AND summary.project_id = ?' : ''} ${scope.iterationId ? 'AND summary.iteration_id = ?' : ''}
      ORDER BY summary.created_at DESC, runs.rowid DESC`).all(until, from, until, JSON.stringify(iterationIds), scope.startDate, scope.endDate,
        ...(scope.projectId ? [scope.projectId] : []), ...(scope.iterationId ? [scope.iterationId] : []))
    return rows.flatMap(row => {
      const current = parse<Run>(row)
      const snapshot = (boundary: string, value: unknown): Run | undefined => {
        if (current.createdAt >= boundary) return
        if (current.updatedAt < boundary) return current
        if (typeof value !== 'string') return
        const { at, data } = JSON.parse(value) as { at: string; data: RunState }
        const attempts = data.attempts ?? current.attempts.map(group => group.filter(attempt => attempt.startedAt < boundary)
          .map(attempt => attempt.endedAt && attempt.endedAt < boundary ? attempt
            : { number: attempt.number, startedAt: attempt.startedAt, status: 'running' as const }))
        return { ...current, status: data.status, stageIndex: data.stageIndex ?? current.stageIndex, attempts,
          reviewItems: data.reviewItems, archivedAt: data.archivedAt ?? undefined, continuation: data.continuation,
          updatedAt: at, ...(data.context && { stages: data.context.stages }) }
      }
      const run = snapshot(until, row.state_at_end) ?? {
        ...current, status: 'saved' as const, attempts: [], reviewItems: undefined, archivedAt: undefined,
      }
      if (run.archivedAt) return []
      const before = snapshot(from, row.prior_state)
      const changedInRange = run.status !== before?.status || run.archivedAt !== before?.archivedAt
        || JSON.stringify(run.reviewItems) !== JSON.stringify(before?.reviewItems)
        || run.attempts.some(attempts => attempts.some(attempt => attempt.endedAt && attempt.endedAt >= from && attempt.endedAt < until))
      return [{ run, rootId: String(row.root_id), title: String(row.title),
        dueDate: typeof row.due_date === 'string' ? row.due_date : undefined, status: run.status, changedInRange }]
    })
  }

  runRootId(id: string) {
    const root = this.db.prepare('SELECT root_id FROM run_summaries WHERE id = ?').get(id)?.root_id
    return typeof root === 'string' ? root : undefined
  }

  relatedRuns(id: string): RunGroup | undefined {
    const root = this.runRootId(id)
    if (!root) return undefined
    const rows = this.db.prepare('SELECT json FROM run_summaries WHERE root_id = ? ORDER BY created_at DESC, id DESC').all(root).map(parse<RunSummary>)
    const source = rows.find(run => run.id === root) ?? rows.at(-1)
    return source && { source, runs: rows }
  }

  private runGroups(filters: HistoryFilters): Pick<RunPage, 'records' | 'next'> {
    const { sql: scope, params } = historyScope(filters, 'summary')
    const conditions: string[] = []
    const conditionParams: (string | number)[] = []
    if (filters.status) {
      const candidates = historyScope(filters, 'candidate')
      conditions.push(`(SELECT status FROM run_summaries AS candidate WHERE candidate.root_id = summary.root_id AND ${candidates.sql}
        ORDER BY updated_at DESC, id DESC LIMIT 1) = ?`)
      conditionParams.push(...candidates.params, filters.status)
    }
    if (filters.query) {
      conditions.push(`MAX(instr(summary.search, ?) > 0 OR EXISTS (SELECT 1 FROM configs WHERE
        ((kind = 'projects' AND id = summary.project_id) OR (kind = 'iterations' AND id = summary.iteration_id))
        AND instr(lower(json_extract(configs.json, '$.name')), ?) > 0)) = 1`)
      conditionParams.push(filters.query.toLowerCase(), filters.query.toLowerCase())
    }
    const [priority, updated, rootId] = filters.cursor?.split('|', 3) ?? []
    if (updated && rootId) {
      conditions.push('(priority, latest, root_id) < (?, ?, ?)')
      conditionParams.push(Number(priority ?? 0), updated, rootId)
    }
    const roots = this.db.prepare(`SELECT root_id, MAX(updated_at) AS latest,
        MAX(CASE WHEN status = 'saved' THEN 1 ELSE 0 END) AS priority
      FROM run_summaries AS summary WHERE ${scope} GROUP BY root_id
      ${conditions.length ? `HAVING ${conditions.join(' AND ')}` : ''}
      ORDER BY priority DESC, latest DESC, root_id DESC LIMIT ?`)
      .all(...params, ...conditionParams, filters.limit + 1)
    const page = roots.slice(0, filters.limit)
    const records = this.groupRecords(page.map(row => String(row.root_id)), historyScope(filters), true)
    const last = page.at(-1)
    return { records, next: last && roots.length > filters.limit ? `${last.priority}|${last.latest}|${last.root_id}` : undefined }
  }

  private groupRecords(roots: string[], { sql: scope, params }: ReturnType<typeof historyScope>, includeRounds: boolean): RunGroup[] {
    const members = this.db.prepare(`SELECT json FROM run_summaries WHERE root_id = ? AND ${scope}
      ORDER BY updated_at DESC, id DESC${includeRounds ? '' : ' LIMIT 1'}`)
    const sourceRun = this.db.prepare(`SELECT summary.json, json_extract(runs.json, '$.dueDate') AS due_date,
      json_extract(runs.json, '$.taskPlan.status') AS task_plan_status,
      json_extract(project.json, '$.archivedAt') AS project_archived_at,
      json_extract(iteration.json, '$.archivedAt') AS iteration_archived_at,
      json_extract(iteration.json, '$.schedule.status') AS iteration_plan_status
      FROM run_summaries AS summary LEFT JOIN runs ON runs.id = summary.id AND summary.iteration_id = ''
      LEFT JOIN configs AS project ON project.kind = 'projects' AND project.id = summary.project_id
      LEFT JOIN configs AS iteration ON iteration.kind = 'iterations' AND iteration.id = summary.iteration_id
      WHERE summary.id = ?`)
    const latestForPlan = this.db.prepare(`SELECT id, status FROM run_summaries WHERE root_id = ? AND archived = 0
      ORDER BY created_at DESC, rowid DESC LIMIT 1`)
    const forkCount = this.db.prepare(`SELECT COUNT(*) AS count FROM run_summaries WHERE root_id = ?
      AND json_extract(json, '$.contextMode') = 'fork'`)
    return roots.flatMap(root => {
      const runs = members.all(root, ...params).map(parse<RunSummary>)
      const row = sourceRun.get(root)
      const source = row ? parse<RunSummary>(row) : runs[0]
      const forks = forkCount.get(root)
      if (!source || !runs.length) return []
      const delivery = includeRounds && (source.openReviewIds || source.stageNeedsReview || runs.some(run => run.stageNeedsReview))
        ? this.taskDelivery(runs[0].id) : undefined
      let planStatus = (source.iterationId ? row?.iteration_plan_status : row?.due_date ? row.task_plan_status : undefined) as PlanStatus | null | undefined
      if (!source.iterationId && row?.due_date && !planStatus) {
        const latest = latestForPlan.get(root) ?? runs[0]
        const currentDelivery = latest.id === runs[0].id ? delivery : undefined
        const planDelivery = latest.status === 'succeeded'
          ? currentDelivery ?? this.taskDelivery(String(latest.id)) : undefined
        const counts = planDelivery && deliveryCounts(planDelivery)
        planStatus = scheduledPlanStatus({ status: String(latest.status), complete: !!counts && !counts.remaining && !counts.blockedStages })
      }
      const inheritedArchive: InheritedArchive | undefined = source.archivedAt ? undefined
        : typeof row?.project_archived_at === 'string' ? { kind: 'project', archivedAt: row.project_archived_at }
        : typeof row?.iteration_archived_at === 'string' ? { kind: 'iteration', archivedAt: row.iteration_archived_at } : undefined
      return [{ source, runs, ...(inheritedArchive && { inheritedArchive }), forkCount: Number(forks?.count ?? 0), ...(delivery && { delivery: deliveryLabel(delivery) }),
        ...(planStatus && { planStatus }) }]
    })
  }

  private recentGroupRows(projectIds: string[], iterationId: string | undefined, limit: number) {
    const { sql: scope, params } = recentHistoryScope({ archived: false, iterationId, limit })
    return this.db.prepare(`WITH grouped AS (
        SELECT project_id, root_id, MAX(updated_at) AS latest, MAX(CASE WHEN status = 'saved' THEN 1 ELSE 0 END) AS priority
        FROM run_summaries WHERE ${scope} AND project_id IN (SELECT value FROM json_each(?))
        GROUP BY project_id, root_id
      ), ranked AS (
        SELECT *, ROW_NUMBER() OVER (PARTITION BY project_id ORDER BY priority DESC, latest DESC, root_id DESC) AS position
        FROM grouped
      )
      SELECT ranked.project_id, ranked.root_id, recent.id AS run_id,
        COALESCE(json_extract(source.json, '$.title'), json_extract(recent.json, '$.title')) AS title
      FROM ranked JOIN run_summaries recent ON recent.id = (
        SELECT id FROM run_summaries WHERE ${scope} AND root_id = ranked.root_id AND project_id = ranked.project_id
        ORDER BY updated_at DESC, id DESC LIMIT 1
      )
      LEFT JOIN run_summaries source ON source.id = ranked.root_id
      WHERE ranked.position <= ? ORDER BY ranked.project_id, ranked.position`)
      .all(...params, JSON.stringify(projectIds), ...params, limit)
  }

  recentRunGroups(projectId: string, iterationId: string | undefined, limit: number): RunGroup[] {
    const roots = this.recentGroupRows([projectId], iterationId, limit).map(row => String(row.root_id))
    return this.groupRecords(roots, recentHistoryScope({ projectId, iterationId, limit, archived: false }), false)
  }

  recentProjectTasks(limit: number): RecentProjectTasks {
    const projectIds = this.listConfig('projects').filter(project => !project.archivedAt).map(project => project.id)
    const groups: RecentProjectTasks = Object.fromEntries(projectIds.map(id => [id, []]))
    for (const { project_id, run_id, title } of this.recentGroupRows(projectIds, undefined, limit)) {
      groups[String(project_id)].push({ runId: String(run_id), title: String(title) })
    }
    return groups
  }

  runPage(filters: HistoryFilters): RunPage {
    const page = this.runGroups(filters)
    const projects = this.db.prepare('SELECT project_id AS id, MAX(project_name) AS name FROM run_summaries GROUP BY project_id').all()
      .map(row => ({ id: String(row.id), name: String(row.name) }))
    const iterations = this.db.prepare("SELECT iteration_id AS id, MAX(iteration_name) AS name, project_id FROM run_summaries WHERE iteration_id <> '' GROUP BY project_id, iteration_id").all()
      .map(row => ({ id: String(row.id), name: String(row.name), projectId: String(row.project_id) }))
    const { sql: scope, params } = historyScope(filters)
    const scopeHasRuns = !!this.db.prepare(`SELECT 1 FROM run_summaries WHERE ${scope} LIMIT 1`).get(...params)
    return { ...page, projects, iterations, scopeHasRuns }
  }

  getRun(id: string): Run | undefined {
    const row = this.db.prepare('SELECT json FROM runs WHERE id = ?').get(id)
    return row && parse<Run>(row)
  }

  goalImage(runId: string, id: string) {
    const row = this.db.prepare('SELECT mime, bytes FROM goal_images WHERE run_id = ? AND id = ?').get(runId, id)
    if (!row) throw new HttpError(404, '找不到任务图片')
    return { mimeType: row.mime as GoalImageContent['mimeType'], bytes: Buffer.from(row.bytes as Uint8Array) }
  }

  filePreview(runId: string, stage: number, attempt: number, path: string) {
    const row = this.db.prepare('SELECT json FROM run_file_previews WHERE run_id = ? AND stage = ? AND attempt = ? AND path = ?')
      .get(runId, stage, attempt, path)
    return row ? parse<FileChangePreview>(row) : null
  }

  recordFilePreviews(attempt: Attempt, previews: Map<string, FileChangePreview>) {
    this.pendingFilePreviews.set(attempt, previews)
  }

  private replaceGoalImages(runId: string, images: NonNullable<Dispatch['goalImages']>) {
    const existing = this.db.prepare('SELECT id FROM goal_images WHERE run_id = ?').all(runId)
    for (const { id, content } of images) {
      if (!content) {
        if (!existing.some(row => row.id === id)) throw new HttpError(400, '任务图片已失效，请重新粘贴')
        continue
      }
      this.writeImage(runId, id, content)
    }
    for (const row of existing) {
      if (!images.some(image => image.id === row.id)) this.db.prepare('DELETE FROM goal_images WHERE run_id = ? AND id = ?').run(runId, row.id)
    }
  }

  private writeImage(runId: string, id: string, content: GoalImageContent) {
    const bytes = Buffer.from(content.data, 'base64')
    const valid = content.mimeType === 'image/png' ? bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
      : content.mimeType === 'image/jpeg' ? bytes.subarray(0, 3).toString('hex') === 'ffd8ff'
      : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
    if (bytes.length > maxGoalImageBytes) throw new HttpError(400, '每张图片最大 3 MB')
    if (!valid) throw new HttpError(400, '图片格式与内容不符')
    this.db.prepare('INSERT OR REPLACE INTO goal_images (run_id, id, mime, bytes) VALUES (?, ?, ?, ?)').run(runId, id, content.mimeType, bytes)
  }

  saveReview(run: Run, itemId: string, screenshot?: GoalImageContent | null) {
    run.updatedAt = new Date().toISOString()
    this.persistRun(run, false, false, undefined, { itemId, content: screenshot })
  }

  saveRun(run: Run, contextChanged = false, taskChanged = false, images?: Dispatch['goalImages']) {
    run.updatedAt = new Date().toISOString()
    this.persistRun(run, contextChanged, taskChanged, images)
  }

  saveRunTitle(run: Run, title: string) {
    const renamed = { ...run, title, hasCustomTitle: true }
    // The activity timestamp determines which continuation opens from task history.
    this.persistRun(renamed, false, true)
    Object.assign(run, { title, hasCustomTitle: renamed.hasCustomTitle, revision: renamed.revision })
  }

  saveRunPlan(run: Run, fields: Pick<Run, 'dueDate' | 'taskPlan' | 'title' | 'hasCustomTitle'>) {
    const updated = { ...run, ...fields }
    this.persistRun(updated, false, true)
    Object.assign(run, fields, { revision: updated.revision })
  }

  private removeTaskCalendarRank(id: string) {
    const previous = this.db.prepare(`SELECT ${taskPlanStart} AS start_date FROM runs AS root WHERE id = ?
      AND json_extract(root.json, '$.dueDate') IS NOT NULL`).get(id)?.start_date
    if (typeof previous !== 'string') return
    this.db.prepare(`UPDATE settings SET value = (SELECT json_group_array(value) FROM json_each(settings.value) WHERE value <> ?)
      WHERE key = ? AND EXISTS (SELECT 1 FROM json_each(settings.value) WHERE value = ?)`)
      .run(`task:${id}`, `calendar-plan-order:${previous}`, `task:${id}`)
  }

  private persistRun(run: Run, contextChanged: boolean, taskChanged: boolean, images?: Dispatch['goalImages'],
    reviewImage?: { itemId: string; content?: GoalImageContent | null }) {
    this.flushOutput()
    const attempt = run.attempts[run.stageIndex]?.at(-1)
    const previews = attempt && this.pendingFilePreviews.get(attempt)
    const { event, changed, created } = this.transaction(() => {
      if (reviewImage) {
        const { itemId } = reviewImage
        const previous = this.getRun(run.id)?.reviewItems?.find(item => item.id === itemId)?.review?.status ?? 'pending'
        const next = run.reviewItems?.find(item => item.id === itemId)?.review?.status ?? 'pending'
        if (previous !== next) this.db.prepare('DELETE FROM task_attention_item_resolutions WHERE run_id = ? AND item_id = ?')
          .run(run.id, reviewAttentionId(run.id, itemId))
      }
      if (taskChanged && !run.dueDate && !run.continuation) this.removeTaskCalendarRank(run.id)
      const event = this.writeRun(run, contextChanged, taskChanged, images)
      if (reviewImage?.content) this.writeImage(run.id, reviewImageId(reviewImage.itemId), reviewImage.content)
      if (reviewImage?.content === null) this.db.prepare('DELETE FROM goal_images WHERE run_id = ? AND id = ?').run(run.id, reviewImageId(reviewImage.itemId))
      if (run.status === 'queued' && run.reviewItems?.length) {
        this.db.prepare("DELETE FROM goal_images WHERE run_id = ? AND id LIKE 'review-%'").run(run.id)
      }
      if (attempt && previews) {
        this.db.prepare('DELETE FROM run_file_previews WHERE run_id = ? AND stage = ? AND attempt = ?')
          .run(run.id, run.stageIndex, attempt.number)
        const insert = this.db.prepare('INSERT INTO run_file_previews (run_id, stage, attempt, path, json) VALUES (?, ?, ?, ?, ?)')
        for (const [path, preview] of previews) insert.run(run.id, run.stageIndex, attempt.number, path, JSON.stringify(preview))
      }
      if (terminalStatuses.has(run.status)) packRunEvents(this.db, run.id)
      return { event, ...this.updateTaskNotices(run, event.at) }
    })
    if (attempt && previews) this.pendingFilePreviews.delete(attempt)
    this.events.emit(run.id, event)
    if (changed) this.events.emit(taskNoticeEvent, created)
  }

  saveConversationArchive(targets: Run[], archivedAt?: string) {
    if (!targets.length) return
    this.flushOutput()
    const committed = this.transaction(() => targets.map(target => {
      const run = { ...target, archivedAt, updatedAt: new Date().toISOString() }
      const event = this.writeRun(run)
      return { run, event, ...this.updateTaskNotices(run, event.at) }
    }))
    for (const { run, event, changed, created } of committed) {
      this.events.emit(run.id, event)
      if (changed) this.events.emit(taskNoticeEvent, created)
    }
  }

  deleteArchivedConversations(selection: Pick<ArchivedRun, 'id' | 'archivedAt'>[]) {
    const roots = new Set(selection.map(({ id }) => id))
    if (!roots.size || roots.size !== selection.length) throw new HttpError(400, '请选择不同的归档会话')
    this.flushOutput()
    this.transaction(() => {
      const ids = selection.flatMap(({ id, archivedAt }) => {
        const run = this.getRun(id)
        if (!run) throw new HttpError(404, '找不到任务')
        if (this.runRootId(id) !== id || run.continuation) throw new HttpError(409, '请在任务记录中删除整个会话')
        if (!run.archivedAt && this.runArchiveParent(run)) throw new HttpError(409, '随上级归档的任务不能单独删除')
        if (!run.archivedAt || run.archivedAt !== archivedAt) throw new HttpError(409, '归档状态已变更，请重新确认')
        const targets = this.conversationRuns(id)
        if (targets.some(target => !target.archivedAt || !canArchiveTask(target))) {
          throw new HttpError(409, '仅可删除已完整归档且执行已结束的会话')
        }
        return targets.map(target => target.id)
      })
      deleteRunData(this.db, ids)
      removeRunExperienceSources(this.db, ids)
      removePlanOrderItems(this.db, new Set([...roots].map(id => `task:${id}`)))
    })
    this.events.emit(taskNoticeEvent, [])
  }

  private updateTaskNotices(run: Run, at: string) {
    const next = taskNotices(run, at)
    const removed = this.db.prepare(`DELETE FROM task_notices WHERE run_id = ? AND actionable = 1
      AND notice_key NOT IN (SELECT value FROM json_each(?))`).run(run.id, JSON.stringify(next.map(notice => notice.key)))
    const insert = this.db.prepare(`INSERT INTO task_notices (run_id, notice_key, actionable, json) VALUES (?, ?, ?, ?)
      ON CONFLICT(run_id, notice_key) DO NOTHING RETURNING id`)
    const created = next.flatMap(({ key, ...notice }) => {
      const row = insert.get(run.id, key, Number(notice.kind === 'action'), JSON.stringify(notice))
      return row ? [{ ...notice, id: Number(row.id) }] : []
    })
    return { changed: !!removed.changes || !!created.length, created }
  }

  listTaskNotices(): TaskNotification[] {
    const rows = this.db.prepare(`SELECT id, json FROM task_notices WHERE actionable = 1 OR id IN (
      SELECT id FROM task_notices WHERE actionable = 0 ORDER BY id DESC LIMIT 50
    ) ORDER BY id DESC`).all()
    return rows.map(row => ({ ...parse<Omit<TaskNotification, 'id'>>(row), id: Number(row.id) }))
  }

  subscribeTaskNotices(callback: (created: TaskNotification[]) => void) {
    this.events.on(taskNoticeEvent, callback)
    return () => this.events.off(taskNoticeEvent, callback)
  }

  writeRun(run: Run, contextChanged = false, taskChanged = false, images?: Dispatch['goalImages']) {
    run.revision = (run.revision ?? 0) + 1
    const { status, stageIndex, attempts, pending, queuedFollowups, started, updatedAt, archivedAt, error, approvalMode, revision, durationMs, continuation, sessionWait } = run
    const state: RunState = { status, stageIndex, attempts, pending, queuedFollowups: queuedFollowups ?? [], started, updatedAt, archivedAt: archivedAt ?? null, error: error ?? null, approvalMode, revision, durationMs, continuation, sessionWait }
    if (run.recovery) state.recovery = run.recovery
    if (run.reviewItems) state.reviewItems = run.reviewItems
    if (contextChanged) {
      const { project, iteration, resources, stages, accounts, savedContext } = run
      state.context = { project, iteration, resources, stages, accounts, savedContext }
    }
    if (taskChanged) {
      const { title, hasCustomTitle, goal, goalImages, brief, details, taskType, apiFiles, apiExcluded, extraResourceIds, workspaceDirectory, dueDate, taskPlan } = run
      state.task = { title, hasCustomTitle, goal, goalImages, brief, details, taskType, apiFiles, apiExcluded, extraResourceIds, workspaceDirectory, dueDate, taskPlan }
    }
    this.db.prepare('INSERT INTO runs VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json')
      .run(run.id, run.createdAt, JSON.stringify(run))
    if (images) this.replaceGoalImages(run.id, images)
    this.saveSummary(run)
    return this.insertEvent(run, 'state', '执行状态', state)
  }

  private event(run: Run, kind: EventKind, name: string, data: unknown): Omit<RunEvent, 'seq'> {
    return { stageIndex: run.stageIndex, attempt: run.attempts[run.stageIndex]?.length ?? 0,
      at: new Date().toISOString(), kind, name, data }
  }

  insertEvent(run: Run, kind: EventKind, name: string, data: unknown): RunEvent {
    const event = this.event(run, kind, name, data)
    const result = this.db.prepare('INSERT INTO run_events (run_id, json) VALUES (?, ?)').run(run.id, JSON.stringify(event))
    return { ...event, seq: Number(result.lastInsertRowid) }
  }

  append(run: Run, kind: EventKind, name: string, data: unknown) {
    this.flushOutput()
    const event = this.insertEvent(run, kind, name, data)
    this.events.emit(run.id, event)
    return event
  }

  appendOutput(run: Run, kind: EventKind, name: string, data: unknown) {
    this.outputBatch.push({ id: run.id, json: JSON.stringify(this.event(run, kind, name, data)) })
    if (this.outputBatch.length >= 50) this.flushOutput()
    else this.scheduleOutput()
  }

  private scheduleOutput(delay = 25) {
    this.outputTimer ??= setTimeout(() => {
      try { this.flushOutput() }
      catch (error) { console.error('写入任务输出失败', error); this.scheduleOutput(1000) }
    }, delay)
  }

  private flushOutput() {
    clearTimeout(this.outputTimer)
    this.outputTimer = undefined
    if (!this.outputBatch.length) return
    const insert = this.db.prepare('INSERT INTO run_events (run_id, json) VALUES (?, ?)')
    const committed = this.transaction(() => this.outputBatch.map(({ id, json }) => ({
      id, event: { ...parse<RunEvent>({ json }), seq: Number(insert.run(id, json).lastInsertRowid) },
    })))
    this.outputBatch = []
    for (const { id, event } of committed) this.events.emit(id, event)
  }

  history(runId: string, after: number, limit = 500, selection?: EventSelection): RunEvent[] {
    return readEventPage(this.db, runId, after, limit, selection)
  }

  eventCursor(runId: string) {
    return Number(this.db.prepare('SELECT max(seq) AS seq FROM run_events WHERE run_id = ?').get(runId)?.seq ?? 0)
  }

  attemptRange(run: Run, stage: number, attempt: number) {
    const firstState = this.db.prepare(`SELECT seq FROM run_events WHERE run_id = ?
      AND json_extract(json, '$.kind') = 'state'
      AND json_extract(json, '$.stageIndex') = ? AND json_extract(json, '$.attempt') = ?
      ORDER BY seq LIMIT 1`)
    const start = firstState.get(run.id, stage, attempt)?.seq
    const nextStage = run.attempts.findIndex((attempts, index) => index > stage && attempts.length > 0)
    const nextAttempt = run.attempts[stage]?.find(item => item.number > attempt)
    const end = nextAttempt ? firstState.get(run.id, stage, nextAttempt.number)?.seq
      : nextStage >= 0 ? firstState.get(run.id, nextStage, run.attempts[nextStage][0].number)?.seq : undefined
    // An attempt's running state is saved before any of its prompt or output events.
    return { after: start === undefined ? 0 : Number(start) - 1, through: end === undefined ? undefined : Number(end) - 1 }
  }

  turnBoundary(runId: string, stage: number, attempt: number, seq: number) {
    const start = this.db.prepare(`SELECT 1 FROM run_events WHERE run_id = ? AND seq = ?
      AND json_extract(json, '$.kind') = 'turn' AND json_extract(json, '$.name') = 'started'
      AND json_extract(json, '$.stageIndex') = ? AND json_extract(json, '$.attempt') = ?`).get(runId, seq, stage, attempt)
    if (!start) throw new HttpError(404, '找不到该次尝试下的会话轮次')
    const end = this.db.prepare(`SELECT seq, json_extract(json, '$.name') AS name FROM run_events
      WHERE run_id = ? AND seq > ? AND json_extract(json, '$.kind') = 'turn'
      AND json_extract(json, '$.stageIndex') = ? AND json_extract(json, '$.attempt') = ?
      AND (json_extract(json, '$.name') = 'started'
        OR (json_extract(json, '$.name') = 'finished' AND json_extract(json, '$.data.turn') = ?))
      ORDER BY seq LIMIT 1`).get(runId, seq, stage, attempt, seq)
    return end ? Number(end.seq) - (end.name === 'started' ? 1 : 0) : undefined
  }

  conversationEvents(runId: string, compact = false): RunEvent[] {
    return this.db.prepare(`SELECT seq, ${compact ? `CASE WHEN json_extract(json, '$.name') = 'started'
      THEN json_set(json, '$.data.text', substr(json_extract(json, '$.data.text'), 1, 320))
      ELSE json_remove(json, '$.data.text') END` : 'json'} AS json FROM run_events WHERE run_id = ?
      AND (${conversationEventFilter})
      ORDER BY seq`).all(runId).map(row => ({ ...parse<RunEvent>(row), seq: Number(row.seq) }))
  }

  *sessionUsageEvents(runId: string, stage: number, attempt: number) {
    const rows = this.db.prepare(`SELECT json FROM run_events WHERE run_id = ?
      AND json_extract(json, '$.stageIndex') = ? AND json_extract(json, '$.attempt') = ?
      AND (${sessionUsageFilter})
      ORDER BY seq DESC`).iterate(runId, stage, attempt)
    for (const row of rows) yield parse<RunEvent>(row)
  }

  attemptHistorySize(runId: string, stage: number, attempt: number) {
    const row = this.db.prepare(`SELECT COALESCE(SUM(length(json)), 0) + COALESCE((
      SELECT chars FROM run_display_event_sizes WHERE run_id = ? AND stage = ? AND attempt = ?
    ), 0) AS size FROM run_events WHERE run_id = ?
      AND json_extract(json, '$.stageIndex') = ? AND json_extract(json, '$.attempt') = ?
      AND json_extract(json, '$.kind') IN ('input', 'agent_text', 'agent_item', 'test_output')`).get(runId, stage, attempt, runId, stage, attempt)
    return Number(row?.size ?? 0)
  }

  subscribe(runId: string, callback: (event: RunEvent) => void) {
    this.events.on(runId, callback)
    return () => this.events.off(runId, callback)
  }

  close() {
    if (this.db.isOpen) { this.flushOutput(); this.db.close() }
    if (this.runnerLock?.isOpen) this.runnerLock.close()
  }
}
