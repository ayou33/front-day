export const promptTemplateLimit = 6000

export type PromptTemplateDefinition = {
  id: string
  label: string
  group: string
  project: boolean
  body: string
  variables?: Record<string, string>
  required?: string[]
  contract?: string
}

export type PromptTemplateVersion = {
  id: string
  body: string
  source: 'builtin' | 'global' | 'project' | 'trial'
  savedAt?: string
}

export type PromptTemplateSnapshot = Partial<Record<string, PromptTemplateVersion>>
export type PromptTemplateDetail = {
  definition: PromptTemplateDefinition
  effective: PromptTemplateVersion
  inherited: PromptTemplateVersion
  activeId: string | null
  history: PromptTemplateVersion[]
}
export type PromptTemplateTrial = { id: string; body: string; attempt: number; revision: number }

const placeholder = /{{\s*([\w-]+)\s*}}/g

export function promptTemplateError(definition: PromptTemplateDefinition, body: string) {
  if (!body.trim() || body.length > promptTemplateLimit) return `正文须为 1 至 ${promptTemplateLimit} 字符`
  const keys = [...body.matchAll(placeholder)].map(match => match[1])
  if (body.replace(placeholder, '').includes('{{')) return '请使用 {{变量名}} 格式'
  const unknown = keys.find(key => !Object.hasOwn(definition.variables ?? {}, key))
  if (unknown) return `此模板没有变量 {{${unknown}}}`
  if (new Set(keys).size !== keys.length) return '同一个变量只能插入一次'
  const missing = definition.required?.find(key => !keys.includes(key))
  if (missing) return `请保留 {{${missing}}}`
}

export function renderPromptTemplate(body: string, values: Record<string, string> = {}, used?: Set<string>) {
  return body.split(/\r?\n\r?\n/).map(paragraph =>
    paragraph.replace(placeholder, (_, key: string) => {
      used?.add(key)
      return Object.hasOwn(values, key) ? values[key] : ''
    }),
  ).filter(paragraph => paragraph.trim()).join('\n\n')
}
