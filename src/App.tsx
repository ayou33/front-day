import { Fragment, lazy, Suspense, useCallback, useEffect, useId, useState } from 'react'
import { ChevronDown, ChevronRight, Inbox, LoaderCircle, Settings2 } from 'lucide-react'
import type { Iteration, Project, Run } from '../shared/contracts.ts'
import type { ReviewItem } from '../shared/task-review.ts'
import type { WorkspaceOption } from '../shared/workspaces.ts'
import { request, runAction } from './api.ts'
import { PlanBrief } from './plans/PlanBrief.tsx'
import { TaskNotifications } from './tasks/TaskNotifications.tsx'
import { useTaskAttention } from './tasks/TaskAttentionList.tsx'
import { useRecentProjectTasks, useRecentRuns } from './tasks/useRecentRuns.ts'
import { useWorkspaceData } from './useWorkspaceData.ts'
import { PageBoundary } from './components/PageBoundary.tsx'
import { landingProjectId } from './catalog/project-overview.ts'
import { ErrorLine, message } from './components/ui.tsx'
import { attentionHash, pageHash, pages, readRoute, taskHistoryHash } from './routes.ts'
import type { Page } from './routes.ts'

const AccountsView = lazy(() => import('./catalog/AccountsView.tsx').then(module => ({ default: module.AccountsView })))
const ProjectsView = lazy(() => import('./catalog/ProjectsView.tsx').then(module => ({ default: module.ProjectsView })))
const TemplatesView = lazy(() => import('./catalog/TemplatesView.tsx').then(module => ({ default: module.TemplatesView })))
const EnginesView = lazy(() => import('./catalog/EnginesView.tsx').then(module => ({ default: module.EnginesView })))
const PlansView = lazy(() => import('./plans/PlansView.tsx').then(module => ({ default: module.PlansView })))
const PreferencesView = lazy(() => import('./preferences/PreferencesView.tsx').then(module => ({ default: module.PreferencesView })))
const RunView = lazy(() => import('./run/RunView.tsx').then(module => ({ default: module.RunView })))
const TaskHistory = lazy(() => import('./tasks/TaskHistory.tsx').then(module => ({ default: module.TaskHistory })))
const ExperiencesView = lazy(() => import('./catalog/ExperiencesView.tsx').then(module => ({ default: module.ExperiencesView })))
const HelpView = lazy(() => import('./HelpView.tsx').then(module => ({ default: module.HelpView })))
const TaskDialog = lazy(() => import('./tasks/TaskDialog.tsx').then(module => ({ default: module.TaskDialog })))
const FirstReadOnlyTask = lazy(() => import('./tasks/FirstReadOnlyTask.tsx').then(module => ({ default: module.FirstReadOnlyTask })))
const ContinueTaskDialog = lazy(() => import('./tasks/TaskDialog.tsx').then(module => ({ default: module.ContinueTaskDialog })))
const workspacePages: Page[] = ['projects', 'runs', 'plans', 'experiences', 'help']
const configurationPages: Page[] = ['settings', 'templates', 'accounts', 'preferences']

export function App() {
  const [route, setRoute] = useState(() => readRoute(window.location.hash))
  const [configurationOpen, setConfigurationOpen] = useState(() => configurationPages.includes(route.page))
  const configurationId = useId()
  useEffect(() => {
    if (configurationPages.includes(route.page)) setConfigurationOpen(true)
  }, [route.page])
  const { historyScope } = route
  const { catalog, preferences, running, pendingExperiences, service, serviceError, briefing, taskPlanBrief,
    catalogError, preferencesError, experienceError, activityError, planError, refresh, refreshStatus, acceptPreferences, markRunning } = useWorkspaceData()
  const attention = useTaskAttention(preferences.dataDirectory, service === 'ready')
  const usesCatalog = route.page !== 'help'
  const projectId = route.page === 'projects' ? landingProjectId(catalog.projects, route.id) : ''
  const runs = useRecentRuns(projectId, route.iterationId, preferences.recentTaskLimit, preferences.dataDirectory)
  const overviewTasks = useRecentProjectTasks(route.page === 'projects' && !projectId && catalog.projects.some(project => !project.archivedAt),
    preferences.dataDirectory)
  const [error, setError] = useState('')
  const [runVersion, setRunVersion] = useState(0)
  const [taskTarget, setTaskTarget] = useState<{ projectId: string; iterationId?: string; workspaceDirectory?: string; chooseProjectScope?: boolean
    parent?: Run; edit?: Run; reviewItem?: ReviewItem; handoffOnly?: boolean; firstReadOnly?: boolean } | null>(null)
  const setArchived = useCallback((id: string, archived: boolean) => runAction(id, archived ? 'archive' : 'unarchive'), [])

  useEffect(() => {
    const update = () => {
      setRoute(readRoute(window.location.hash))
      setTaskTarget(null)
      setError('')
    }
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
  }, [])
  const go = (page: Page, id?: string, iterationId?: string) => { window.location.hash = pageHash(page, id, iterationId) }
  const openRun = (id: string) => go('runs', id)
  const project = catalog.projects.find(project => project.id === projectId)
  const iteration = catalog.iterations.find(item => item.id === route.iterationId && item.projectId === project?.id)
  const taskProject = catalog.projects.find(project => project.id === taskTarget?.projectId)
  const taskIteration = catalog.iterations.find(item => item.id === taskTarget?.iterationId && item.projectId === taskProject?.id)

  function continueTask(parent: Run, reviewItem?: ReviewItem, handoffOnly?: boolean) {
    const iteration = catalog.iterations.find(item => item.id === parent.iteration?.id)
    const project = catalog.projects.find(item => item.id === parent.project.id)
    if (!project || (parent.iteration && !iteration)) {
      throw new Error('来源项目或迭代已删除，无法继续修改')
    }
    if (project.archivedAt) throw new Error('请先恢复归档项目')
    if (iteration?.archivedAt) throw new Error('请先恢复归档迭代')
    setTaskTarget({ projectId: parent.project.id, iterationId: parent.iteration?.id, parent, reviewItem, handoffOnly })
  }

  function editTask(run: Run) {
    setTaskTarget({ projectId: run.project.id, iterationId: run.iteration?.id, workspaceDirectory: run.workspaceDirectory, edit: run })
  }

  async function newTask(project: Project, iteration?: Iteration, firstReadOnly = false) {
    const from = window.location.hash
    setError('')
    if (project.archivedAt) { setError('请先恢复归档项目'); return }
    try {
      const selected = await request<Partial<WorkspaceOption>>(`/workspaces/${encodeURIComponent(project.id)}/default`)
      if (window.location.hash !== from) return
      setTaskTarget({ projectId: project.id, iterationId: iteration?.id ?? selected.iterationId, workspaceDirectory: selected.directory,
        chooseProjectScope: !iteration, firstReadOnly })
    } catch (error) {
      if (window.location.hash === from) setError(message(error))
    }
  }

  function taskReady(run: Run) {
    if (taskTarget?.edit) setRunVersion(value => value + 1)
    setTaskTarget(null)
    if (run.status !== 'saved') markRunning()
    void refreshStatus()
    if (route.attention) window.location.hash = attentionHash(route.attention, pageHash('runs', run.id))
    else openRun(run.id)
  }

  // 面包屑除最后一级外都可以点击回到对应层级。
  const crumbs: { label: string; href?: string }[] = [
    { label: '工作区', href: '#/projects' },
    { label: pages[route.page].label, href: route.attention ? attentionHash(route.attention)
      : historyScope ? taskHistoryHash(historyScope) : pageHash(route.page) },
    ...(project ? [{ label: project.name, href: pageHash('projects', project.id) }] : []),
    ...(project && iteration ? [{ label: iteration.name, href: pageHash('projects', project.id, iteration.id) }] : []),
    ...(route.page === 'runs' && route.id ? [{ label: '任务详情' }] : []),
  ]

  function navLink(page: Page) {
    const { label, icon: Icon } = pages[page]
    const live = page === 'runs' && running
    const active = route.page === page
    const pending = page === 'experiences' ? pendingExperiences : 0
    return <a key={page} href={pageHash(page)} aria-current={active ? 'page' : undefined}
      aria-label={pending ? `${label}，${pending} 条待确认经验` : undefined} className={active ? 'active' : ''}>
      {live ? <LoaderCircle size={18} strokeWidth={1.8} className="nav-spinner" /> : <Icon size={18} strokeWidth={1.8} />}
      <span>{label}{pending > 0 && <span className="nav-badge" title={`${pending} 条待确认经验`}>+{pending}</span>}</span>
      {active && <ChevronRight size={15} className="nav-chevron" />}</a>
  }

  return <div className="app">
    <aside className="sidebar"><a className="brand" href="#/projects"><img className="brand-logo" src="/octoday-logo.svg" alt="OctoDay 星期八" width={169} height={40} /></a>
      <nav aria-label="工作区">
        <div className="nav-label">工作区</div>
        <div className="workbench-links">{workspacePages.map(navLink)}</div>
        <button type="button" className="nav-config-toggle" aria-expanded={configurationOpen} aria-controls={configurationId}
          onClick={() => setConfigurationOpen(open => !open)}><Settings2 size={17} aria-hidden="true" />配置<ChevronDown className="nav-config-chevron" size={14} aria-hidden="true" /></button>
        <div className="nav-config-links" id={configurationId} role="group" aria-label="配置" hidden={!configurationOpen}>
          {configurationPages.map(navLink)}
        </div>
      </nav>
      <div className="sidebar-footer"><div className="service-indicator"><i data-status={service} aria-hidden="true" /><div><strong>{service === 'ready' ? '本机服务在线' : service === 'loading' ? '正在连接' : '本机服务未连接'}</strong><small>本地数据</small></div></div></div>
    </aside>
    <div className="workspace"><header className="topbar"><div className="crumbs">{crumbs.map((crumb, index) =>
      <Fragment key={`${index}-${crumb.label}`}>
        {index > 0 && <ChevronRight size={14} />}
        {crumb.href && index < crumbs.length - 1 ? <a href={crumb.href}>{crumb.label}</a> : <strong>{crumb.label}</strong>}
      </Fragment>)}</div>
      <div className="topbar-actions">{briefing ? <PlanBrief briefing={briefing} />
        : planError && <a className="button compact plan-brief-fallback" href="#/plans" title={planError}>排期摘要暂不可用</a>}
        <a className="button compact" aria-current={route.attention && !route.id ? 'page' : undefined} href={attentionHash()}>
          <Inbox size={16} aria-hidden="true" />待我处理{attention?.items && <span className="chip">{attention.items.length}</span>}
        </a>
        {preferences.dataDirectory && <TaskNotifications key={preferences.dataDirectory} dataDirectory={preferences.dataDirectory} />}
      </div></header>
      <main className={`main-content${route.page === 'runs' && route.id ? ' run-main' : ''}${route.page === 'preferences' ? ' preferences-main' : ''}`}>
        <ErrorLine text={error || serviceError} />
        {usesCatalog && catalogError && <ErrorLine text={`读取项目与配置失败。${catalogError}`} />}
        {route.page === 'plans' && planError && <ErrorLine text={`刷新排期摘要失败。${planError}`} />}
        {route.page === 'experiences' && experienceError && <ErrorLine text={`刷新待确认经验数失败。${experienceError}`} />}
        {route.page === 'runs' && activityError && <ErrorLine text={`刷新工作台执行状态失败。${activityError}`} />}
        {route.page === 'preferences' && preferencesError && <ErrorLine text={`读取偏好失败。${preferencesError}`} />}
        {service === 'loading' ? <div className="loading" role="status">正在连接工作台…</div>
          : usesCatalog && catalogError === undefined && service === 'ready' && route.page !== 'runs'
            ? <div className="loading" role="status">正在读取项目与配置…</div>
            : <PageBoundary key={route.page} label={pages[route.page].label}>
          {route.page === 'projects' && <ProjectsView catalog={catalog} refresh={refresh} projectId={projectId} projectLanding={!route.id} iterationId={route.iterationId}
            taskPlanBrief={taskPlanBrief} overviewTasks={overviewTasks} attention={attention.items} focusElements={route.focusElements} select={(id, iterationId) => go('projects', id, iterationId)}
            startTask={(project, iteration, firstReadOnly) => void newTask(project, iteration, firstReadOnly)} runs={runs} openRun={openRun} />}
          {route.page === 'plans' && <PlansView key={preferences.dataDirectory} catalog={catalog} openRun={openRun}
            onChange={iterationChanged => {
              void refreshStatus()
              if (iterationChanged) void refresh().catch(() => {})
            }} />}
          {route.page === 'experiences' && <ExperiencesView key={preferences.dataDirectory} catalog={catalog} taskRunning={running} />}
          {route.page === 'runs' && <>
            {route.id && route.attention && <a className="button compact attention-return" href={attentionHash(route.attention)}>返回待我处理</a>}
            {route.id && <RunView key={`${route.id}-${runVersion}`} id={route.id} followOutput={preferences.followOutput} setArchived={setArchived} onContinue={continueTask} onEdit={editTask} optimizer={catalog.promptOptimizer} catalog={catalog}
              onScheduleSaved={refreshStatus}
              focusTurn={route.turn} executionFocus={route.executionFocus} focusOverview={route.focusOverview} focusInteraction={route.interaction}
              focusReview={route.focusReview} reviewItemId={route.reviewItemId} evidence={route.evidence} focusRecovery={route.focusRecovery}
              back={(projectId, iterationId) => go('projects', projectId,
              catalog.iterations.some(item => item.id === iterationId && item.projectId === projectId) ? iterationId : undefined)} />}
            <TaskHistory key={`${preferences.dataDirectory}:${historyScope?.projectId ?? ''}:${historyScope?.iterationId ?? ''}:${historyScope?.archived ?? ''}`}
              dataDirectory={preferences.dataDirectory} visible={!route.id} catalog={catalog} initialScope={historyScope}
              attentionFilters={route.attention} attentionState={attention}
              projects={() => go('projects')} open={historyScope ? id => { window.location.hash = taskHistoryHash(historyScope, id) } : openRun}
              setArchived={setArchived} />
          </>}
          {route.page === 'templates' && <TemplatesView key={route.id} catalog={catalog} refresh={refresh} editId={route.id} />}
          {route.page === 'settings' && <EnginesView catalog={catalog} refresh={refresh} />}
          {route.page === 'accounts' && <AccountsView key={preferences.dataDirectory} catalog={catalog} refresh={refresh} />}
          {route.page === 'preferences' && <PreferencesView preferences={preferences} catalog={catalog} refresh={refresh}
            onSave={acceptPreferences} taskRunning={running} />}
          {route.page === 'help' && <HelpView />}
        </PageBoundary>}
      </main>
    </div>
    {taskProject && (!taskTarget?.iterationId || taskIteration) && <Suspense fallback={null}>{taskTarget?.parent
      ? <ContinueTaskDialog parent={taskTarget.parent} reviewItem={taskTarget.reviewItem} handoffOnly={taskTarget.handoffOnly} close={() => setTaskTarget(null)} onStart={taskReady} />
      : taskTarget?.firstReadOnly ? <FirstReadOnlyTask project={taskProject} iteration={taskIteration} directory={taskTarget.workspaceDirectory}
        engines={catalog.engines} close={() => setTaskTarget(null)} onStart={taskReady} />
      : <TaskDialog project={taskProject} iteration={taskIteration} workspaceDirectory={taskTarget?.workspaceDirectory} chooseProjectScope={taskTarget?.chooseProjectScope} run={taskTarget?.edit} catalog={catalog}
        preferences={preferences} close={() => setTaskTarget(null)} onStart={taskReady} />}</Suspense>}
  </div>
}
