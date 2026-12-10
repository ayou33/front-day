import { createHash, randomUUID } from 'node:crypto'
import { promptTemplateError, renderPromptTemplate } from '../../shared/prompt-templates.ts'
import type { PromptTemplateDefinition, PromptTemplateDetail, PromptTemplateSnapshot, PromptTemplateVersion } from '../../shared/prompt-templates.ts'
import { HttpError } from '../errors.ts'
import type { Store } from '../storage/index.ts'
import { promptTemplateDefinitions, promptTemplates } from './catalog.ts'

type TemplateSettings = { activeId: string | null; history: PromptTemplateVersion[] }

export function requirePromptTemplate(id: string) {
  const definition = promptTemplateDefinitions.get(id)
  if (!definition) throw new HttpError(404, '找不到提示词模板')
  return definition
}

export function builtinPrompt(definition: PromptTemplateDefinition): PromptTemplateVersion {
  const version = createHash('sha256').update(JSON.stringify([definition.body, definition.contract])).digest('hex').slice(0, 12)
  return { id: `builtin-${version}`, body: definition.body, source: 'builtin' }
}

function settingsKey(id: string, project?: string) {
  return `prompt-template:${project ?? ''}:${id}`
}

function readSettings(store: Store, id: string, project?: string): TemplateSettings {
  const row = store.db.prepare('SELECT value FROM settings WHERE key = ?').get(settingsKey(id, project))
  return row ? JSON.parse(String(row.value)) as TemplateSettings : { activeId: null, history: [] }
}

export function promptTemplateDetail(store: Store, id: string, project?: string): PromptTemplateDetail {
  const definition = requirePromptTemplate(id)
  if (project && (!definition.project || !store.getConfig('projects', project))) throw new HttpError(404, '此项目没有对应的提示词模板')
  const builtin = builtinPrompt(definition)
  const inherited = project ? promptTemplateDetail(store, id).effective : builtin
  const state = readSettings(store, id, project)
  return { definition, inherited, effective: state.history.find(version => version.id === state.activeId) ?? inherited, ...state }
}

export function savePromptTemplate(store: Store, id: string, project: string | undefined,
  input: { expected: string; body: string } | { expected: string; activate: string | null }) {
  if (project && store.getConfig('projects', project)?.archivedAt) throw new HttpError(409, '请先恢复归档项目')
  return store.transaction(() => {
    const { definition, effective, history } = promptTemplateDetail(store, id, project)
    if (effective.id !== input.expected) throw new HttpError(409, '模板已更新，请重新打开后核对')
    let activeId: string | null
    if ('body' in input) {
      const body = input.body.trim()
      const error = promptTemplateError(definition, body)
      if (error) throw new HttpError(400, error)
      const version = history.find(version => version.body === body) ?? {
        body, id: randomUUID(), source: project ? 'project' : 'global', savedAt: new Date().toISOString(),
      } satisfies PromptTemplateVersion
      if (!history.includes(version)) history.unshift(version)
      activeId = version.id
    } else {
      activeId = input.activate
      if (activeId && !history.some(version => version.id === activeId)) throw new HttpError(404, '找不到该模板版本')
    }
    store.db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(settingsKey(id, project), JSON.stringify({ activeId, history }))
    return promptTemplateDetail(store, id, project)
  })
}

export function runPromptTemplates(store: Store, project: string, taskType?: string): PromptTemplateSnapshot {
  const scope = store.getConfig('projects', project) ? project : undefined
  return Object.fromEntries(promptTemplates.filter(definition => definition.group === '任务执行' || definition.id === `type-${taskType}`)
    .map(definition => [definition.id, promptTemplateDetail(store, definition.id, scope).effective]))
}

export function promptBody(id: string, version?: PromptTemplateVersion, values?: Record<string, string>, used?: Set<string>) {
  const definition = requirePromptTemplate(id)
  return renderPromptTemplate(version?.body ?? definition.body, values, used)
}

export function promptInstructions(id: string, version?: PromptTemplateVersion) {
  const { contract, variables } = requirePromptTemplate(id)
  if (variables?.protocol) return promptBody(id, version, { protocol: contract ?? '' })
  return [promptBody(id, version), contract].filter(Boolean).join('\n')
}

export function apiAgentInstructions(version: PromptTemplateVersion | undefined, readOnly: boolean) {
  return promptInstructions('api-agent', version) + (readOnly ? '\n本任务使用只读模式，允许阅读和整理资料。' : '')
}
