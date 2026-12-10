import { useState } from 'react'
import type { PromptTemplateTrial } from '../../shared/prompt-templates.ts'
import { PromptTemplateEditor, promptVersionLabel } from '../preferences/PromptTemplates.tsx'
import { request } from '../api.ts'
import { legacyIterationElements, projectFields, taskElements, taskFields } from '../../shared/context.ts'
import { canEditTask, isApiExecutor, terminalStatuses } from '../../shared/contracts.ts'
import type { Attempt, Catalog, ContextDifference, Run } from '../../shared/contracts.ts'
import type { Handoff } from '../../shared/continuations.ts'
import type { PromptOptimizerSettings } from '../../shared/prompt-optimizer.ts'
import type { AppliedExperience } from '../../shared/project-experiences.ts'
import { AgentPrompt } from './AgentPrompt.tsx'
import { RichTextContent } from '../rich-text/RichTextContent.tsx'
import { taskGoalValue } from '../tasks/task-goal.ts'
import { ContextScope } from '../tasks/ContextScope.tsx'
import { HandoffSummary } from './Transcript.tsx'
import { AppliedExperiences } from './RunExperiences.tsx'
import { PromptContext } from './PromptContext.tsx'
import { planStatusLabels } from '../../shared/plans.ts'

export function RunContext({ run, stageIndex, sentPrompt, handoff, historical, optimizer, onSaved, difference, catalog, experiences, promptAttempt, trial }: {
  run: Run; stageIndex: number; sentPrompt: string; handoff?: Handoff; historical: boolean; optimizer?: PromptOptimizerSettings; onSaved: (run: Run) => void
  difference?: ContextDifference
  catalog: Catalog
  experiences?: AppliedExperience[]
  promptAttempt?: Attempt
  trial?: (value: PromptTemplateTrial) => Promise<void>
}) {
  const [editingTemplate, setEditingTemplate] = useState('')
  const usedTemplates = [
    { id: promptAttempt?.promptTemplateId, label: '任务正文' },
    { id: promptAttempt?.promptTemplateId === 'task-test' ? 'test-analysis' : undefined, label: '测试分析说明' },
    { id: promptAttempt?.systemPrompt ? 'api-agent' : undefined, label: '厂商 API Agent 指令' },
  ].flatMap(item => {
    const version = item.id && promptAttempt?.promptTemplates?.[item.id]
    return version && item.id ? [{ ...item, id: item.id, version }] : []
  })
  const editing = usedTemplates.find(item => item.id === editingTemplate)
  const editable = !historical && canEditTask(run)
    && !catalog.iterations.some(iteration => iteration.id === run.iteration?.id && iteration.archivedAt)
    && !catalog.projects.some(project => project.id === run.project.id && project.archivedAt)
  const latestProject = editable && catalog.projects.find(project => project.id === run.project.id)
  const latestIteration = editable && catalog.iterations.find(iteration => iteration.id === run.iteration?.id && iteration.projectId === run.project.id)
  const hasLatest = latestProject && (!run.iteration || latestIteration)
  const project = hasLatest ? { ...latestProject, directory: run.workspaceDirectory ?? latestProject.directory } : run.project
  const iteration = hasLatest ? latestIteration || undefined : run.iteration
  const resources = hasLatest ? taskElements(catalog.resources, project.id, iteration?.id) : run.resources
  const projectRoute = `#/projects/${encodeURIComponent(run.project.id)}`
  const projectResources = resources.filter(resource => !resource.iterationId).map(resource => resource.name)
  const iterationResources = resources.filter(resource => !!resource.iterationId).map(resource => resource.name)
  return <section className="run-context">
    <div className="action-row">
      <a className="button compact" href={`${projectRoute}?section=elements`}>打开项目要素</a>
      {run.iteration && <a className="button compact" href={`${projectRoute}/iterations/${encodeURIComponent(run.iteration.id)}?section=elements`}>打开迭代要素</a>}
    </div>
    {editable && run.stages[stageIndex]?.engine && <AgentPrompt key={run.revision ?? 0} run={run} stageIndex={stageIndex} optimizer={optimizer} onSaved={onSaved}
      contextVersion={difference?.version} />}
    {!historical && <ContextScope project={project} iteration={iteration} resources={resources} task={run}
      stages={run.stages.filter(stage => stage.engine).map(stage => ({ ...stage, api: isApiExecutor(stage.engine!) }))} />}
    {difference?.unavailable && <p className="caption">{difference.unavailable}</p>}
    {!!difference?.changes.length && <details className="event-item" open><summary>保存后资料有变化 · {difference.changes.length} 项</summary>
      <div className="scope-body"><p className="caption">开始任务时会自动使用最新资料。</p>
        {difference.changes.map(({ kind, label, before, after }, index) => <details className="resource-detail" key={index}>
        <summary>{{ added: '新增', removed: '移除', updated: '更新' }[kind]} · {label}</summary>
        <div className="form-columns">
          {before && <div><span className="caption">保存时</span><pre>{before}</pre></div>}
          {after && <div><span className="caption">当前</span><pre>{after}</pre></div>}
        </div>
      </details>)}
        {run.stages.some(stage => stage.promptOverride) && <p className="caption">自定义提示词会保留。请先核对正文中引用的旧内容。</p>}</div>
    </details>}
    {run.savedContext && <details className="event-item"><summary>初次保存时的上下文</summary><div className="scope-body">
      <p>{run.savedContext.project.name}{run.savedContext.iteration && ` / ${run.savedContext.iteration.name}`}</p>
      <p className="mono path">{run.savedContext.project.directory}</p>
      <pre>{JSON.stringify({ 项目背景: run.savedContext.project.context, 项目说明: run.savedContext.project.description,
        项目指引: run.savedContext.project.agentGuide, 迭代说明: run.savedContext.iteration?.description,
        迭代指引: run.savedContext.iteration?.agentGuide, 要素: run.savedContext.resources.map(({ name, value, prompt }) => ({ name, value, prompt })) }, null, 2)}</pre>
    </div></details>}
    {!!experiences?.length && <AppliedExperiences runId={run.id} entries={experiences} allowFeedback={terminalStatuses.has(run.status)} />}
    {sentPrompt && usedTemplates.length > 0 && <div className="action-row">
      {usedTemplates.map(({ id, label, version }) => <button key={id} type="button" className="button compact"
        onClick={() => setEditingTemplate(id)}>改进{label} · {promptVersionLabel(version)}</button>)}
    </div>}
    {sentPrompt && editing && <PromptTemplateEditor key={editing.id + ':' + promptAttempt?.number} id={editing.id}
      projectId={catalog.projects.some(project => project.id === run.project.id && !project.archivedAt) ? run.project.id : undefined}
      projectName={run.project.name} version={editing.version} output={promptAttempt?.output} optimizer={optimizer}
      renderForAttempt={async body => (await request<{ text: string }>(`/runs/${encodeURIComponent(run.id)}/preview-template`, 'POST', {
        stage: stageIndex, attempt: promptAttempt!.number, templateId: editing.id, body,
      })).text}
      close={() => setEditingTemplate('')} trial={trial && promptAttempt ? async body => {
        await trial({ id: editing.id, body, attempt: promptAttempt.number, revision: run.revision ?? 0 })
        setEditingTemplate('')
      } : undefined} />}
    {sentPrompt && promptAttempt?.systemPrompt && <details className="event-item"><summary>本次厂商 API 系统指令</summary>
      <pre>{promptAttempt.systemPrompt}</pre></details>}
    {promptAttempt?.promptContext && <PromptContext runId={run.id} stage={stageIndex}
      preview={promptAttempt.promptContext.preview} submitted={promptAttempt.promptContext.submitted} />}
    {sentPrompt && <details className="event-item" open={historical || undefined}><summary>本次发送给 Agent 的提示词</summary><pre>{sentPrompt}</pre></details>}
    {handoff && <HandoffSummary handoff={handoff} />}
    {!sentPrompt && (run.stages[stageIndex]?.engine
      ? !editable && <p className="caption">暂无发送给 Agent 的提示词记录。</p>
      : <p className="caption">此阶段仅执行测试命令。可选择 Agent 阶段查看提示词。</p>)}
    {!historical && <dl className="project-facts">
      <div><dt>任务目标</dt><dd><RichTextContent value={run.goal || run.goalImages?.length ? taskGoalValue(run) : { text: run.title, images: [] }} /></dd></div>
      {!run.iteration && run.dueDate && <div><dt>交付日期</dt><dd>{run.dueDate}</dd></div>}
      {run.taskPlan?.startDate && run.taskPlan.startDate !== run.dueDate && <div><dt>计划开始日期</dt><dd>{run.taskPlan.startDate}</dd></div>}
      {run.taskPlan?.status && <div><dt>计划状态</dt><dd>{planStatusLabels[run.taskPlan.status]}</dd></div>}
      {run.taskPlan?.notes && <div><dt>计划备注</dt><dd>{run.taskPlan.notes}</dd></div>}
      {run.taskPlan?.postponementNote && <div><dt>延期说明</dt><dd>{run.taskPlan.postponementNote}</dd></div>}
      <div><dt>工作目录</dt><dd className="mono path">{project.directory}</dd></div>
      {project.description && <div><dt>项目说明</dt><dd>{project.description}</dd></div>}
      {projectFields.map(({ key, label }) => project.context?.[key]?.trim() && <div key={key}><dt>{label}</dt><dd>{project.context[key]}</dd></div>)}
      {projectResources.length > 0 && <div><dt>项目要素</dt><dd>{projectResources.join('、')}</dd></div>}
      {iteration?.description && <div><dt>迭代说明</dt><dd>{iteration.description}</dd></div>}
      {legacyIterationElements(iteration).map(({ name, value }) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
      {iterationResources.length > 0 && <div><dt>迭代要素</dt><dd>{iterationResources.join('、')}</dd></div>}
      {taskFields.map(({ key, label }) => run.details?.[key]?.trim() && <div key={`task-${key}`}><dt>{label}</dt><dd>{run.details[key]}</dd></div>)}
      {run.brief.trim() && <div><dt>其他补充</dt><dd>{run.brief}</dd></div>}
    </dl>}
  </section>
}
