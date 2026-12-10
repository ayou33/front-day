import { promptBody, promptInstructions } from '../prompts/templates.ts'
import type { PromptTemplateSnapshot } from '../../shared/prompt-templates.ts'
import { explicitTaskTitle, taskFields, taskTypeDefinition, taskTypeLabel } from '../../shared/context.ts'
import { agentGuideModeLabels, agentGuides, resourceUse, stageResourceIds } from '../../shared/agent-guides.ts'
import type { GuideScope } from '../../shared/agent-guides.ts'
import { isApiExecutor } from '../../shared/contracts.ts'
import { goalImageUrl, inlineParts } from '../../shared/goal-images.ts'
import type { Attempt, Run, StageSnapshot } from '../../shared/contracts.ts'
import type { ContextStamp } from '../../shared/continuations.ts'
import { contextChanges, excerpt, handoffText, projectEntries, resumeDeltaLimit, stamp } from './continuation-context.ts'
import type { ContextEntry } from './continuation-context.ts'

export type ContextSource = {
  id: string; level: '项目要素' | '迭代要素'; reference: boolean
  name: string; category: string; source: string; content: string; prompt: string; accountUsage?: string
  document?: { pageCount: number; sections: { title: string; page: number }[] }
  readError?: string
}

export function agentGuideEntries(scope: GuideScope, fileVersions?: Map<string, string>): ContextEntry[] {
  return agentGuides(scope).map(({ id, label, mode, text, path }) => ({
    id, label, value: path ?? text ?? '', version: [mode, fileVersions?.get(id)].filter(Boolean).join(':'),
  }))
}

export function originalContext(run: Run, stage: StageSnapshot) {
  const ids = new Set(stageResourceIds(stage, run))
  return [...agentGuideEntries(run), ...projectEntries(run), ...run.resources.filter(resource => ids.has(resource.id)).map(resource => ({
    id: `resource:${resource.id}`, label: resource.name,
    value: resource.kind === 'text' && resourceUse(resource, run, stage, run) === 'included' ? JSON.stringify({ level: resource.iterationId ? '迭代要素' : '项目要素',
      name: resource.name, category: resource.category, source: '文本', content: resource.value, prompt: resource.prompt }) : '',
  }))].map(stamp)
}

/** Builds the fresh prompt plus the optional resume/continuation prompt for one agent turn. */
export function buildPrompts({ run, stage, parent, source, previous, sources, entries, missing, outputs, testLogs, origin, compareContext, original, preview, desktop, templates }: {
  run: Run; stage: StageSnapshot; parent?: Run; source?: { stage: StageSnapshot; attempt: Attempt }
  previous?: Attempt; sources: ContextSource[]; entries: ContextEntry[]; missing: string[]; testLogs?: string
  outputs?: ContextEntry[]
  origin: string; compareContext: boolean | undefined; original: ContextStamp[]; preview?: boolean; desktop?: boolean; templates?: PromptTemplateSnapshot
}) {
  const prompt = (id: string, values?: Record<string, string>) => promptBody(id, templates?.[id], values)
  const images = run.goalImages ?? []
  const goal = images.length ? inlineParts(run.goal ?? '', images).map(part => {
    if (typeof part === 'string') return part
    const label = `[图片 ${images.indexOf(part) + 1}]`
    return desktop ? `${label}(${origin}${goalImageUrl(run.id, part.id)})` : label
  }).join('') : (run.goal ?? run.title).trim()
  const taskField = (key: (typeof taskFields)[number]['key']) => {
    const value = run.details?.[key]?.trim()
    return value && `### ${taskFields.find(field => field.key === key)!.label}\n${value}`
  }
  const type = taskTypeDefinition(run.taskType)
  const taskGuidance = prompt(type ? 'type-' + run.taskType : run.taskType ? 'type-custom' : 'type-auto')
  const evidence = [taskField('scope'), taskField('references'), run.brief?.trim() && `### 任务补充说明\n${run.brief}`].filter(Boolean)
  const taskEvidence = evidence.length && ['## 本次任务资料', ...evidence].join('\n\n')
  const apiExecutor = !desktop && !!stage.engine && isApiExecutor(stage.engine)
  const delegation = stage.kind === 'agent' && stage.delegate && (desktop || (stage.engine && !apiExecutor)) &&
    prompt('task-delegation')
  const taskExecution = [
    '## 本次执行与验收',
    run.goal && `### 任务类型 · ${taskTypeLabel(run.taskType)}\n${taskGuidance}`,
    run.templateName && `### 阶段 · ${stage.name}\n${prompt('stage-guidance')}`,
    stage.prompt?.trim() && `### 阶段要求\n${stage.prompt}`,
    taskField('requirements'), taskField('constraints'), taskField('output'),
    delegation && `### 子 Agent 协作\n${delegation}`,
    stage.kind === 'agent' && `### 交接记录\n${promptInstructions('handoff-guidance', templates?.['handoff-guidance'])}`,
  ].filter(Boolean).join('\n\n')
  const contextUrl = `${origin}/api/runs/${encodeURIComponent(run.id)}/context`
  const contextIndex = `${contextUrl}?stage=${run.stageIndex}`
  const entryLink = (id: string) => apiExecutor ? `使用 read_context 读取 ${id}` : `${contextUrl}/${encodeURIComponent(id)}?stage=${run.stageIndex}`
  const sourceById = new Map(sources.map(source => [source.id, source]))
  const guides = new Map(agentGuides(run).map(guide => [guide.id, guide]))
  const renderGuide = ({ id, label, mode, text, path }: ReturnType<typeof agentGuides>[number]) => {
    const instruction = path && prompt(apiExecutor ? 'api-guide-file' : 'local-guide-file', { path: JSON.stringify(path), id })
    return `### ${label}\n同级资料使用方式 · ${agentGuideModeLabels[mode]}\n\n${instruction || text}`
  }
  const entryLine = (entry: ContextEntry) => {
    const guide = guides.get(entry.id)
    if (guide) return renderGuide(guide)
    const source = sourceById.get(entry.id)
    const label = source ? `${source.level} / ${source.category} · ${entry.label}`
      : `${entry.id.startsWith('iteration:') ? '迭代背景' : '项目背景'} · ${entry.label}`
    return [
      label, excerpt(source?.content ?? entry.value, source ? 240 : 700),
      source?.prompt?.trim() && `解析要求 · ${excerpt(source.prompt, 240)}`,
      source?.accountUsage?.trim() && `账户说明 · ${excerpt(source.accountUsage, 240)}`, entryLink(entry.id),
    ].filter(Boolean).join('\n')
  }
  const backgroundTextLimit = 1500
  const sourceTextLimit = Math.min(1800, Math.floor(8000 / Math.max(1, sources.filter(source => !source.reference).length)))
  const renderScope = (scope: 'project' | 'iteration', compact: boolean) => {
    const isProject = scope === 'project'
    const item = run[scope]
    if (!item) return ''
    const level = isProject ? '项目要素' : '迭代要素'
    const notes = entries.filter(({ id }) => id.startsWith(`${scope}:`) && id !== `${scope}:name` && !guides.has(id))
    const scopedSources = sources.filter(source => source.level === level)
    const renderedNotes = compact
      ? excerpt(notes.map(entryLine).join('\n\n'), run.iteration ? 1800 : 3600)
      : notes.map(({ id, label, value }) => {
        const fullTextLink = value.trim().length > backgroundTextLimit ? `\n全文 ${entryLink(id)}` : ''
        return `### ${label}\n${excerpt(value, backgroundTextLimit)}${fullTextLink}`
      }).join('\n\n')
    const renderedSources = compact
      ? excerpt(scopedSources.map(source => entryLine({ id: source.id, label: source.name, value: '' })).join('\n\n'), run.iteration ? 1050 : 2100)
      : JSON.stringify(scopedSources.map(({ id, reference, ...source }) => {
        if (reference || source.content.length <= sourceTextLimit) return apiExecutor ? { ...source, contextId: id } : source
        return { ...source, content: excerpt(source.content, sourceTextLimit), contentStatus: '节选',
          ...(apiExecutor ? { contextId: id } : { detailUrl: entryLink(id) }) }
      }), null, 2)
    return [
      `## ${isProject ? '项目背景' : '迭代背景'} · ${item.name}`,
      isProject && !apiExecutor && `工作目录 · ${run.project.directory}`, renderedNotes,
      scopedSources.length && `### ${level}\n${renderedSources}`,
    ].filter(Boolean).join('\n\n')
  }
  const title = explicitTaskTitle(run)
  const titleSection = title && `## 任务名称\n${title}`
  const reviewSection = run.reviewItems?.length
    ? `## 验收清单\n${run.reviewItems.map((item, index) => `${index + 1}. ${item.text}`).join('\n')}` : ''
  const goalSection = [`## 任务目标\n${goal}`, reviewSection].filter(Boolean).join('\n\n')
  const guideSection = guides.size && [
    '## Agent 指引',
    prompt('guide-precedence'),
    ...[...guides.values()].map(renderGuide),
  ].join('\n\n')
  const experiences = entries.filter(entry => entry.id.startsWith('experience:'))
  const experienceSection = experiences.length && ['## 已确认的项目经验',
    prompt('experience-use'),
    ...experiences.map(entry => entry.value),
  ].join('\n\n')
  const resourceGuide = sources.length && prompt('resource-guidance')
  const indexGuide = prompt(apiExecutor ? 'api-context-index' : 'local-context-index', { index: contextIndex, stage: String(run.stageIndex) })
  const contextGuide = (run.goal || run.iteration) && prompt('task-guidance')
  let remainingOutputChars = 12_000
  const outputSections = outputs?.slice().reverse().map(({ id, label, value }) => {
    const preview = remainingOutputChars ? excerpt(value, remainingOutputChars) : ''
    const availability = !preview ? '全文入口（按需读取）' : value.trim().length > remainingOutputChars ? '全文入口（下方为节选）' : '全文入口'
    remainingOutputChars = Math.max(0, remainingOutputChars - preview.length)
    return [`### ${label}`, `${availability} · ${entryLink(id)}`, preview].filter(Boolean).join('\n')
  }).reverse()
  const savedOutputs = outputSections?.length && [
    '## 原任务只读产出',
    prompt('saved-output'),
    ...outputSections,
  ].join('\n\n')
  const freshPrompt = (from?: Run, shareHandoff = true) => {
    const compact = Boolean(from) && !desktop
    const hasLongBackground = entries.some(entry => !sourceById.has(entry.id) && entry.value.trim().length > backgroundTextLimit)
    const previousResult = compact ? excerpt(previous?.output, 900)
      : previous && JSON.stringify({ output: previous.output, test: previous.test })
    const priorStage = previousResult && `### 上一阶段结果（供参考）\n${previousResult}`
    const results = testLogs !== undefined && `### 真实测试结果与日志片段\n${testLogs}`
    const handoff = from && shareHandoff && `## 原任务交接摘要（供参考，以当前要求为准）\n${handoffText(from)}`
    const artifacts = from && shareHandoff && savedOutputs
    if (stage.promptOverride && !desktop) {
      return [stage.promptOverride, reviewSection, run.continuation?.mode === 'handoff' && handoff, artifacts, priorStage, results].filter(Boolean).join('\n\n')
    }
    return prompt(testLogs !== undefined ? 'task-test' : 'task-fresh', {
      title: titleSection || '', guides: guideSection || '', experiences: experienceSection || '',
      resourceGuide: resourceGuide || '', project: renderScope('project', compact), iteration: renderScope('iteration', compact),
      index: compact || sources.length || hasLongBackground ? indexGuide : '', evidence: taskEvidence || '',
      handoff: handoff || '', artifacts: artifacts || '',
      custom: desktop && stage.promptOverride ? `## 自定义 Agent 提示词\n${stage.promptOverride}` : '',
      previous: priorStage || '',
      missing: missing.length ? `### 暂不可用的资料\n${compact ? excerpt(missing.join('\n'), 700) : missing.join('\n')}` : '',
      tests: results || '', guidance: contextGuide || '', execution: taskExecution, goal: goalSection,
      analysis: testLogs !== undefined ? promptInstructions('test-analysis', templates?.['test-analysis']) : '',
    })
  }
  const { changed, removed } = compareContext ? contextChanges(entries, original) : { changed: [], removed: [] }
  const changedContext = changed.filter(entry => !entry.id.startsWith('experience:'))
  const delta = [
    changedContext.length && `新增或更新的上下文（按条目来源替换旧信息）\n${changedContext.map(entryLine).join('\n\n')}`,
    removed.length && `已移除或当前不可用的旧上下文\n${removed.map(entry => entry.label).join('、')}`,
  ].filter(Boolean).join('\n\n')
  const useResume = compareContext && (run.continuation?.mode === 'resume' || run.continuation?.mode === 'fork' || delta.length <= resumeDeltaLimit)
  if (!preview && run.continuation?.mode === 'fork' && run.stageIndex === 0 && !useResume) {
    throw new Error('无法从所选轮次创建分支，请核对项目目录和 Codex 引擎配置。')
  }
  if (!preview && run.continuation?.mode === 'resume' && run.stageIndex === 0 && !useResume) {
    throw new Error('原会话已有后续任务或无法恢复。请用交接摘要开启新会话。')
  }
  const resumePrompt = source && prompt('task-resume', {
    title: titleSection || '', resume: prompt('resume-guidance'), experiences: experienceSection || '',
    delta, index: delta ? indexGuide : '', evidence: taskEvidence || '', execution: taskExecution, goal: goalSection,
  })
  return { freshPrompt, resumePrompt, useResume }
}
