import type { DatabaseSync } from 'node:sqlite'
import type { ApiExecutor, Engine, Executor } from '../../shared/contracts.ts'
import { defaultPromptOptimizer, modelApiId, modelApiName, optimizerProviderOptions, promptOptimizerProviders, supportsApiPurpose } from '../../shared/prompt-optimizer.ts'
import type { ModelApiConfig, ModelApiProfile, ModelApiPurpose, PromptOptimizerProvider, PromptOptimizerSelection, PromptOptimizerSettings } from '../../shared/prompt-optimizer.ts'
import { HttpError } from '../errors.ts'
import type { AccountSecrets } from '../secrets.ts'

const optimizerKey = 'prompt-optimizer'
const executorSettingsKey = 'executor-settings-v1'
type StoredProfiles = Partial<Record<PromptOptimizerProvider, { model: string; sealed?: string }>>
type StoredApi = ModelApiConfig & { name?: string; purpose?: ModelApiPurpose; sealed?: string }
type StoredExecutors = { optimizer: PromptOptimizerSelection; profiles: StoredProfiles; custom?: Record<string, StoredApi> }
type LegacyOptimizer = { enabled: boolean; provider: PromptOptimizerProvider } & ({ profiles: StoredProfiles } | { model: string; sealed?: string })

function optimizerBinding(provider: PromptOptimizerProvider) {
  // Keep the original binding for previously saved DeepSeek keys.
  return provider === 'deepseek' ? optimizerKey : `${optimizerKey}:${provider}`
}

export class ModelApiSettings {
  private db: DatabaseSync
  private secrets: AccountSecrets
  private getEngine: (id: string) => Engine | undefined
  private transaction: <T>(run: () => T) => T

  constructor(db: DatabaseSync, secrets: AccountSecrets,
    getEngine: (id: string) => Engine | undefined, transaction: <T>(run: () => T) => T) {
    this.db = db
    this.secrets = secrets
    this.getEngine = getEngine
    this.transaction = transaction
  }

  private storedExecutors(): StoredExecutors {
    const current = this.db.prepare('SELECT value AS json FROM settings WHERE key = ?').get(executorSettingsKey)
    if (current) return JSON.parse(String(current.json)) as StoredExecutors
    const row = this.db.prepare('SELECT value AS json FROM settings WHERE key = ?').get(optimizerKey)
    if (!row) return { optimizer: defaultPromptOptimizer, profiles: {} }
    const saved = JSON.parse(String(row.json)) as LegacyOptimizer
    const { enabled, provider } = saved
    const profiles = 'profiles' in saved ? saved.profiles : { [provider]: { model: saved.model, sealed: saved.sealed } }
    return { optimizer: { enabled, executorId: modelApiId(provider) }, profiles }
  }

  private saveExecutorSettings(settings: StoredExecutors) {
    this.db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(executorSettingsKey, JSON.stringify(settings))
    this.db.prepare('DELETE FROM settings WHERE key = ?').run(optimizerKey)
  }

  hasSecrets() {
    const settings = this.storedExecutors()
    return !!this.db.prepare('SELECT 1 FROM account_secrets LIMIT 1').get()
      || [...Object.values(settings.profiles), ...Object.values(settings.custom ?? {})].some(profile => !!profile.sealed)
  }

  private apiEntries(settings: StoredExecutors): [string, StoredApi][] {
    const defaults = promptOptimizerProviders.flatMap(provider => {
      const profile = settings.profiles[provider]
      return profile ? [[modelApiId(provider), { ...profile, provider }] as [string, StoredApi]] : []
    })
    return [...defaults, ...Object.entries(settings.custom ?? {})]
  }

  modelApis(): ModelApiProfile[] {
    return this.apiEntries(this.storedExecutors()).map(([id, { sealed, name, ...api }]) =>
      ({ ...api, id, name: name || modelApiName(api), hasApiKey: !!sealed }))
  }

  getExecutor(id: string, purpose: 'execution' | 'optimization' = 'execution'): Executor | undefined {
    if (!id.startsWith('api:')) return this.getEngine(id)
    const profile = this.modelApis().find(api => api.id === id && api.hasApiKey && supportsApiPurpose(api, purpose))
    if (!profile) return undefined
    const { provider, model, name } = profile
    return { id, provider, model, name, kind: 'api', mode: 'agent' } satisfies ApiExecutor
  }

  promptOptimizer(): PromptOptimizerSettings {
    const { optimizer } = this.storedExecutors()
    const executor = this.getExecutor(optimizer.executorId, 'optimization')
    return { ...optimizer, enabled: optimizer.enabled && !!executor, executorName: executor?.name }
  }

  savePromptOptimizer(optimizer: PromptOptimizerSelection) {
    return this.transaction(() => {
      if (optimizer.enabled && !this.getExecutor(optimizer.executorId, 'optimization')) throw new HttpError(400, '请选择已配置的本地引擎或厂商 API')
      this.saveExecutorSettings({ ...this.storedExecutors(), optimizer })
      return this.promptOptimizer()
    })
  }

  saveModelApi(config: ModelApiConfig & { name?: string; purpose?: ModelApiPurpose }, apiKey: string | null | undefined, id = modelApiId(config.provider)) {
    return this.transaction(() => {
      const settings = this.storedExecutors()
      const previous = this.apiEntries(settings).find(([key]) => key === id)?.[1]
      if (previous && previous.provider !== config.provider) throw new HttpError(400, '已有配置的厂商不可更改，请新建配置')
      const { provider, ...fields } = config
      const legacy = id === modelApiId(provider)
      const sealed = apiKey === null ? undefined : apiKey === undefined ? previous?.sealed
        : this.secrets.seal(apiKey, legacy ? optimizerBinding(provider) : id, !this.hasSecrets())
      const stored = { ...previous, ...fields, provider, sealed }
      if (legacy) settings.profiles[provider] = stored
      else (settings.custom ??= {})[id] = stored
      if (settings.optimizer.executorId === id && (!sealed || !supportsApiPurpose(stored, 'optimization'))) settings.optimizer.enabled = false
      this.saveExecutorSettings(settings)
      return this.modelApis().find(api => api.id === id)!
    })
  }

  deleteModelApi(id: string) {
    this.transaction(() => {
      const settings = this.storedExecutors()
      const entry = this.apiEntries(settings).find(([key]) => key === id)
      if (!entry) throw new HttpError(404, '找不到厂商配置')
      const [, profile] = entry
      if (id === modelApiId(profile.provider)) delete settings.profiles[profile.provider]
      else if (settings.custom) delete settings.custom[id]
      if (settings.optimizer.executorId === id) settings.optimizer = { ...defaultPromptOptimizer }
      this.saveExecutorSettings(settings)
    })
    return { ok: true }
  }

  clearOptimizerIf(id: string) {
    const settings = this.storedExecutors()
    if (settings.optimizer.executorId === id) this.saveExecutorSettings({ ...settings, optimizer: defaultPromptOptimizer })
  }

  modelApiKey(profileId: string) {
    const id = profileId.startsWith('api:') ? profileId : modelApiId(profileId as PromptOptimizerProvider)
    const profile = this.apiEntries(this.storedExecutors()).find(([key]) => id === key)?.[1]
    const sealed = profile?.sealed
    const label = profile ? optimizerProviderOptions[profile.provider].label : '所选厂商'
    if (!sealed) throw new HttpError(400, `请先保存 ${label} API Key`)
    const binding = id === modelApiId(profile!.provider) ? optimizerBinding(profile!.provider) : id
    try { return this.secrets.open(sealed, binding) }
    catch { throw new HttpError(409, `无法读取保存的 ${label} API Key，请在「引擎与 API」中重新保存`) }
  }
}
