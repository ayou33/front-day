import { isApiExecutor, usesCloudInference } from '../shared/contracts.ts'
import { engineHealthStatus } from '../shared/engines.ts'
import type { ExperienceScanResult, ExperienceScanState, ExperienceSettings } from '../shared/project-experiences.ts'
import { HttpError } from './errors.ts'
import { generateModelText, inspectModelApi } from './executors/api/model.ts'
import { inspectEngine } from './executors/local/connections.ts'
import { generateLocalText } from './prompts/local.ts'
import { scanProjectExperiences } from './project-experiences.ts'
import type { Store } from './storage/index.ts'
import { parse } from './storage/parse.ts'

const hour = 3_600_000
const settingsKey = 'experience-learning'
const statusKey = 'experience-learning-status'
const batchSize = 12

function load<T>(store: Store, key: string) {
  const row = store.db.prepare('SELECT value AS json FROM settings WHERE key = ?').get(key)
  return row && parse<T>(row)
}

function save(store: Store, key: string, value: unknown) {
  store.db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value))
}

export function experienceSettings(store: Store): ExperienceSettings {
  return load<ExperienceSettings>(store, settingsKey) ?? { enabled: false, executorId: '', intervalHours: 24, lookbackDays: 30, projects: [] }
}

function scanState(store: Store) {
  return load<Omit<ExperienceScanState, 'running'>>(store, statusKey) ?? {}
}

function requireExperienceExecutor(store: Store, id: string) {
  const executor = store.getExecutor(id, 'optimization')
  if (!executor) throw new HttpError(409, '所选经验执行器不可用，请检查引擎或 API 配置')
  return executor
}

export function experienceGenerator(store: Store, id: string, signal?: AbortSignal) {
  const executor = requireExperienceExecutor(store, id)
  const excludedEnv = store.listConfig('accounts').map(account => account.secretEnv)
  const api = isApiExecutor(executor)
  const external = usesCloudInference(api ? undefined : executor)
  // Capture credentials before starting any asynchronous operation against this Store.
  const key = api ? store.modelApiKey(executor.id) : undefined
  return {
    external,
    generate: (input: string, instructions: string) => isApiExecutor(executor)
      ? generateModelText(executor, key!, input, instructions, { signal, tokens: 2400 })
      : generateLocalText(executor, excludedEnv, input, instructions, signal),
  }
}

export async function checkExperienceExecutor(store: Store, id: string, cwd: string) {
  const executor = requireExperienceExecutor(store, id)
  if (isApiExecutor(executor)) {
    const health = await inspectModelApi(executor, store.modelApiKey(executor.id))
    if (health.status !== 'ready') throw new HttpError(409, health.message)
    return { status: 'ready' as const, message: health.message }
  }
  const health = await inspectEngine(executor, cwd, store.listConfig('accounts').map(account => account.secretEnv))
  const status = engineHealthStatus(health)
  if (status !== 'ready' && status !== 'unknown') throw new HttpError(409, health.message ?? '引擎连接检查失败')
  return { status, message: health.message ?? '本机引擎已连接并通过认证。' }
}

export async function saveExperienceSettings(store: Store, next: ExperienceSettings, cwd: string) {
  const previous = experienceSettings(store)
  if (next.enabled && !next.projects.length) throw new HttpError(409, '至少选择一个参与扫描的项目')
  function validateScopes() {
    for (const entry of next.projects) {
      const project = store.getConfig('projects', entry.projectId)
      if (!project) throw new HttpError(409, '所选扫描项目不存在')
      const iteration = entry.iterationId && store.getConfig('iterations', entry.iterationId)
      if (entry.iterationId && (!iteration || iteration.projectId !== project.id)) throw new HttpError(409, '所选扫描迭代不属于该项目')
    }
  }
  validateScopes()
  if (next.enabled) {
    const executor = requireExperienceExecutor(store, next.executorId)
    const api = isApiExecutor(executor)
    if (usesCloudInference(api ? undefined : executor) && next.projects.some(entry => !entry.allowApi)) {
      throw new HttpError(409, '使用云端模型时，需要授权发送所有参与项目的裁剪记录')
    }
    if (!previous.enabled || previous.executorId !== next.executorId || scanState(store).error) {
      await checkExperienceExecutor(store, executor.id, cwd)
    } else if (api) {
      store.modelApiKey(executor.id)
    }
  }
  if (JSON.stringify(experienceSettings(store)) !== JSON.stringify(previous)) throw new HttpError(409, '经验设置已变更，请刷新后重试')
  store.transaction(() => {
    validateScopes()
    save(store, settingsKey, next)
    save(store, statusKey, { lastScan: scanState(store).lastScan })
  })
  return next
}

type Cursor = { time: string; id: string }

export class ExperienceLearning {
  private timer?: NodeJS.Timeout
  private controller?: AbortController
  private pending?: Promise<ExperienceScanResult>
  private readonly store: () => Store
  private readonly busy: () => boolean
  private readonly generator: typeof experienceGenerator

  constructor(store: () => Store, busy: () => boolean, generator: typeof experienceGenerator = experienceGenerator) {
    this.store = store
    this.busy = busy
    this.generator = generator
  }

  start() {
    this.timer ??= setInterval(() => this.tick(), 30_000).unref()
  }

  status(store: Store): ExperienceScanState {
    return { ...scanState(store), running: !!this.pending }
  }

  configurationChanged() {
    this.controller?.abort()
  }

  tick() {
    if (this.busy()) { this.configurationChanged(); return }
    if (this.pending) return
    const store = this.store()
    const config = experienceSettings(store)
    if (!config.enabled || Date.parse(scanState(store).nextScan ?? '') > Date.now()) return
    return this.run(store, config, true).catch(() => {})
  }

  runNow(store: Store) {
    if (this.pending) throw new HttpError(409, '已有扫描正在进行，请稍后重试')
    if (this.busy() || store !== this.store()) throw new HttpError(409, '请等当前任务或数据目录操作结束后再扫描')
    const config = experienceSettings(store)
    if (!config.executorId || !config.projects.length) throw new HttpError(409, '请先保存默认执行器和扫描范围')
    return this.run(store, config, false)
  }

  private run(store: Store, config: ExperienceSettings, background: boolean) {
    const controller = this.controller = new AbortController()
    const { signal } = controller
    const current = () => !signal.aborted && this.store() === store
    this.pending = this.scan(store, config, signal, current).catch(error => {
      if (!current()) throw new HttpError(409, '扫描已取消，可以重新开始')
      if (background) save(store, statusKey, { ...scanState(store), nextScan: new Date(Date.now() + hour / 2).toISOString(),
        error: '自动总结已暂停，将稍后重试。可在此检查或更换执行器。' })
      throw error
    }).finally(() => {
      this.pending = undefined
      this.controller = undefined
    })
    return this.pending
  }

  async pause() {
    this.configurationChanged()
    await this.pending?.catch(() => {})
  }

  async close() {
    clearInterval(this.timer)
    this.timer = undefined
    await this.pause()
  }

  private async scan(store: Store, config: ExperienceSettings, signal: AbortSignal, current: () => boolean) {
    const { external, generate } = this.generator(store, config.executorId, signal)
    const started = Date.now()
    const since = new Date(started - config.lookbackDays * 24 * hour).toISOString()
    const result: ExperienceScanResult = { runs: 0, created: 0, more: false }
    const scopes = config.projects.filter(scope => {
      const project = store.getConfig('projects', scope.projectId)
      const iteration = scope.iterationId && store.getConfig('iterations', scope.iterationId)
      return project && !project.archivedAt && (!scope.iterationId || (iteration && iteration.projectId === project.id && !iteration.archivedAt))
    })
    if (!scopes.length) {
      throw new HttpError(409, '所选项目或迭代不可扫描，请检查扫描范围')
    }
    if (external && scopes.some(scope => !scope.allowApi)) throw new HttpError(409, '使用云端模型前，请授权发送参与项目的裁剪记录')
    for (const scope of scopes) {
      if (!current() || this.busy()) throw new HttpError(409, '有任务正在执行，扫描已暂停，可以稍后重试')
      const key = `experience-cursor:${scope.projectId}:${scope.iterationId ?? ''}`
      const previous = load<Cursor>(store, key)
      const cursor = previous && previous.time >= since ? previous : { time: since, id: '' }
      const rows = store.db.prepare(`SELECT updated_at AS time, id FROM run_summaries WHERE project_id = ? AND archived = 0
        AND (? IS NULL OR iteration_id = ?) AND status IN ('succeeded','failed','stopped','interrupted')
        AND (updated_at, id) > (?, ?) AND updated_at < ?
        ORDER BY updated_at, id LIMIT ?`)
        .all(scope.projectId, scope.iterationId ?? null, scope.iterationId ?? null, cursor.time, cursor.id,
          new Date(started).toISOString(), batchSize + 1).map(row => ({ time: String(row.time), id: String(row.id) }))
      const batch = rows.slice(0, batchSize)
      if (!batch.length) continue
      const summary = await scanProjectExperiences(store, scope.projectId, generate, {
        iterationId: scope.iterationId, newRuns: batch.map(row => row.id), since, external, automatic: true, current,
      })
      if (!current()) throw new HttpError(409, '扫描已取消，可以重新开始')
      save(store, key, batch.at(-1))
      result.runs += batch.length
      result.created += summary.created
      if (rows.length > batchSize) result.more = true
    }
    if (current()) save(store, statusKey, { lastScan: new Date(started).toISOString(),
      nextScan: config.enabled ? new Date(started + (result.more ? 30_000 : config.intervalHours * hour)).toISOString() : undefined })
    return result
  }
}
