import { useEffect, useId, useRef, useState } from 'react'
import { Archive, ArchiveRestore, ArrowLeft, ArrowRight, BookOpen, CheckCircle2, ChevronDown, ChevronUp, Folder, FolderOpen, Inbox, KeyRound, Link2, Milestone, Pencil, Plus, Terminal, Trash2 } from 'lucide-react'
import { elementTypeGroups, elementTypeHints, projectFields, taskElements, taskTypeLabel } from '../../shared/context.ts'
import type { Account, Iteration, IterationAction, Project, ProjectAction, RecentProjectTasks, Resource, RunGroup } from '../../shared/contracts.ts'
import { localPlanDate, planPostponementNoteMax, planStatuses, planStatusLabels } from '../../shared/plans.ts'
import type { PlanSchedule, PlanStatus, ScheduledTaskBrief } from '../../shared/plans.ts'
import type { TaskAttention } from '../../shared/task-review.ts'
import { request } from '../api.ts'
import { attentionHash, pageHash, taskHistoryHash } from '../routes.ts'
import { DeliveryShortcuts } from '../plans/DeliveryShortcuts.tsx'
import { DirectoryPicker } from '../components/DirectoryPicker.tsx'
import { ScheduleDates } from '../components/ScheduleDates.tsx'
import { ContextScope } from '../tasks/ContextScope.tsx'
import { blankAccount, httpOrigin, ResourceAccountEditor } from './ResourceAccountEditor.tsx'
import { Check, CommandFields, Dialog, DisclosureSummary, Empty, ErrorLine, ExternalLink, Field, SectionHeading, dateTime, message } from '../components/ui.tsx'
import { LatestExecutionStatus, TaskScheduleStatus } from '../tasks/TaskListStatus.tsx'
import { Editor, ItemActions, blankProject, commandOrNull, filePickerStart, projectNameFromDirectory, remove } from './common.tsx'
import type { Props } from './common.tsx'
import { WorkspaceSharingButton } from './WorkspaceSharing.tsx'
import { AgentGuidePanel } from './AgentGuidePanel.tsx'
import { projectDeadlineLabel, projectOverview } from './project-overview.ts'

const resourceKinds = { url: 'URL', file: '本地路径', text: '文本' }
const builtInCategories = new Set(elementTypeGroups.flatMap(group => group.types))
const combinedCategories = new Set(['模板（参考）', '模板(参考)'])
type ArchivedProject = Pick<Project, 'id' | 'name'> & { archivedAt: string }

function ScheduleDeadline({ schedule, today }: { schedule: Pick<PlanSchedule, 'endDate' | 'status'>; today: string }) {
  const { label, priority } = projectDeadlineLabel(schedule, today)
  return <time className="project-deadline" data-priority={priority} dateTime={schedule.endDate}
    title={`${priority === 'done' ? '迭代原截止' : '最近截止'} ${schedule.endDate}`}>{label}</time>
}

function NewTaskActions({ create, readOnly, primary = false }: { create: () => void; readOnly: () => void; primary?: boolean }) {
  return <div className="new-task-actions">
    <button type="button" className={`button compact${primary ? ' primary' : ''}`} onClick={create}>
      <Plus size={15} aria-hidden="true" />新建任务
    </button>
    <details className="new-task-options" onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false
    }} onKeyDown={event => {
      if (event.key !== 'Escape' || !event.currentTarget.open) return
      event.currentTarget.open = false
      event.currentTarget.querySelector('summary')?.focus()
    }}>
      <summary className="button compact disclosure-summary" aria-label="新建任务快捷选项" title="新建任务快捷选项">
        <ChevronDown size={15} aria-hidden="true" />
      </summary>
      <div className="new-task-options-panel">
        <button type="button" className="button compact" onClick={event => {
          const options = event.currentTarget.closest('details')!
          options.open = false
          options.querySelector('summary')?.focus()
          readOnly()
        }}>运行只读任务</button>
      </div>
    </details>
  </div>
}

function DeleteProjectDialog({ project, close, deleted }: {
  project: ArchivedProject; close: () => void; deleted: () => Promise<void>
}) {
  const [confirming, setConfirming] = useState(false)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  function cancel() { if (!busy) close() }
  async function permanentlyDelete() {
    if (busy || name !== project.name) return
    setBusy(true)
    setError('')
    try {
      await request(`/config/projects/${encodeURIComponent(project.id)}`, 'DELETE', { name, archivedAt: project.archivedAt })
      await deleted()
    } catch (error) { setError(message(error)); setBusy(false) }
  }
  return <Dialog title={confirming ? '再次确认删除' : '删除项目'} note={project.name} onClose={cancel}>
    {confirming ? <form className="edit-form" onSubmit={event => { event.preventDefault(); void permanentlyDelete() }}>
      <div className="dialog-body">
        <Field label="输入项目名称" detail={`请输入「${project.name}」确认永久删除。`}>
          <input autoFocus value={name} disabled={busy} onChange={event => setName(event.target.value)} />
        </Field>
        <ErrorLine text={error} />
      </div>
      <div className="dialog-footer">
        <button type="button" className="button" disabled={busy} onClick={cancel}>取消</button>
        <button type="submit" className="button danger" disabled={busy || name !== project.name}>{busy ? '正在删除…' : '永久删除项目'}</button>
      </div>
    </form> : <>
      <div className="dialog-body">
        <p>此操作会永久删除该项目的迭代、要素、任务及其日志和附件，以及相关排期、经验和共享配置。</p>
        <p>项目目录和本地文件会保留。</p>
      </div>
      <div className="dialog-footer">
        <button type="button" className="button" onClick={close}>取消</button>
        <button type="button" className="button danger" onClick={() => setConfirming(true)}>继续删除</button>
      </div>
    </>}
  </Dialog>
}

export function ProjectsView({ catalog, refresh, projectId, projectLanding, iterationId, taskPlanBrief, overviewTasks, attention, focusElements, select, startTask, runs, openRun }: Props & {
  projectId: string; projectLanding: boolean; iterationId: string; taskPlanBrief: ScheduledTaskBrief[]; overviewTasks: RecentProjectTasks; attention?: TaskAttention[]
  focusElements: boolean; select: (id: string, iterationId?: string) => void
  startTask: (project: Project, iteration?: Iteration, firstReadOnly?: boolean) => void; runs: RunGroup[]; openRun: (id: string) => void
}) {
  const [projectEdit, setProjectEdit] = useState<Project | null>(null)
  const [newProjectAutoMcp, setNewProjectAutoMcp] = useState(false)
  const [pickingDirectory, setPickingDirectory] = useState(false)
  const [contextEdit, setContextEdit] = useState<Project | null>(null)
  const [iterationEdit, setIterationEdit] = useState<Iteration | null>(null)
  const schedule = iterationEdit?.schedule
  const [iterationBusy, setIterationBusy] = useState(false)
  const [iterationError, setIterationError] = useState<{ id: string; text: string }>()
  const [projectBusy, setProjectBusy] = useState(false)
  const [projectError, setProjectError] = useState('')
  const [projectToDelete, setProjectToDelete] = useState<ArchivedProject>()
  const [resourceEdit, setResourceEdit] = useState<Resource | null>(null)
  const [pickingPath, setPickingPath] = useState(false)
  const [customCategory, setCustomCategory] = useState(false)
  const [resourceAccount, setResourceAccount] = useState<Account | null>(null)
  const [expandedElements, setExpandedElements] = useState<Record<string, boolean>>({})
  const [navigationOpen, setNavigationOpen] = useState(false)
  const elementsContentId = useId()
  const navigationId = useId()
  const project = catalog.projects.find(project => project.id === projectId)
  const openProjects = catalog.projects.filter(item => !item.archivedAt)
  const archivedProjects = catalog.projects.filter(item => !!item.archivedAt)
  const iterations = catalog.iterations.filter(item => item.projectId === project?.id)
  const iteration = iterations.find(item => item.id === iterationId)
  const projectArchivedAt = project?.archivedAt
  const projectArchived = !!projectArchivedAt
  const openIterations = iterations.filter(item => !item.archivedAt).sort((a, b) => Number(!!b.active) - Number(!!a.active))
  const activeIteration = openIterations.find(item => item.active)
  const archivedIterations = iterations.filter(item => item.archivedAt || projectArchived)
  const iterationGroups = openProjects.flatMap(owner => {
    const entries = catalog.iterations.filter(item => item.projectId === owner.id && !item.archivedAt)
      .sort((a, b) => Number(!!b.active) - Number(!!a.active))
    return entries.length ? [{ owner, entries }] : []
  })
  const archived = !!iteration?.archivedAt
  const frozen = archived || projectArchived
  const pending = attention?.filter(item => item.projectId === project?.id && (!iteration || item.iterationId === iteration.id)).length ?? 0
  const elementsPanel = useRef<HTMLElement>(null)
  const elementsScope = iteration ? `iteration:${iteration.id}` : project ? `project:${project.id}` : ''
  const elementsTitle = iteration ? '迭代要素' : '项目要素'
  const elementsExpanded = !!expandedElements[elementsScope]
  useEffect(() => {
    if (!focusElements || !elementsScope) return
    setExpandedElements(current => current[elementsScope] ? current : { ...current, [elementsScope]: true })
    elementsPanel.current?.scrollIntoView({ block: 'start' })
  }, [focusElements, elementsScope])
  const resources = catalog.resources.filter(resource => resource.projectId === project?.id && resource.iterationId === iteration?.id)
  const customCategories = [...new Set(catalog.resources.map(resource => resource.category))]
    .filter(category => !builtInCategories.has(category) && !combinedCategories.has(category))
  const recent = runs.flatMap(({ source, runs: [latest], forkCount, planStatus }) => {
    if (frozen || !latest || latest.archivedAt || latest.projectId !== project?.id || (iteration && latest.iterationId !== iteration.id)) return []
    return [{ source, latest, forkCount, planStatus }]
  })
  const fields = projectFields.filter(({ key }) => project?.context?.[key]?.trim())
  function openElement(element: Resource) {
    setCustomCategory(false)
    setPickingPath(false)
    setResourceEdit(element)
  }

  async function changeIteration(item: Iteration, action: IterationAction) {
    setIterationBusy(true)
    setIterationError(undefined)
    try {
      await request(`/config/iterations/${encodeURIComponent(item.id)}`, 'PATCH', { action })
      await refresh()
    } catch (error) { setIterationError({ id: item.id, text: message(error) }) }
    finally { setIterationBusy(false) }
  }

  async function changeProject(item: Project, action: ProjectAction) {
    setProjectBusy(true)
    setProjectError('')
    try {
      await request(`/config/projects/${encodeURIComponent(item.id)}`, 'PATCH', { action })
      await refresh()
    } catch (error) { setProjectError(message(error)) }
    finally { setProjectBusy(false) }
  }

  function iterationRow(item: Iteration) {
    const status = item.archivedAt ? '单独归档' : projectArchived ? '随项目归档' : item.active ? '已激活' : ''
    return <button type="button" className="list-row iteration-row" key={item.id} aria-label={item.name}
      aria-description={status || undefined} onClick={() => select(item.projectId, item.id)}>
      <div className="list-icon">{item.archivedAt || projectArchived ? <Archive size={17} /> : <Milestone size={17} />}</div>
      <div className="list-description"><strong>{item.name}{status && <span className="chip">{status}</span>}</strong>
        {item.description.trim() && <div className="ellipsis muted">{item.description}</div>}</div><ArrowRight size={16} />
    </button>
  }
  function projectRow(item: Project) {
    return <button key={item.id} aria-current={item.id === project?.id && !iteration ? 'page' : undefined} onClick={() => navigate(item.id)} className={item.id === project?.id ? 'project-choice active' : 'project-choice'}>{item.archivedAt ? <Archive size={17} /> : <Folder size={17} />}{item.name}<ArrowRight size={15} /></button>
  }
  function navigate(projectId: string, iterationId?: string) {
    setNavigationOpen(false)
    select(projectId, iterationId)
  }
  function registerProject() {
    setNewProjectAutoMcp(false)
    setProjectEdit(blankProject)
  }
  function createIteration(projectId: string) {
    setIterationEdit({ id: '', projectId, name: '', description: '' })
  }
  const today = localPlanDate()
  const taskActions = project && !frozen && <NewTaskActions key={iteration?.id ?? project.id} primary
    create={() => startTask(project, iteration)} readOnly={() => startTask(project, iteration, true)} />
  return <>
    <SectionHeading title={iteration ? '迭代' : project && !projectLanding ? '项目' : '项目与迭代'} description={iteration ? '维护一次迭代内的要素' : '集中维护项目背景、要素和迭代。'}>
      <button type="button" className={`button${!openProjects.length ? ' primary' : ''}`} onClick={registerProject}><Plus size={17} />登记项目</button>
    </SectionHeading>
    <ErrorLine text={projectError} />
    {!catalog.projects.length ? <section className="panel project-welcome"><Empty icon={Folder} title="从一个本地项目开始" action={<button className="button" onClick={registerProject}><Plus size={16} />登记第一个项目</button>}>登记目录后，可以先用 Codex 运行一个只读任务。项目背景、迭代和要素都可以稍后补充。</Empty></section> :
      <div className="projects-layout">
        <button type="button" className="button project-navigation-toggle" aria-expanded={navigationOpen} aria-controls={navigationId}
          onClick={() => setNavigationOpen(open => !open)}><Folder size={16} aria-hidden="true" />切换项目或迭代<ChevronDown size={14} aria-hidden="true" /></button>
        <div id={navigationId} className={`stack project-navigation${navigationOpen ? ' is-open' : ''}`}>
          <section className="panel projects-menu" aria-labelledby="projects-menu-title">
            <div className="small-panel-header"><h2 id="projects-menu-title">本地项目</h2><span>{catalog.projects.length}</span></div>
            {openProjects.map(projectRow)}
            {!!archivedProjects.length && <details className="resource-detail archived-projects">
              <DisclosureSummary>已归档项目 · {archivedProjects.length}</DisclosureSummary>
              {archivedProjects.map(projectRow)}
            </details>}
          </section>
          <section className="panel projects-menu" aria-labelledby="iterations-menu-title">
            <div className="small-panel-header"><h2 id="iterations-menu-title">迭代</h2></div>
            {iterationGroups.length ? iterationGroups.map(({ owner, entries }) => <div key={owner.id} className="iteration-menu-group">
              <h3>{owner.name}</h3>
              {entries.map(item => <button type="button" key={item.id}
                className={`project-choice${item.id === iteration?.id ? ' active' : ''}`}
                aria-label={`打开迭代 ${owner.name} / ${item.name}${item.active ? '，已激活' : ''}`}
                aria-current={item.id === iteration?.id ? 'page' : undefined} onClick={() => navigate(owner.id, item.id)}>
                <Milestone size={17} aria-hidden="true" /><span>{item.name}</span>
                {item.active && <span className="chip">已激活</span>}
              </button>)}
            </div>) : <p className="iteration-menu-empty caption">暂无开放的迭代</p>}
          </section>
        </div>
        {!project ? projectLanding && openProjects.length ? <section className="panel project-overview" aria-label="项目总览">
          <ul className="project-overview-list">{projectOverview(openProjects, catalog.iterations, taskPlanBrief, attention).map(({ project, iteration, deadline, pending }) => {
            const schedule = deadline ?? (iteration?.schedule?.status === 'done' ? iteration.schedule : undefined)
            const tasks = overviewTasks[project.id]
            return <li key={project.id} className="project-overview-row">
              <div className="project-overview-header">
                <div className="project-overview-name">
                  <Folder size={18} aria-hidden="true" />
                  <div>
                    <a className="project-overview-project" href={pageHash('projects', project.id)}>{project.name}</a>
                    {iteration && <> <span aria-hidden="true">/</span> <a href={pageHash('projects', project.id, iteration.id)}>{iteration.name}</a></>}
                  </div>
                </div>
                {schedule ? <ScheduleDeadline schedule={schedule} today={today} /> : <span className="caption">暂无排期</span>}
                <div className="project-overview-actions">
                  <a className="button compact" href={attentionHash({ projectId: project.id })}
                    aria-label={`${project.name}待我处理${pending ? `，${pending} 项` : ''}`}>
                    <Inbox size={15} aria-hidden="true" />待我处理{pending > 0 && <span className="chip">{pending}</span>}
                  </a>
                  <NewTaskActions create={() => startTask(project)} readOnly={() => startTask(project, undefined, true)} />
                </div>
              </div>
              {!!tasks?.length && <ul className="project-overview-activity" aria-label={`${project.name}的最近任务`}>{tasks.map(task =>
                <li key={task.runId}>
                  <a className="button compact" href={pageHash('runs', task.runId)} title={task.title}><span className="ellipsis">{task.title}</span></a>
                </li>)}</ul>}
            </li>
          })}</ul>
        </section> : <section className="panel project-welcome"><Empty icon={Folder} title={projectLanding ? '暂无未归档项目' : '找不到此项目'}
          action={projectLanding ? <button type="button" className="button primary" onClick={registerProject}><Plus size={16} />登记项目</button>
            : <a className="button" href={pageHash('projects')}>返回项目与迭代</a>}>
          {projectLanding ? '登记新的工作目录，或从左侧打开已归档的项目。' : '可以从左侧打开现有项目。'}
        </Empty></section>
          : iterationId && !iteration ? <section className="panel"><Empty icon={Milestone} title="找不到此迭代"
            action={<button type="button" className="button" onClick={() => select(project.id)}>返回项目</button>} /></section>
          : <div className="stack">
          {iteration ? <section className="panel project-summary iteration-summary"><div className="section-icon"><Milestone size={21} /></div><div className="project-info">
            <div className="action-row">
              <h2>{iteration.name}</h2><span className="chip">{archived ? '单独归档' : projectArchived ? '随项目归档' : iteration.active ? '已激活' : '未激活'}</span>
              {iteration.schedule && <ScheduleDeadline schedule={iteration.schedule} today={today} />}
            </div><p>{project.name}</p>
            {iteration.schedule && <ScheduleDates {...iteration.schedule} />}
            {iteration.description.trim() && <p className="iteration-description">{iteration.description}</p>}
          </div>
            <div className="project-summary-actions">
              <div className="action-row">
                <button type="button" className="button compact" onClick={() => select(iteration.projectId)}><ArrowLeft size={15} />返回项目</button>
                {archived && !projectArchived && <button className="button compact" type="button" disabled={iterationBusy}
                  onClick={() => void changeIteration(iteration, 'restore')}><ArchiveRestore size={15} />恢复迭代</button>}
                {!frozen && !iteration.active && <button className="button compact" type="button" disabled={iterationBusy}
                  onClick={() => void changeIteration(iteration, 'activate')}><CheckCircle2 size={15} />激活迭代</button>}
                {taskActions}
              </div>
              {!frozen && <ItemActions name={iteration.name} onEdit={() => setIterationEdit(iteration)} deletePrompt={`删除迭代「${iteration.name}」及其要素？`}
                onDelete={async () => { await remove('iterations', iteration.id, refresh); select(project.id) }}>
                <button className="icon-button" type="button" aria-label="归档迭代" title="归档迭代" disabled={iterationBusy}
                  onClick={() => void changeIteration(iteration, 'archive')}><Archive size={15} aria-hidden="true" /></button>
              </ItemActions>}
            </div></section> :
          <section className="panel project-summary"><div className="section-icon"><Folder size={21} /></div><div className="project-info">
            <div className="action-row"><h2>{project.name}</h2>{projectArchived && <span className="chip">已归档</span>}</div><p className="mono path">{project.directory}</p>
            {!projectArchived && <div className="project-current-iteration">
              <span className="caption">当前迭代</span>
              {activeIteration ? <><a href={pageHash('projects', project.id, activeIteration.id)}>{activeIteration.name}</a>
                {activeIteration.schedule && <ScheduleDeadline schedule={activeIteration.schedule} today={today} />}</> : <span className="muted">暂无激活迭代</span>}
            </div>}
            {project.testCommand && <div className="command-chip mono"><Terminal size={14} />{[project.testCommand.program, ...project.testCommand.args].join(' ')}</div>}
          </div>
            <div className="project-summary-actions">
              <div className="action-row">
                {taskActions}
                {projectArchivedAt && <>
                  <button className="button compact" type="button" disabled={projectBusy}
                    onClick={() => void changeProject(project, 'restore')}><ArchiveRestore size={15} aria-hidden="true" />恢复项目</button>
                  <button className="button compact danger" type="button" disabled={projectBusy}
                    onClick={() => setProjectToDelete({ id: project.id, name: project.name, archivedAt: projectArchivedAt })}>
                    <Trash2 size={15} aria-hidden="true" />删除项目
                  </button>
                </>}
              </div>
              {!projectArchived && <ItemActions name={project.name} onEdit={() => setProjectEdit(project)}>
                <button className="icon-button" type="button" aria-label="归档项目" title="归档项目" disabled={projectBusy}
                  onClick={() => void changeProject(project, 'archive')}><Archive size={15} aria-hidden="true" /></button>
              </ItemActions>}
            </div>
          </section>}
          {iterationError && iterationError.id === iteration?.id && <ErrorLine text={iterationError.text} />}
          <section className="panel"><div className="panel-header"><h2>{frozen ? '历史任务' : '最近任务'}</h2>
            <div className="action-row">
              {!frozen && <a className="button compact" href={attentionHash({ projectId: project.id, iterationId: iteration?.id,
                returnScope: { projectId: project.id, iterationId: iteration?.id } })}>
                <Inbox size={15} aria-hidden="true" />待我处理{pending > 0 && <span className="chip">{pending}</span>}
              </a>}
              <a className="button compact" href={taskHistoryHash({ projectId: project.id, iterationId: iteration?.id, ...(frozen && { archived: true }) })}>
                {frozen ? '查看归档任务' : '更多'}<ArrowRight size={15} aria-hidden="true" /></a>
            </div>
          </div>
            {!frozen && (recent.length ? recent.map(({ source, latest, forkCount, planStatus }) => <button type="button" className="list-row recent-task-row" key={source.id}
              aria-label={source.title} onClick={() => openRun(latest.id)}>
              <span className="list-description"><strong>{source.title}</strong>
                <span className="muted">{[!iteration && latest.iterationName, taskTypeLabel(source.taskType), dateTime(latest.updatedAt)].filter(Boolean).join(' · ')}</span>
                {(latest.id !== source.id || !!forkCount) && <span className="muted">
                  {[latest.id !== source.id && `最近活动 · ${latest.title}`, forkCount && `${forkCount} 个分支`].filter(Boolean).join(' · ')}
                </span>}
              </span><span className="recent-task-states">
                <span className="caption task-schedule-status">任务状态 · <TaskScheduleStatus status={planStatus} /></span>
                <LatestExecutionStatus status={latest.status} showLabel />
              </span>
            </button>) :
              <div className="panel-note">新建任务后，可从这里回看目标、使用的上下文和结果。</div>)}
          </section>
          {!iteration && <section className="panel"><div className="panel-header"><div><h2>项目背景</h2><p>保存一次，同项目的新任务会自动使用。</p></div>
            <div className="action-row">{!projectArchived && <><WorkspaceSharingButton key={project.id} project={project} iterations={openIterations} />
              <button className="button" onClick={() => setContextEdit(project)}><Pencil size={15} />编辑项目背景</button></>}</div></div>
            {project.description.trim() || fields.length ? <dl className="project-facts">
              {project.description.trim() && <div><dt>项目说明</dt><dd>{project.description}</dd></div>}
              {fields.map(({ key, label }) => <div key={key}><dt>{label}</dt><dd>{project.context?.[key]}</dd></div>)}
            </dl> : <div className="panel-note">项目背景可以留空。Agent 会从工作目录探索所需的约定和限制。</div>}
          </section>}
          <AgentGuidePanel key={iteration ? `iteration-guide:${iteration.id}` : `project-guide:${project.id}`} project={project} iteration={iteration} frozen={frozen} refresh={refresh} />
          <section ref={elementsPanel} className="panel elements-panel"><div className="panel-header"><div>
            <h2 className="elements-heading"><span>{elementsTitle}</span><span className="chip">{resources.length}</span></h2>
            <p>{iteration ? '补充本次迭代特有的需求、设计和其他信息。' : '集中管理活动或项目的需求、设计、接口和交付信息。'}</p></div>
            <div className="action-row">
              {!frozen && <button className="button" onClick={() => openElement({ id: '', projectId: project.id, iterationId: iteration?.id, name: '', category: '需求', kind: 'text', value: '', prompt: '', fetch: false, accountId: '' })}><Plus size={16} />添加要素</button>}
              <button className="button" type="button" aria-expanded={elementsExpanded} aria-controls={elementsContentId}
                aria-label={`${elementsExpanded ? '收起' : '展开'}${elementsTitle}`} onClick={() => setExpandedElements(current => ({ ...current, [elementsScope]: !current[elementsScope] }))}>
                {elementsExpanded ? <><ChevronUp size={16} />收起</> : <><ChevronDown size={16} />展开</>}
              </button>
            </div>
          </div>
            <div id={elementsContentId} hidden={!elementsExpanded}>
              {resources.length ? <ul className="elements-grid">{resources.map(item => <li className="element-card" key={item.id}>
                <div className="element-card-heading">
                  <div className="list-icon" aria-hidden="true">{item.kind === 'url' ? <Link2 size={18} /> : <FolderOpen size={18} />}</div>
                  <strong className="element-card-name"><button type="button" className="element-card-edit" onClick={() => openElement(item)}
                    aria-label={`${frozen ? '查看' : '编辑'}${item.name}`}>{item.name}</button></strong>
                  {item.prompt && <div className="element-card-note">
                    <button type="button" className="icon-button" aria-label="查看说明" aria-describedby={`${elementsContentId}-note-${item.id}`}><BookOpen size={16} /></button>
                    <div className="element-card-tooltip" role="tooltip" id={`${elementsContentId}-note-${item.id}`} tabIndex={0}>{item.prompt}</div>
                  </div>}
                </div>
                <div className="element-card-value muted">{item.kind === 'url' ? <ExternalLink href={item.value}>{item.value}</ExternalLink> : item.value}</div>
                <div className="element-card-footer">
                  <span className="caption">{item.category} · {resourceKinds[item.kind]}{item.fetch && item.kind === 'url' ? ' · 读取内容' : ''}</span>
                  {!frozen && <ItemActions name={item.name} onDelete={() => remove('resources', item.id, refresh)} />}
                </div>
              </li>)}</ul> : <div className="panel-note">支持文本、链接或项目内文件。</div>}
            </div>
          </section>
          {iteration && <ContextScope project={project} iteration={iteration} resources={taskElements(catalog.resources, project.id, iteration.id)}
            stages={[{ name: '迭代任务', api: false, allResources: true, resourceIds: [] }]} task={{}} />}
          {!iteration && (!projectArchived || iterations.length > 0) && <section className="panel"><div className="panel-header"><h2>迭代管理</h2>
            {!projectArchived && <button className="button" onClick={() => createIteration(project.id)}><Plus size={16} />新建迭代</button>}</div>
            {!!archivedIterations.length && <div className="scope-body"><details className="resource-detail">
              <DisclosureSummary>已归档迭代 · {archivedIterations.length}</DisclosureSummary>{archivedIterations.map(iterationRow)}
            </details></div>}
          </section>}
        </div>}
      </div>}
    {projectToDelete && <DeleteProjectDialog project={projectToDelete} close={() => setProjectToDelete(undefined)} deleted={async () => {
      setProjectToDelete(undefined)
      setProjectError('')
      select('')
      await refresh().catch(error => setProjectError(message(error)))
    }} />}
    {projectEdit && <Editor kind="projects" value={projectEdit} close={() => setProjectEdit(null)} refresh={refresh} title={projectEdit.id ? '编辑项目' : '登记项目'}
      onSaved={project => select(project.id)}
      prepare={() => {
        if (!projectEdit.directory) throw new Error('请选择本地项目目录')
        return { ...projectEdit, agentGuide: undefined, testCommand: commandOrNull(projectEdit.testCommand),
          ...(!projectEdit.id && { autoMcp: newProjectAutoMcp }) }
      }}>
      <div className="field"><label className="directory-label" htmlFor="project-directory">本地项目目录</label>
        <div className="directory-address"><input id="project-directory" className="mono" readOnly placeholder="请选择文件夹" value={projectEdit.directory} />
          <button type="button" className="button" onClick={() => setPickingDirectory(true)}><FolderOpen size={16} />选择目录</button></div>
      </div>
      <Field label="项目名称"><input required maxLength={150} value={projectEdit.name} onChange={event => setProjectEdit({ ...projectEdit, name: event.target.value })} /></Field>
      {!projectEdit.id && <Check checked={newProjectAutoMcp} onChange={setNewProjectAutoMcp}
        detail="启用后，OctoDay 会尝试合并符合条件的 Cursor、Claude Code 工作区配置。以后也可在跨 GUI 共享中开启。">
        自动接入 Cursor 和 Claude Code
      </Check>}
      <Check checked={projectEdit.apiFiles !== false} onChange={apiFiles => setProjectEdit({ ...projectEdit, apiFiles })}
        detail="只控制厂商 API 任务的工作区文件工具。提示词和关联要素由该任务的资料发送范围决定。">
        允许厂商 API 访问项目工作区
      </Check>
      <details className="optional-fields"><DisclosureSummary>配置测试命令（可选）</DisclosureSummary><div className="optional-body"><CommandFields value={projectEdit.testCommand} onChange={testCommand => setProjectEdit({ ...projectEdit, testCommand })} /></div></details>
    </Editor>}
    {projectEdit && pickingDirectory && <DirectoryPicker initial={projectEdit.directory} close={() => setPickingDirectory(false)} select={directory => {
      setProjectEdit(current => {
        if (!current) return current
        const automatic = !current.id && (!current.name.trim() || current.name === projectNameFromDirectory(current.directory))
        return { ...current, directory, name: automatic ? projectNameFromDirectory(directory) : current.name }
      })
      setPickingDirectory(false)
    }} />}
    {contextEdit && <Editor kind="projects" value={contextEdit} close={() => setContextEdit(null)} refresh={refresh} title="编辑项目背景"
      prepare={() => ({ ...contextEdit, agentGuide: undefined })}>
      <Field label="项目说明"><textarea rows={3} placeholder="项目做什么，主要使用者是谁" value={contextEdit.description} onChange={event => setContextEdit({ ...contextEdit, description: event.target.value })} /></Field>
      {projectFields.map(({ key, label, hint }) => <Field key={key} label={label}><textarea rows={2} placeholder={hint} value={contextEdit.context?.[key] ?? ''}
        onChange={event => setContextEdit({ ...contextEdit, context: { ...contextEdit.context, [key]: event.target.value } })} /></Field>)}
    </Editor>}
    {iterationEdit && <Editor kind="iterations" value={iterationEdit} close={() => setIterationEdit(null)} refresh={refresh} title={iterationEdit.id ? '编辑迭代' : '新建迭代'}
      onSaved={item => select(item.projectId, item.id)} prepare={() => ({ ...iterationEdit, agentGuide: undefined })}>
      <Field label="迭代名称"><input required value={iterationEdit.name} onChange={event => setIterationEdit({ ...iterationEdit, name: event.target.value })} /></Field>
      <Field label="说明"><textarea rows={3} value={iterationEdit.description} onChange={event => setIterationEdit({ ...iterationEdit, description: event.target.value })} /></Field>
      {schedule ? <>
        <div className="form-columns">
          <Field label="计划开始日期"><input type="date" required value={schedule.startDate}
            onChange={event => setIterationEdit({ ...iterationEdit, schedule: { ...schedule, startDate: event.target.value } })} /></Field>
          <Field label="计划结束日期"><input type="date" required min={schedule.startDate} value={schedule.endDate}
            onChange={event => setIterationEdit({ ...iterationEdit, schedule: { ...schedule, endDate: event.target.value } })} /></Field>
        </div>
        <DeliveryShortcuts value={schedule.endDate} earliest={schedule.startDate} onSelect={endDate =>
          setIterationEdit({ ...iterationEdit, schedule: { ...schedule, startDate: schedule.startDate || (endDate < today ? endDate : today), endDate } })} />
        <Field label="计划状态"><select value={schedule.status}
          onChange={event => setIterationEdit({ ...iterationEdit, schedule: { ...schedule, status: event.target.value as PlanStatus } })}>
          {planStatuses.map(status => <option value={status} key={status}>{planStatusLabels[status]}</option>)}
        </select></Field>
        <Field label="计划备注"><textarea rows={2} value={schedule.notes ?? ''}
          onChange={event => setIterationEdit({ ...iterationEdit, schedule: { ...schedule, notes: event.target.value } })} /></Field>
        <Field label="延期说明（可选）"><textarea rows={2} maxLength={planPostponementNoteMax} value={schedule.postponementNote ?? ''}
          onChange={event => setIterationEdit({ ...iterationEdit, schedule: { ...schedule, postponementNote: event.target.value } })} /></Field>
        <button type="button" className="button compact" onClick={() => setIterationEdit({ ...iterationEdit, schedule: null })}>移除迭代排期</button>
      </> : <button type="button" className="button compact" onClick={() => setIterationEdit({ ...iterationEdit,
        schedule: { startDate: '', endDate: '', status: 'planned' } })}>设置迭代排期</button>}
    </Editor>}
    {frozen && resourceEdit?.id && resourceEdit.projectId === project?.id && resourceEdit.iterationId === iteration?.id &&
      <Dialog title={resourceEdit.name} onClose={() => setResourceEdit(null)}>
        <div className="dialog-body">
          <Field label={resourceKinds[resourceEdit.kind]}><textarea readOnly rows={6} value={resourceEdit.value} /></Field>
          {resourceEdit.prompt && <Field label="说明"><textarea readOnly rows={3} value={resourceEdit.prompt} /></Field>}
        </div>
      </Dialog>}
    {!frozen && resourceEdit && resourceEdit.projectId === project?.id && resourceEdit.iterationId === iteration?.id && <Editor kind="resources" value={resourceEdit} close={() => setResourceEdit(null)} refresh={refresh} title={resourceEdit.id ? '编辑要素' : '添加要素'}
      onSaved={() => setExpandedElements(current => current[elementsScope] ? current : { ...current, [elementsScope]: true })} prepare={() => {
      if (resourceEdit.kind === 'file' && !resourceEdit.value) throw new Error('请选择本地文件或文件夹')
      return resourceEdit
    }}>
      <Field label="要素名称"><input required value={resourceEdit.name} onChange={event => setResourceEdit({ ...resourceEdit, name: event.target.value })} /></Field>
      <div className="form-columns"><Field label="要素类型" detail={!customCategory && Object.hasOwn(elementTypeHints, resourceEdit.category) ? elementTypeHints[resourceEdit.category] : undefined}><select value={customCategory ? '' : resourceEdit.category} onChange={event => {
        setCustomCategory(!event.target.value)
        setResourceEdit({ ...resourceEdit, category: event.target.value })
      }}>
        {elementTypeGroups.map(group => <optgroup key={group.label} label={group.label}>
          {group.types.map(value => <option key={value} value={value}>{value}</option>)}</optgroup>)}
        {combinedCategories.has(resourceEdit.category) && <option value={resourceEdit.category}>{resourceEdit.category} · 原类型</option>}
        {customCategories.length > 0 && <optgroup label="已添加的类型">{customCategories.map(value => <option key={value} value={value}>{value}</option>)}</optgroup>}
        <option value="">自定义类型</option>
      </select></Field>
        <Field label="来源类型"><select value={resourceEdit.kind} onChange={event => setResourceEdit({ ...resourceEdit, kind: event.target.value as Resource['kind'], fetch: false, accountId: '', value: '' })}>
          {Object.entries(resourceKinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></Field></div>
      {customCategory && <Field label="自定义要素类型"><input required maxLength={150} value={resourceEdit.category} onChange={event => setResourceEdit({ ...resourceEdit, category: event.target.value })} /></Field>}
      {resourceEdit.kind === 'file' ? <div className="field"><label className="directory-label" htmlFor="resource-path">本地路径</label>
        <div className="directory-address"><input id="resource-path" className="mono" readOnly value={resourceEdit.value} placeholder="请选择文件或文件夹" />
          <button type="button" className="button" onClick={() => setPickingPath(true)}><FolderOpen size={16} />选择路径</button></div>
      </div> : <Field label={resourceKinds[resourceEdit.kind]}>
        {resourceEdit.kind === 'text' ? <textarea required rows={4} value={resourceEdit.value} onChange={event => setResourceEdit({ ...resourceEdit, value: event.target.value })} /> :
          <input required className="mono" type="url" placeholder="https://…" value={resourceEdit.value} onChange={event => setResourceEdit({ ...resourceEdit, value: event.target.value })} />}
      </Field>}
      {resourceEdit.kind === 'url' && <Check checked={resourceEdit.fetch} onChange={fetch => setResourceEdit({ ...resourceEdit, fetch })}
        detail="默认提供链接。勾选后，OctoDay 会在准备任务资料时尝试读取网页文本。使用厂商 API 时，还会遵循下方的传送方式。">任务开始时读取内容</Check>}
      {resourceEdit.fetch && <>
        <Field label="HTTP 账户"><select value={resourceEdit.accountId} onChange={event => setResourceEdit({ ...resourceEdit, accountId: event.target.value })}>
          <option value="">无需账户</option>{catalog.accounts.map(account => <option key={account.id} value={account.id}>{account.name} · {account.origin}</option>)}
        </select></Field>
        <button type="button" className="button" disabled={!httpOrigin(resourceEdit.value)} onClick={() => setResourceAccount({ ...blankAccount,
          origin: httpOrigin(resourceEdit.value), type: 'basic', credentialSource: 'saved' })}><KeyRound size={16} />为此要素保存账号密码</button>
      </>}
      <Field label="说明" detail="可选，说明 Agent 应关注什么。"><textarea rows={3} value={resourceEdit.prompt} onChange={event => setResourceEdit({ ...resourceEdit, prompt: event.target.value })} /></Field>
      <Field label="厂商 API 传送方式" detail="文件要素按需读取。此设置仅影响厂商 API。">
        <select value={resourceEdit.apiShare ?? 'auto'} onChange={event => setResourceEdit({ ...resourceEdit,
          apiShare: event.target.value as Resource['apiShare'] })}>
          <option value="auto">按来源自动处理</option><option value="on-demand">仅按需读取</option><option value="excluded">排除敏感要素</option>
        </select>
      </Field>
    </Editor>}
    {pickingPath && project && resourceEdit?.kind === 'file' && resourceEdit.projectId === project.id && resourceEdit.iterationId === iteration?.id && <DirectoryPicker
      fileMode allowFolder title="选择本地文件或文件夹" projectDirectory={project.directory}
      initial={filePickerStart(project.directory, resourceEdit.value)} close={() => setPickingPath(false)} select={value => {
        setResourceEdit(current => current && { ...current, value })
        setPickingPath(false)
      }} />}
    {resourceAccount && <ResourceAccountEditor account={resourceAccount} close={() => setResourceAccount(null)} lockOrigin onSaved={async account => {
      await refresh()
      setResourceEdit(current => current && { ...current, accountId: account.id })
    }} />}
  </>
}
