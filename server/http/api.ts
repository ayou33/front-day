import { promptTemplateError, promptTemplateLimit } from '../../shared/prompt-templates.ts'
import { promptTemplates } from '../prompts/catalog.ts'
import { promptInstructions, promptTemplateDetail, requirePromptTemplate, savePromptTemplate } from '../prompts/templates.ts'
import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isAbsolute, relative } from 'node:path'
import { z } from 'zod'
import { isApiExecutor, statusLabels } from '../../shared/contracts.ts'
import type { Config, ConfigKind, WorkspaceStatus } from '../../shared/contracts.ts'
import { accountWriteSchema, agentGuideWriteSchema, agentPromptWriteSchema, configSchemas, dispatchSchema, iterationActionSchema, iterationWriteSchema, launchCheckSchema, planDatePatchSchema, planDateSchema, planDatesSchema, planReportSchema, projectActionSchema, runFollowupSchema, runTitleSchema } from '../../shared/schemas.ts'
import { planScheduleChangeSchema, planScheduleCreateSchema, planTaskCandidatesSchema } from '../../shared/schemas.ts'
import { taskScheduleChangeSchema, taskScheduleCreateSchema, taskScheduleSnapshotSchema } from '../../shared/schemas.ts'
import { approvalModes } from '../../shared/engines.ts'
import { modelApiId } from '../../shared/prompt-optimizer.ts'
import { storageCleanupKinds } from '../../shared/storage-management.ts'
import { experienceFeedbackSchema, experienceOriginSchema, experienceRuleSchema, experienceSettingsSchema, experienceUpdateSchema } from '../../shared/project-experience-schemas.ts'
import { browseDirectories, findDroppedPath } from '../directories.ts'
import { inspectEngine, localEngines } from '../executors/local/connections.ts'
import { HttpError } from '../errors.ts'
import { normalizeGuideFile } from '../resources/guide-files.ts'
import { generateLocalText } from '../prompts/local.ts'
import { buildPlanReport } from '../plan-report.ts'
import { deleteExperience, draftFromSource, experienceProject, experienceSources, experienceTurns, feedbackForRun, listProjectExperiences, pendingExperienceCount, saveExperienceFeedback, scanProjectExperiences, submitExperiences, suggestExperience, updateExperience } from '../project-experiences.ts'
import { checkExperienceExecutor, experienceGenerator, experienceSettings, saveExperienceSettings } from '../experience-learning.ts'
import type { ExperienceLearning } from '../experience-learning.ts'
import { agentPromptOptimizerSchema, generateModelText, generateOptimization, inspectModelApi, modelApiProviderSchema, modelApiSettingsSchema, optimizeAgentPrompt, optimizePrompt, optimizerInputSchema, optimizerSettingsSchema } from '../executors/api/model.ts'
import type { TextGenerator } from '../executors/api/model.ts'
import { accountOrigin, localPath, projectDirectory, webUrl } from '../resources/index.ts'
import { object } from '../rpc.ts'
import type { Store } from '../storage/index.ts'
import { createBackup, prepareRestore } from '../storage/backup.ts'
import type { Preferences } from '../../shared/preferences.ts'
import type { TaskNotificationDelivery } from '../task-notification-delivery.ts'
import type { Workflow } from '../run/workflow.ts'
import type { AutomaticWorkspaceMcp } from '../workspace/mcp-setup.ts'
import { createWorkspaceConnection, defaultWorkspace, requireActiveProject, revokeWorkspaceConnections, saveWorkspaceSharing, workspaceSharing } from '../workspace/sharing.ts'
import { conversation, conversationTurns } from '../run/conversation-branches.ts'
import { sessionContextUsage } from '../run/session-context-usage.ts'
import { events, json, publicRun, send, taskNoticeEvents, taskRequestLimit } from './respond.ts'
import { taskReviewSchema } from '../../shared/schemas.ts'
import { attentionContinuations, setTaskAttentionResolved, taskAttention } from '../run/task-attention.ts'

export type ApiDeps = {
  root: string
  store: () => Store
  workflow: () => Workflow
  preferences: () => Preferences
  automaticMcp: AutomaticWorkspaceMcp
  taskNotifications: TaskNotificationDelivery
  eventStreams: Set<ServerResponse>
  refreshWorkspaceMcp: (background?: boolean) => Promise<void>
  workbenchOrigin: () => string
  experienceLearning?: ExperienceLearning
}

function statusResult<T>(read: () => T) {
  try { return { data: read() } }
  catch (error) {
    console.error('读取工作台状态失败', error)
    return { error: '暂时无法刷新，请稍后重试' }
  }
}

const storageAction = z.discriminatedUnion('action', [
  z.object({ action: z.literal('clean'), dataDirectory: z.string().min(1).max(4096),
    kinds: z.array(z.enum(storageCleanupKinds)).min(1).max(storageCleanupKinds.length) }),
  z.object({ action: z.literal('compact'), dataDirectory: z.string().min(1).max(4096) }),
])

function configuredOptimizer(store: Store, expectedExecutorId?: string): TextGenerator {
  const config = store.promptOptimizer()
  const executor = config.enabled ? store.getExecutor(config.executorId, 'optimization') : undefined
  if (!executor) throw new HttpError(409, '请先在「设置」中启用提示词优化')
  if (expectedExecutorId && expectedExecutorId !== executor.id) throw new HttpError(409, '提示词优化执行器已变更，请刷新页面后重试')
  if (isApiExecutor(executor)) {
    const key = store.modelApiKey(executor.id)
    return (input, instructions) => generateModelText(executor, key, input, instructions)
  }
  const excludedEnv = store.listConfig('accounts').map(account => account.secretEnv)
  return (input, instructions) => generateLocalText(executor, excludedEnv, input, instructions)
}

export async function api(deps: ApiDeps, req: IncomingMessage, res: ServerResponse, url: URL, parts: string[]) {
  const store = deps.store()
  const workflow = deps.workflow()
  const { automaticMcp, taskNotifications, eventStreams } = deps
  const [, section, id, action, requestId] = parts
  if (section === 'workspace-status' && req.method === 'GET' && parts.length === 2) {
    const status: WorkspaceStatus = {
      dataDirectory: deps.preferences().dataDirectory,
      activity: statusResult(() => store.hasActiveRuns()),
      experiences: statusResult(() => pendingExperienceCount(store)),
      plans: statusResult(() => {
        const projects = new Set(store.listConfig('projects').filter(project => !project.archivedAt).map(project => project.id))
        const iterations = store.listConfig('iterations').flatMap(({ projectId, archivedAt, schedule }) =>
          projects.has(projectId) && !archivedAt && schedule ? [schedule] : [])
        return {
          items: [...store.listConfig('plan-items'), ...iterations].map(({ endDate, status }) => ({ endDate, status })),
          tasks: store.scheduledTaskBrief(),
        }
      }),
    }
    return send(res, status)
  }
  if (section === 'storage' && req.method === 'POST' && parts.length === 3 && (id === 'backup' || id === 'restore-copy')) {
    const path = z.string().min(1).max(4096).refine(value => isAbsolute(value) && !value.includes('\0'), '请选择本机目录')
    const input = z.object({ dataDirectory: path, destination: path, source: path.optional() }).parse(await json(req, 32_000))
    if (relative(store.dataDirectory, input.dataDirectory)) throw new HttpError(409, '数据目录已切换，请刷新后重试')
    if (id === 'backup') return send(res, await createBackup(store, input.destination, deps.preferences()), 201)
    if (!input.source) throw new HttpError(400, '请选择备份目录')
    return send(res, await prepareRestore(input.source, input.destination), 201)
  }
  if (section === 'storage' && parts.length === 2) {
    if (req.method === 'GET') return send(res, store.storageUsage())
    if (req.method === 'POST') {
      const input = storageAction.parse(await json(req, 32_000))
      if (!isAbsolute(input.dataDirectory) || relative(store.dataDirectory, input.dataDirectory)) {
        throw new HttpError(409, '数据目录已切换，请刷新后重试')
      }
      if (input.action === 'clean') return send(res, store.cleanStorage(input.kinds))
      if (workflow.hasWork() || store.hasActiveRuns()) throw new HttpError(409, '请等任务结束后再回收磁盘空间')
      return send(res, store.compactStorage())
    }
  }
  if (section === 'plans' && id === 'calendar' && parts.length === 3 && req.method === 'GET') {
    return send(res, store.calendar(planDatesSchema.parse(Object.fromEntries(url.searchParams))))
  }
  if (section === 'plans' && id === 'tasks' && parts.length === 3 && req.method === 'GET') {
    return send(res, store.scheduledTasks(planDatesSchema.parse(Object.fromEntries(url.searchParams))))
  }
  if (section === 'plans' && id === 'task-candidates' && parts.length === 3 && req.method === 'GET') {
    return send(res, store.unscheduledProjectTasks(planTaskCandidatesSchema.parse(Object.fromEntries(url.searchParams))))
  }
  if (section === 'plans' && id === 'task-brief' && parts.length === 3 && req.method === 'GET') {
    return send(res, store.scheduledTaskBrief())
  }
  if (section === 'plans' && id === 'order' && parts.length === 3) {
    if (req.method === 'GET') return send(res, store.calendarPlanOrder(planDatesSchema.parse(Object.fromEntries(url.searchParams))))
    if (req.method === 'POST') {
      const { date, ids } = z.object({ date: planDateSchema, ids: z.array(z.string().min(1).max(120)).min(2).max(1000)
        .refine(ids => new Set(ids).size === ids.length, '计划顺序有重复项') }).parse(await json(req))
      return send(res, { date, ids: store.saveCalendarPlanOrder(date, ids) })
    }
  }
  if (section === 'plans' && action && parts.length === 4 && req.method === 'POST' && (id === 'tasks' || id === 'iterations')) {
    const input = await json(req)
    if (id === 'tasks') {
      const { projectId, ...schedule } = taskScheduleCreateSchema.parse(input)
      return send(res, publicRun(workflow.updateTaskPlan(action, schedule, projectId)), 201)
    }
    const { projectId, ...schedule } = planScheduleCreateSchema.parse(input)
    const iteration = store.getConfig('iterations', action)
    if (!iteration) throw new HttpError(404, '找不到迭代')
    if (iteration.projectId !== projectId) throw new HttpError(409, '迭代所属项目已变更，请重新选择')
    if (iteration.schedule) throw new HttpError(409, '该迭代已有排期，请从月历打开后编辑')
    return send(res, store.saveIteration({ ...iteration, schedule }, action), 201)
  }
  if (section === 'plans' && action && parts.length === 4 && req.method === 'PATCH') {
    if (id === 'tasks') {
      const { expectedSchedule, ...schedule } = taskScheduleChangeSchema.parse(await json(req))
      return send(res, publicRun(workflow.updateTaskPlan(action, schedule, undefined, expectedSchedule)))
    }
    if (id === 'iterations') {
      const patch = planScheduleChangeSchema.parse(await json(req))
      const iteration = store.getConfig('iterations', action)
      if (!iteration?.schedule) throw new HttpError(404, '找不到迭代排期')
      const { name, ...fields } = patch
      const schedule = { ...iteration.schedule, ...fields }
      planDatesSchema.parse(schedule)
      return send(res, store.saveIteration({ ...iteration, name: name ?? iteration.name, schedule }, action))
    }
  }
  if (section === 'plans' && id === 'tasks' && action && parts.length === 4 && req.method === 'DELETE') {
    const expected = taskScheduleSnapshotSchema.parse(await json(req))
    return send(res, publicRun(workflow.removeTaskPlan(action, expected)))
  }
  if (section === 'plans' && id === 'report' && parts.length === 3 && req.method === 'POST') {
    return send(res, await buildPlanReport(store, planReportSchema.parse(await json(req)), deps.workbenchOrigin()))
  }
  if (req.method === 'GET' && section === 'ping' && parts.length === 2) return send(res, { ready: true })
  if (section === 'task-notifications' && parts.length === 3) {
    if (req.method === 'GET' && id === 'events') return taskNoticeEvents(res, z.uuid().parse(url.searchParams.get('client')), taskNotifications, eventStreams)
    if (req.method === 'POST') {
      const client = z.uuid().parse(id)
      const { revision, active, delivered } = z.object({ revision: z.number().int().positive().safe(), active: z.boolean(),
        delivered: z.number().int().positive().safe().optional() }).parse(await json(req, 256))
      return send(res, { accepted: taskNotifications.report(client, revision, active, delivered) })
    }
  }
  if (req.method === 'GET' && section === 'catalog' && parts.length === 2) {
    const catalog = store.catalog()
    const promptOptimizer = store.promptOptimizer()
    return send(res, { ...catalog, promptOptimizer, engineAvailability: await localEngines(catalog.engines, catalog.accounts.map(account => account.secretEnv)) })
  }
  if (section === 'workspaces' && id && !requestId) {
    if (!action && req.method === 'GET') return send(res, { ...await workspaceSharing(store, id), automatic: automaticMcp.status(id) })
    if (action === 'default' && req.method === 'GET') return send(res, await defaultWorkspace(store, id))
    if (!action && req.method === 'PUT') {
      const { directory, iterationId } = z.object({ directory: z.string().min(1).max(1000),
        iterationId: z.string().min(1).max(100).nullish() }).parse(await json(req))
      return send(res, { ...await saveWorkspaceSharing(store, id, directory, iterationId), automatic: automaticMcp.status(id) })
    }
    if (action === 'automatic' && req.method === 'PUT') {
      const { enabled } = z.object({ enabled: z.boolean() }).parse(await json(req))
      const project = store.getConfig('projects', id)
      if (!project) throw new HttpError(404, '找不到项目')
      if (project.archivedAt) throw new HttpError(409, '请先恢复归档项目')
      store.saveWorkspaceSettings(id, { ...store.workspaceSettings(id), autoMcp: enabled })
      await deps.refreshWorkspaceMcp()
      return send(res, automaticMcp.status(id))
    }
    if (action === 'connection' && req.method === 'POST') {
      const { directory } = z.object({ directory: z.string().min(1).max(1000) }).parse(await json(req))
      return send(res, await createWorkspaceConnection(store, id, directory, deps.workbenchOrigin()))
    }
    if (action === 'connection' && req.method === 'DELETE') {
      return send(res, revokeWorkspaceConnections(store, id))
    }
  }
  if (section === 'model-apis') {
    if (req.method === 'GET' && parts.length === 2) return send(res, store.modelApis())
    if (req.method === 'POST' && parts.length === 2) {
      const { apiKey, ...config } = modelApiSettingsSchema.extend({ provider: modelApiProviderSchema }).parse(await json(req))
      const initial = modelApiId(config.provider)
      const exists = store.modelApis().some(profile => profile.id === initial)
      return send(res, store.saveModelApi(config, apiKey, exists ? `api:${randomUUID()}` : initial), 201)
    }
    const profile = id && store.modelApis().find(item => item.id === id)
    if (req.method === 'POST' && action === 'health' && parts.length === 4) {
      if (!profile) throw new HttpError(404, '找不到厂商配置')
      if (!profile.hasApiKey) return send(res, { status: 'key', message: '请先保存 API Key', elapsedMs: 0 })
      let key: string
      try { key = store.modelApiKey(profile.id) }
      catch { return send(res, { status: 'key', message: '无法读取保存的密钥，请重新保存', elapsedMs: 0 }) }
      return send(res, await inspectModelApi(profile, key))
    }
    if (req.method === 'PUT' && id && parts.length === 3) {
      if (id.startsWith('api:') && !profile) throw new HttpError(404, '找不到厂商配置')
      const provider = profile ? profile.provider : modelApiProviderSchema.parse(id)
      const { apiKey, ...config } = modelApiSettingsSchema.parse(await json(req))
      return send(res, store.saveModelApi({ provider, ...config }, apiKey, profile ? profile.id : undefined))
    }
    if (req.method === 'DELETE' && id && parts.length === 3) {
      if (id.startsWith('api:') && !profile) throw new HttpError(404, '找不到厂商配置')
      return send(res, store.deleteModelApi(id))
    }
  }
  if (section === 'prompt-templates' && !requestId) {
    if (!id && req.method === 'GET') return send(res, promptTemplates)
    const project = z.string().min(1).max(100).nullable().parse(url.searchParams.get('projectId')) ?? undefined
    if (id && !action && req.method === 'GET') return send(res, promptTemplateDetail(store, id, project))
    if (id && !action && req.method === 'PUT') {
      const expected = z.string().min(1).max(100)
      const input = z.union([z.strictObject({ expected, body: z.string().max(promptTemplateLimit) }),
        z.strictObject({ expected, activate: z.string().min(1).max(100).nullable() })]).parse(await json(req))
      return send(res, savePromptTemplate(store, id, project, input))
    }
    if (id && action === 'suggest' && req.method === 'POST') {
      const { executorId, body, feedback, example } = z.object({ executorId: z.string().max(150).optional(),
        body: z.string().max(promptTemplateLimit), feedback: z.string().trim().min(1).max(2000),
        example: z.string().max(3000).optional() }).parse(await json(req))
      const definition = requirePromptTemplate(id)
      const version = promptTemplateDetail(store, 'optimize-template').effective
      const suggestion = await generateOptimization(configuredOptimizer(store, executorId),
        { body, feedback, example, variables: definition.variables, required: definition.required, contract: definition.contract },
        promptInstructions('optimize-template', version))
      const error = promptTemplateError(definition, suggestion)
      if (error) throw new HttpError(502, `优化建议未通过模板校验：${error}`)
      return send(res, { body: suggestion })
    }
  }
  if (section === 'prompt-optimizer' && parts.length === 2) {
    if (req.method === 'GET') return send(res, store.promptOptimizer())
    if (req.method === 'PUT') {
      return send(res, store.savePromptOptimizer(optimizerSettingsSchema.parse(await json(req))))
    }
    if (req.method === 'POST') {
      const input = optimizerInputSchema.parse(await json(req))
      const version = promptTemplateDetail(store, 'optimize-goal', input.projectId).effective
      return send(res, await optimizePrompt(configuredOptimizer(store, input.executorId), input, promptInstructions('optimize-goal', version)))
    }
  }
  if (section === 'project-experiences' && id && !requestId) {
    if (!action && req.method === 'GET') return send(res, listProjectExperiences(store, id))
    if (action === 'scan' && req.method === 'POST') {
      experienceProject(store, id, true)
      const { engineId, allowExternal } = z.object({ engineId: z.string().min(1).max(100), allowExternal: z.boolean().optional() }).parse(await json(req))
      const engine = store.getConfig('engines', engineId)
      if (!engine) throw new HttpError(404, '找不到选中的本机引擎')
      const { generate, external } = experienceGenerator(store, engine.id)
      if (external && !allowExternal) throw new HttpError(409, '请确认允许将裁剪后的任务记录发送给所选云端模型')
      return send(res, await scanProjectExperiences(store, id, generate, { external }))
    }
    if (action && req.method === 'PUT') return send(res, updateExperience(store, id, action, experienceUpdateSchema.parse(await json(req))))
  }
  if (section === 'experiences' && !action) {
    if (!id && req.method === 'GET') return send(res, listProjectExperiences(store))
    if (id === 'check-executor' && req.method === 'POST') {
      const { executorId } = z.object({ executorId: z.string().trim().min(1).max(100) }).parse(await json(req, 512))
      return send(res, await checkExperienceExecutor(store, executorId, deps.root))
    }
    if (id === 'scan' && req.method === 'POST' && deps.experienceLearning) {
      return send(res, await deps.experienceLearning.runNow(store))
    }
    if (id === 'pending-count' && req.method === 'GET') return send(res, { pending: pendingExperienceCount(store) })
    if (id === 'settings') {
      if (req.method === 'GET') return send(res, { settings: experienceSettings(store), scan: deps.experienceLearning?.status(store) ?? { running: false } })
      if (req.method === 'PUT') {
        const settings = await saveExperienceSettings(store, experienceSettingsSchema.parse(await json(req)), deps.root)
        deps.experienceLearning?.configurationChanged()
        return send(res, settings)
      }
    } else if (id && req.method === 'PUT') {
      return send(res, updateExperience(store, undefined, z.uuid().parse(id), experienceUpdateSchema.parse(await json(req))))
    } else if (id && req.method === 'DELETE') {
      const { revision } = experienceUpdateSchema.pick({ revision: true }).parse(await json(req, 256))
      return send(res, deleteExperience(store, z.uuid().parse(id), revision))
    }
  }
  if (req.method === 'GET' && section === 'directories' && parts.length === 2) {
    return send(res, await browseDirectories(deps.root, url.searchParams.get('path'), url.searchParams.get('files') === '1'))
  }
  if (req.method === 'POST' && section === 'directories' && id === 'dropped-path' && parts.length === 3) {
    const input = z.object({ name: z.string().min(1).max(255), size: z.number().int().nonnegative().optional(),
      currentDirectory: z.string().max(4096).optional(), projectRoot: z.string().max(4096).optional() }).parse(await json(req))
    return send(res, await findDroppedPath(input))
  }
  if (section === 'config' && id === 'plan-day-marks' && parts.length <= 4) {
    if (req.method === 'GET' && !action) return send(res, store.listConfig(id))
    if (req.method === 'PUT' && action) {
      const date = planDateSchema.parse(action)
      const config = configSchemas[id].parse(await json(req))
      if (config.marks.length) return send(res, store.saveConfig(id, config, date))
      store.deleteConfig(id, date)
      return send(res, { id: date, marks: [] })
    }
    throw new HttpError(404, '找不到请求的接口')
  }
  if (section === 'config' && (id === 'projects' || id === 'iterations') && action && requestId === 'agent-guide'
    && parts.length === 5 && req.method === 'PUT') {
    const guide = agentGuideWriteSchema.parse(await json(req))
    const owner = id === 'iterations' ? store.getConfig('iterations', action)?.projectId : action
    const project = owner && store.getConfig('projects', owner)
    if (!project) throw new HttpError(404, '找不到指引所属的项目')
    return send(res, store.saveAgentGuide(id, action, (await normalizeGuideFile(guide, project.directory)) ?? null))
  }
  if (section === 'config' && id && Object.hasOwn(configSchemas, id) && parts.length <= 4) {
    const kind = id as ConfigKind
    if (kind === 'iterations' && req.method === 'PATCH' && action) {
      const { action: transition } = z.object({ action: iterationActionSchema }).parse(await json(req))
      if (transition === 'archive' && workflow.hasIterationCleanup(action)) throw new HttpError(409, '迭代还有进行中的执行，请等待结束或停止后再归档')
      return send(res, store.changeIteration(action, transition))
    }
    if (kind === 'projects' && req.method === 'PATCH' && action) {
      const { action: transition } = z.object({ action: projectActionSchema }).parse(await json(req))
      if (transition === 'archive' && workflow.hasProjectCleanup(action)) throw new HttpError(409, '项目还有进行中的执行，请等待结束或停止后再归档')
      return send(res, store.changeProject(action, transition))
    }
    if (kind === 'plan-items' && req.method === 'GET' && !action) return send(res, store.listConfig(kind))
    if (kind === 'plan-items' && req.method === 'POST' && action === 'reorder') {
      const ids = z.array(z.string().min(1).max(100)).min(2).parse(await json(req))
      return send(res, store.reorderPlans(ids))
    }
    if (kind === 'plan-items' && req.method === 'PATCH' && action) {
      const body = object(await json(req))
      const item = store.getConfig(kind, action)
      if (!item) throw new HttpError(404, '计划项已删除')
      if (body.order !== undefined) {
        return send(res, store.setLegacyPlanOrder(action, z.number().int().nonnegative().parse(body.order)))
      }
      const patch = planDatePatchSchema.parse(body)
      const dates = planDatesSchema.parse({ ...item, ...patch })
      return send(res, store.saveConfig(kind, { ...item, ...dates }, action))
    }
    if (req.method === 'DELETE' && action) {
      if (kind === 'projects') {
        const confirmation = z.object({ name: z.string().min(1).max(150), archivedAt: z.iso.datetime() }).parse(await json(req, 2048))
        if (workflow.hasProjectCleanup(action)) throw new HttpError(409, '项目还有执行在收尾，请稍后再删除')
        store.deleteProject(action, confirmation)
        deps.experienceLearning?.configurationChanged()
        await deps.refreshWorkspaceMcp()
        return send(res, { ok: true })
      }
      if (kind === 'iterations' || kind === 'resources') {
        const item = store.getConfig(kind, action)
        if (item && store.getConfig('projects', item.projectId)?.archivedAt) throw new HttpError(409, '请先恢复归档项目')
      }
      store.deleteConfig(kind, action)
      return send(res, { ok: true })
    }
    if ((req.method === 'POST' && !action) || (req.method === 'PUT' && action)) {
      const body = await json(req)
      if (action && !store.getConfig(kind, action)) throw new HttpError(404, '配置已删除')
      if (kind === 'iterations') {
        const iteration = iterationWriteSchema.parse(body)
        const project = store.getConfig('projects', iteration.projectId)
        if (project && iteration.agentGuide?.path) iteration.agentGuide = await normalizeGuideFile(iteration.agentGuide, project.directory)
        return send(res, store.saveIteration(iteration, action), action ? 200 : 201)
      }
      if (kind === 'accounts') {
        const { password, ...account } = accountWriteSchema.parse(body)
        account.origin = accountOrigin(account)
        if (account.credentialSource === 'saved') {
          if (account.type !== 'basic') throw new HttpError(400, '保存密码适用于账号密码认证')
          account.secretEnv = ''
        } else if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(account.secretEnv)) throw new HttpError(400, '请输入有效的环境变量名称')
        return send(res, store.saveAccount(account, password, action), action ? 200 : 201)
      }
      const config = configSchemas[kind].parse(body)
      if (kind === 'projects') {
        const project = config as Config<'projects'>
        const existing = action ? store.getConfig('projects', action) : undefined
        if (existing?.archivedAt) throw new HttpError(409, '请先恢复归档项目')
        project.archivedAt = undefined
        if (!existing || existing.directory !== project.directory) await projectDirectory(project.directory)
        if (project.agentGuide?.path) project.agentGuide = await normalizeGuideFile(project.agentGuide, project.directory)
        if (action) {
          const current = requireActiveProject(store, action)
          if (project.agentGuide === undefined) project.agentGuide = current.agentGuide
        }
      }
      if (kind === 'resources') {
        const resource = config as Config<'resources'>
        const project = store.getConfig('projects', resource.projectId)
        if (!project) throw new HttpError(400, '请选择项目')
        if (project.archivedAt) throw new HttpError(409, '请先恢复归档项目')
        if (resource.iterationId) {
          const iteration = store.getConfig('iterations', resource.iterationId)
          if (iteration?.projectId !== resource.projectId) throw new HttpError(400, '请选择当前项目中的迭代')
          if (iteration.archivedAt) throw new HttpError(409, '请先恢复归档迭代')
        }
        if (resource.kind === 'url') {
          const url = webUrl(resource.value)
          if (resource.fetch && resource.accountId) {
            const account = store.getConfig('accounts', resource.accountId)
            if (!account || account.origin !== url.origin) throw new HttpError(400, '资源 URL 与所选账户来源不匹配')
          }
        }
        if (resource.kind === 'file' && isAbsolute(resource.value)) {
          const current = action && store.getConfig('resources', action)
          if (!current || current.value !== resource.value || current.projectId !== resource.projectId) {
            resource.value = (await localPath(resource.value, await projectDirectory(project.directory))).path
            const iteration = resource.iterationId ? store.getConfig('iterations', resource.iterationId) : undefined
            if (requireActiveProject(store, project.id).directory !== project.directory
              || (resource.iterationId && (iteration?.projectId !== project.id || iteration.archivedAt))) {
              throw new HttpError(409, '项目目录或迭代已变更，请重新选择文件')
            }
          }
        }
      }
      const previous = kind === 'projects' && action ? store.getConfig('projects', action) : undefined
      const autoMcp = kind === 'projects' && !action ? z.object({ autoMcp: z.boolean().optional() }).parse(body).autoMcp : undefined
      const saved = autoMcp === undefined ? store.saveConfig(kind, config, action) : store.transaction(() => {
        const value = store.saveConfig(kind, config, action)
        store.saveWorkspaceSettings(value.id, { ...store.workspaceSettings(value.id), autoMcp })
        return value
      })
      if (kind === 'projects' && previous?.directory !== (saved as Config<'projects'>).directory) await deps.refreshWorkspaceMcp()
      return send(res, saved, action ? 200 : 201)
    }
  }
  if (section === 'engines' && id && action === 'health' && req.method === 'GET') {
    const engine = store.getConfig('engines', id)
    if (!engine) throw new HttpError(404, '找不到这个引擎配置')
    const projectId = url.searchParams.get('projectId')
    const project = projectId ? store.getConfig('projects', projectId) : undefined
    if (projectId && !project) throw new HttpError(404, '找不到所选项目')
    const cwd = project ? await projectDirectory(project.directory) : deps.root
    return send(res, await inspectEngine(engine, cwd, store.listConfig('accounts').map(account => account.secretEnv), project?.id))
  }
  if (section === 'runs') {
    if (id && action && (req.method === 'PUT' || req.method === 'POST') &&
      !['archive', 'unarchive', 'preview-template'].includes(action)) workflow.requireActiveRun(id)
    if (id && !requestId && action === 'attention-resolution' && req.method === 'PUT') {
      const { itemId, revision, resolved } = z.object({ itemId: z.string().min(1).max(300),
        revision: z.number().int().nonnegative().safe(), resolved: z.boolean() }).parse(await json(req))
      return send(res, { revision: setTaskAttentionResolved(store, id, itemId, revision, resolved) })
    }
    if (id && !requestId && action === 'attention-stop' && req.method === 'POST') {
      const { revision } = z.object({ revision: z.number().int().nonnegative().safe() }).parse(await json(req))
      workflow.stopWaiting(id, revision)
      return send(res, { ok: true })
    }
    if (id && !requestId && action === 'experience-extraction') {
      if (req.method === 'GET') return send(res, { turns: experienceTurns(store, id), executorId: experienceSettings(store).executorId })
      if (req.method === 'POST') {
        const { executorId, turn, allowExternal } = z.object({ executorId: z.string().min(1).max(100),
          turn: experienceOriginSchema.shape.turn, allowExternal: z.boolean().optional() }).parse(await json(req))
        const { generate, external } = experienceGenerator(store, executorId)
        if (external && !allowExternal) throw new HttpError(409, '请确认允许将裁剪后的任务记录发送给所选云端模型')
        return send(res, await suggestExperience(store, id, turn, generate, external))
      }
      if (req.method === 'PUT') {
        const { texts, ...origin } = experienceOriginSchema.extend({ texts: z.array(experienceRuleSchema.shape.text).min(1).max(5) }).parse(await json(req))
        return send(res, submitExperiences(store, id, origin, texts))
      }
    }
    if (id && !requestId && action === 'experience-sources') {
      if (req.method === 'GET') return send(res, experienceSources(store, id).sources)
      if (req.method === 'POST') {
        const { seq, text } = z.object({ seq: z.number().int().positive().safe().optional(), text: experienceRuleSchema.shape.text }).parse(await json(req))
        return send(res, await draftFromSource(store, { runId: id, seq }, text))
      }
    }
    if (id && !requestId && action === 'experience-feedback') {
      const run = workflow.requireUnarchivedRun(id)
      if (req.method === 'GET') return send(res, feedbackForRun(store, id))
      if (req.method === 'PUT') {
        const { experienceId, revision, value } = z.object({ experienceId: z.uuid(), revision: z.number().int().positive().safe(),
          value: experienceFeedbackSchema }).parse(await json(req))
        return send(res, saveExperienceFeedback(store, run, experienceId, revision, value))
      }
    }
    if (req.method === 'GET' && !action) {
      const params = url.searchParams
      if (id === 'activity') return send(res, { active: store.hasActiveRuns() })
      if (id === 'attention') {
        const query = z.object({ projectId: z.string().min(1).max(100).optional(), iterationId: z.string().min(1).max(100).optional(),
          resolved: z.literal('1').optional() })
          .parse(Object.fromEntries(params))
        return send(res, taskAttention(store, { ...query, resolved: query.resolved === '1', iterationId: query.iterationId === 'unassigned' ? '' : query.iterationId }))
      }
      if (id === 'recent') {
        const query = z.object({ project: z.string().min(1).max(100), iteration: z.string().max(100).optional(),
          limit: z.coerce.number().int().min(1).max(30).default(5) }).parse(Object.fromEntries(params))
        return send(res, store.recentRuns(query.project, query.iteration, query.limit))
      }
      if (id === 'recent-groups') {
        if (params.has('scope')) {
          const query = z.object({ scope: z.literal('overview'), limit: z.coerce.number().int().min(1).max(5).default(3) })
            .parse(Object.fromEntries(params))
          return send(res, store.recentProjectTasks(query.limit))
        }
        const query = z.object({ projectId: z.string().min(1).max(100), iterationId: z.string().min(1).max(100).optional(),
          limit: z.coerce.number().int().min(1).max(30).default(5) }).parse(Object.fromEntries(params))
        return send(res, store.recentRunGroups(query.projectId, query.iterationId, query.limit))
      }
      if (id === 'page') {
        const query = z.object({ archived: z.enum(['0', '1']).default('0'), limit: z.coerce.number().int().min(1).max(50).default(20),
          projectId: z.string().min(1).max(100).optional(), iterationId: z.string().min(1).max(100).optional(),
          status: z.enum(Object.keys(statusLabels)).optional(), query: z.string().trim().max(200).optional(),
          cursor: z.string().regex(/^[01]\|\d{4}-\d{2}-\d{2}T[\d:.]+Z\|[a-z0-9-]{1,100}$/i).optional(),
        }).parse(Object.fromEntries(params))
        return send(res, store.runPage({ ...query, archived: query.archived === '1' }))
      }
    }
    if (req.method === 'GET' && !id) return send(res, workflow.store.summaries())
    if (req.method === 'POST' && id === 'launch-check' && !action) {
      return send(res, await workflow.checkNewLaunch({ ...launchCheckSchema.parse(await json(req)), brief: '' }))
    }
    if (req.method === 'POST' && id && action === 'launch-check' && !requestId) return send(res, await workflow.checkSavedLaunch(id))
    if (req.method === 'POST' && !id) return send(res, publicRun(await workflow.dispatch(dispatchSchema.parse(await json(req, taskRequestLimit)))), 201)
    if (id && action === 'images' && requestId && parts.length === 5 && req.method === 'GET') {
      workflow.requireUnarchivedRun(id)
      const { mimeType, bytes } = store.goalImage(id, requestId)
      res.writeHead(200, { 'Content-Type': mimeType, 'Cache-Control': 'no-store' })
      return res.end(bytes)
    }
    if (id && req.method === 'GET' && action === 'events') return events(req, res, id, url, { workflow, store, eventStreams })
    if (id && req.method === 'GET' && action === 'file-preview' && parts.length === 4) {
      const run = workflow.requireUnarchivedRun(id)
      const query = z.object({ stage: z.coerce.number().int().nonnegative(), attempt: z.coerce.number().int().positive(),
        path: z.string().min(1).max(32767) }).parse(Object.fromEntries(url.searchParams))
      const attempt = run.attempts[query.stage]?.find(item => item.number === query.attempt)
      const files = attempt?.fileChanges?.files ?? attempt?.acceptance?.files?.map(path => ({ path }))
      if (!files?.some(file => file.path === query.path)) throw new HttpError(404, '本次尝试没有记录该文件')
      return send(res, store.filePreview(id, query.stage, query.attempt, query.path))
    }
    if (id && req.method === 'GET' && action === 'conversation') {
      const run = workflow.requireUnarchivedRun(id)
      const value = conversation(store, id, url.searchParams.get('compact') === '1')
      if (value && run.reviewItems?.length) value.reviewFollowups = Object.fromEntries(
        attentionContinuations(store, run.id).reverse().flatMap(child =>
          child.continuation?.reviewItemId ? [[child.continuation.reviewItemId, child.id]] : []),
      )
      return send(res, value)
    }
    if (id && req.method === 'GET' && action === 'conversation-turn' && parts.length === 4) {
      const run = workflow.requireUnarchivedRun(id)
      const turn = conversationTurns(store, run).find(turn => turn.id === url.searchParams.get('turn'))
      if (!turn) throw new HttpError(404, '找不到该轮会话')
      return send(res, turn)
    }
    if (id && req.method === 'GET' && action === 'related') {
      return send(res, store.relatedRuns(id))
    }
    if (id && req.method === 'GET' && action === 'delivery') {
      workflow.requireUnarchivedRun(id)
      return send(res, store.taskDelivery(id) ?? null)
    }
    if (id && req.method === 'GET' && action === 'context-difference') return send(res, workflow.contextDifference(id))
    if (id && req.method === 'GET' && action === 'session-context-usage' && parts.length === 4) {
      return send(res, sessionContextUsage(store, workflow.requireUnarchivedRun(id)))
    }
    if (id && req.method === 'GET' && action === 'desktop-prompt') {
      const stage = z.coerce.number().int().min(0).parse(url.searchParams.get('stage') ?? 0)
      return send(res, await workflow.desktopPrompt(id, stage))
    }
    if (id && req.method === 'POST' && action === 'preview-template' && !requestId) {
      const { stage, attempt, templateId, body } = z.object({ stage: z.number().int().nonnegative(),
        attempt: z.number().int().positive(), templateId: z.string().min(1).max(100),
        body: z.string().max(promptTemplateLimit) }).parse(await json(req))
      return send(res, await workflow.previewTemplate(id, stage, attempt, templateId, body))
    }
    if (id && req.method === 'GET' && action === 'handoff') {
      return send(res, await workflow.handoffExport(id, url.searchParams.get('includeSensitive') === 'true'))
    }
    if (id && req.method === 'PUT' && !action) return send(res, await workflow.update(id, dispatchSchema.parse(await json(req, taskRequestLimit))))
    if (id && !requestId && (action === 'prompt' || action === 'optimize-prompt')) {
      const stage = z.coerce.number().int().min(0).parse(url.searchParams.get('stage') ?? 0)
      if (req.method === 'GET' && action === 'prompt') return send(res, await workflow.previewPrompt(id, stage))
      if (req.method === 'PUT' && action === 'prompt') {
        const { text, revision } = agentPromptWriteSchema.parse(await json(req))
        return send(res, workflow.updatePrompt(id, stage, text, revision))
      }
      if (req.method === 'POST' && action === 'optimize-prompt') {
        const input = agentPromptOptimizerSchema.parse(await json(req))
        const { run } = workflow.requirePromptStage(id, stage)
        const version = promptTemplateDetail(store, 'optimize-agent', run.project.id).effective
        const result = await optimizeAgentPrompt(configuredOptimizer(store, input.executorId), input.text, promptInstructions('optimize-agent', version))
        if (workflow.requirePromptStage(id, stage).run.revision !== run.revision) throw new HttpError(409, '任务已变更，请重新查看提示词')
        return send(res, result)
      }
    }
    if (id && req.method === 'GET' && action === 'context') {
      const stage = z.coerce.number().int().min(0).parse(url.searchParams.get('stage') ?? 0)
      const page = z.coerce.number().int().min(1).parse(url.searchParams.get('page') ?? 1)
      return send(res, await workflow.readContext(id, stage, requestId, undefined, undefined, page))
    }
    if (id && req.method === 'GET' && !action) {
      const compact = url.searchParams.get('view') === '1'
      const record = publicRun(workflow.requireRun(id), compact)
      return send(res, compact ? { record, cursor: store.eventCursor(id) } : record)
    }
    if (req.method === 'DELETE' && !action && parts.length <= 3) {
      const confirmation = z.object({ archivedAt: z.iso.datetime() })
      const selection = id
        ? [{ id, ...confirmation.parse(await json(req, 2048)) }]
        : z.object({ runs: z.array(confirmation.extend({ id: z.string().min(1).max(100) })).min(1) }).parse(await json(req)).runs
      workflow.deleteArchivedConversations(selection)
      return send(res, { ok: true })
    }
    if (id && action === 'review' && requestId && parts.length === 5 && req.method === 'POST') {
      workflow.review(id, requestId, taskReviewSchema.parse(await json(req, taskRequestLimit)))
      return send(res, publicRun(workflow.requireRun(id)))
    }
    if (id && req.method === 'POST' && action) {
      const body = object(await json(req))
      if (action === 'archive') workflow.requireUnarchivedRun(id)
      if (action === 'advance') workflow.advance(id)
      else if (action === 'start') await workflow.start(id, z.number().int().nonnegative().optional().parse(body.revision))
      else if (action === 'stop') workflow.stop(id)
      else if (action === 'reset-session-wait') workflow.resetSessionWait(id, z.uuid().parse(body.requestId))
      else if (action === 'retry') await workflow.retry(id, body.refreshResources !== false, z.literal('handoff').optional().parse(body.mode),
        body.refreshPromptTemplates === true, z.object({ id: z.string().min(1).max(100), body: z.string().max(promptTemplateLimit),
          revision: z.number().int().nonnegative(), attempt: z.number().int().positive() }).optional().parse(body.promptTrial))
      else if (action === 'rename') workflow.rename(id, runTitleSchema.parse(body).title)
      else if (action === 'archive' || action === 'unarchive') workflow.setArchived(id, action === 'archive')
      else if (action === 'approval') workflow.updateApproval(id, z.enum(approvalModes).optional().parse(body.mode))
      else if (action === 'revoke-followup') workflow.revokeFollowup(id, z.uuid().parse(body.id))
      else if (action === 'followup') {
        const { text, target, delivery } = runFollowupSchema.parse(body)
        await workflow.followup(id, text, target, delivery)
      }
      else if (action === 'interactions' && requestId) workflow.answer(id, requestId, body)
      else throw new HttpError(404, '找不到操作')
      return send(res, publicRun(workflow.requireRun(id)))
    }
  }
  throw new HttpError(404, '找不到请求的接口')
}
