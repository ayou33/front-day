import { execFile } from 'node:child_process'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { Iteration, Project, Resource } from '../shared/contracts.ts'
import { agentGuides, resourceUse, sharedGuideScope } from '../shared/agent-guides.ts'
import type { GuideScope } from '../shared/agent-guides.ts'
import { taskElements } from '../shared/context.ts'
import type { WorkspaceOption, WorkspaceSharing } from '../shared/workspaces.ts'
import { excerpt, projectEntries } from './continuations.ts'
import { HttpError } from './errors.ts'
import { projectDirectory, resolveResource, webUrl, withinDirectory } from './resources.ts'
import { urlDocumentPage } from './url-document.ts'
import type { Store } from './storage.ts'
import { resolveGuideScope } from './agent-guide-files.ts'

export type WorkspaceSettings = { directory?: string; iterations: Record<string, string | null>; tokenHashes: string[]; autoMcp?: boolean }

const execGit = promisify(execFile)
const samePath = (left: string, right: string) => relative(left, right) === ''
const digest = (value: string) => createHash('sha256').update(value).digest('hex')

async function git(directory: string, ...args: string[]) {
  return execGit('git', args, { cwd: directory, windowsHide: true, timeout: 2500, maxBuffer: 512_000 })
    .then(({ stdout }) => stdout).catch(() => '')
}

export async function workspaceDirectories(project: Project) {
  const primary = await projectDirectory(project.directory)
  let gitRoot = primary
  for (;;) {
    const marker = await stat(resolve(gitRoot, '.git')).catch(() => undefined)
    if (marker?.isDirectory() || marker?.isFile()) break
    const parent = dirname(gitRoot)
    if (parent === gitRoot) return [primary]
    gitRoot = parent
  }
  const prefix = relative(gitRoot, primary)
  const list = await git(primary, 'worktree', 'list', '--porcelain', '-z')
  if (!list) return [primary]
  const roots = list.split('\0').filter(line => line.startsWith('worktree ')).map(line => line.slice(9))
  const found = await Promise.all(roots.map(async root => {
    try {
      const base = await projectDirectory(root)
      const directory = await projectDirectory(resolve(base, prefix))
      return withinDirectory(base, directory) ? directory : undefined
    } catch { return undefined }
  }))
  return found.reduce<string[]>((directories, directory) => {
    if (directory && !directories.some(path => samePath(path, directory))) directories.push(directory)
    return directories
  }, [primary])
}

export async function resolveWorkspace(project: Project, requested?: string, allowSubdirectory = false) {
  const directory = await projectDirectory(requested ?? project.directory)
  const primary = await projectDirectory(project.directory)
  if (samePath(primary, directory)) return primary
  const workspaces = await workspaceDirectories(project)
  const match = workspaces.filter(workspace => allowSubdirectory ? withinDirectory(workspace, directory) : samePath(workspace, directory))
    .sort((left, right) => right.length - left.length)[0]
  if (!match) throw new HttpError(400, '该目录不属于此项目的工作区')
  return match
}

function projectFor(store: Store, projectId: string) {
  const project = store.getConfig('projects', projectId)
  if (!project) throw new HttpError(404, '找不到项目')
  return project
}

function requireActiveProject(store: Store, projectId: string) {
  const project = projectFor(store, projectId)
  if (project.archivedAt) throw new HttpError(409, '请先恢复归档项目')
  return project
}

function projectIterations(store: Store, projectId: string) {
  return store.listConfig('iterations').filter(iteration => iteration.projectId === projectId && !iteration.archivedAt)
}

function workspaceOption(settings: WorkspaceSettings, directory: string, iterations: Iteration[]): WorkspaceOption {
  const key = Object.keys(settings.iterations).find(path => samePath(path, directory))
  const configuredIterationId = key === undefined ? undefined : settings.iterations[key]
  const iteration = configuredIterationId === undefined ? iterations.find(item => item.active)
    : iterations.find(item => item.id === configuredIterationId)
  return { directory, configuredIterationId, iterationId: iteration?.id }
}

export async function workspaceSharing(store: Store, projectId: string): Promise<WorkspaceSharing> {
  const project = projectFor(store, projectId)
  const directories = await workspaceDirectories(project)
  const settings = store.workspaceSettings(projectId)
  const iterations = projectIterations(store, projectId)
  const preferred = settings.directory
  return {
    directory: (preferred && directories.find(directory => samePath(directory, preferred))) || directories[0],
    enabled: settings.tokenHashes.length > 0 || preferred !== undefined,
    mcpEnabled: settings.tokenHashes.length > 0,
    workspaces: directories.map(directory => workspaceOption(settings, directory, iterations)),
  }
}

export function workspaceIteration(store: Store, projectId: string, directory: string) {
  return workspaceOption(store.workspaceSettings(projectId), directory, projectIterations(store, projectId)).iterationId
}

export async function defaultWorkspace(store: Store, projectId: string) {
  const project = projectFor(store, projectId)
  const settings = store.workspaceSettings(projectId)
  if (!settings.directory && !settings.tokenHashes.length) {
    return { iterationId: workspaceIteration(store, projectId, project.directory) }
  }
  const directory = await resolveWorkspace(project, settings.directory).catch(error => {
    if (!(error instanceof HttpError) || error.status !== 400) throw error
    return projectDirectory(project.directory)
  })
  const iterationId = workspaceIteration(store, projectId, directory)
  return { directory, iterationId }
}

export async function saveWorkspaceSharing(store: Store, projectId: string, requested: string, iterationId?: string | null) {
  const project = requireActiveProject(store, projectId)
  const directory = await resolveWorkspace(project, requested)
  if (projectFor(store, projectId).directory !== project.directory) throw new HttpError(409, '项目目录已变更，请重新选择工作区')
  if (iterationId) {
    const iteration = store.getConfig('iterations', iterationId)
    if (iteration?.projectId !== projectId) throw new HttpError(400, '请选择当前项目中的迭代')
    if (iteration.archivedAt) throw new HttpError(409, '请先恢复归档迭代')
  }
  const settings = store.workspaceSettings(projectId)
  for (const path of Object.keys(settings.iterations)) if (samePath(path, directory)) delete settings.iterations[path]
  if (iterationId !== undefined) settings.iterations[directory] = iterationId
  store.saveWorkspaceSettings(projectId, { ...settings, directory })
  return workspaceSharing(store, projectId)
}

export async function createWorkspaceConnection(store: Store, projectId: string, requested: string, origin: string) {
  const project = requireActiveProject(store, projectId)
  const directory = await resolveWorkspace(project, requested)
  if (projectFor(store, projectId).directory !== project.directory) throw new HttpError(409, '项目目录已变更，请重新选择工作区')
  const token = randomBytes(32).toString('base64url')
  const settings = store.workspaceSettings(projectId)
  store.saveWorkspaceSettings(projectId, { ...settings, tokenHashes: [...settings.tokenHashes, digest(token)] })
  const url = new URL(`/mcp/${encodeURIComponent(projectId)}`, origin)
  url.searchParams.set('workspace', directory)
  const hook = fileURLToPath(new URL('./cursor-workspace-hook.ts', import.meta.url))
  return {
    config: { mcpServers: { [`front-day-${projectId}`]: { url: url.href, headers: { Authorization: `Bearer ${token}` } } } },
    cursorHooks: { version: 1, hooks: { sessionStart: [{ command: `"${process.execPath}" "${hook}" "${projectId}"` }] } },
  }
}

export function workspaceAuthorized(store: Store, projectId: string, authorization?: string) {
  if (!authorization || !/^Bearer [A-Za-z0-9_-]{43}$/.test(authorization)) return false
  const hash = Buffer.from(digest(authorization.slice(7)), 'hex')
  return store.workspaceSettings(projectId).tokenHashes.some(token => timingSafeEqual(hash, Buffer.from(token, 'hex')))
}

export function revokeWorkspaceConnections(store: Store, projectId: string) {
  requireActiveProject(store, projectId)
  const settings = store.workspaceSettings(projectId)
  store.saveWorkspaceSettings(projectId, { ...settings, tokenHashes: [] })
  return { revoked: true }
}

export function workspaceGuideScope<T extends GuideScope>(scope: T, resources: Resource[], current?: GuideScope) {
  return sharedGuideScope(scope, resources, resource => resource.apiShare === 'excluded', current)
}

function elementIndex(resource: Resource, scope: GuideScope) {
  return {
    id: resource.id, name: resource.name, category: resource.category, kind: resource.kind,
    scope: resource.iterationId ? 'iteration' : 'project',
    sensitive: resource.apiShare === 'excluded', requiresAccess: resource.kind === 'url' && !!resource.accountId,
    defaultUse: resource.apiShare === 'excluded' ? 'restricted' : resourceUse(resource, scope, { allResources: true, resourceIds: [] }, {}),
  }
}

export async function workspaceContext(store: Store, projectId: string, requested?: string) {
  const original = projectFor(store, projectId)
  const directory = await resolveWorkspace(original, requested, true)
  const project = projectFor(store, projectId)
  if (project.directory !== original.directory) throw new HttpError(409, '项目目录已变更，请重新读取上下文')
  const iterations = projectIterations(store, projectId)
  const option = workspaceOption(store.workspaceSettings(projectId), directory, iterations)
  const iteration = iterations.find(item => item.id === option.iterationId)
  const resources = taskElements(store.listConfig('resources'), projectId, iteration?.id)
  const guides = await resolveGuideScope(workspaceGuideScope({ project, iteration }, resources), directory,
    resources.filter(item => item.apiShare === 'excluded'))
  const guideScope = guides.scope
  const background = projectEntries({ project, iteration }).filter(item => item.id !== 'project:name' && item.id !== 'iteration:name')
  return { directory, project, iteration, option, iterations, resources, background, guideScope, guides }
}

type Context = Awaited<ReturnType<typeof workspaceContext>>

export function workspaceOverview(context: Context) {
  const { directory, project, iteration, option, iterations, resources, background } = context
  const guides = agentGuides(context.guideScope).map(({ share, ...guide }) => guide)
  return {
    workspace: directory,
    project: { id: project.id, name: project.name },
    iteration: iteration && { id: iteration.id, name: iteration.name },
    iterationChoices: !iteration && option.configuredIterationId !== null ? iterations.map(({ id, name }) => ({ id, name })) : [],
    agentGuides: guides,
    ...(context.guides.warnings.length ? { guideWarnings: context.guides.warnings } : {}),
    background: background.map(({ id, label, value }) => ({ id, label, text: excerpt(value, 1200), truncated: value.trim().length > 1200 })),
    elements: resources.map(resource => elementIndex(resource, context.guideScope)),
    revision: digest(JSON.stringify([directory, project.id, project.name, iteration?.id, iteration?.name, background, guides, [...context.guides.versions],
      resources.map(item => item.apiShare === 'excluded' ? elementIndex(item, context.guideScope) : item)])),
  }
}

export async function readWorkspaceElement(context: Context, id: string, signal: AbortSignal, page?: number) {
  const guide = agentGuides(context.guideScope).find(item => item.id === id)
  if (guide) return { id, name: guide.label, mode: guide.mode,
    ...(guide.path ? { status: 'reference', path: guide.path, content: undefined } : { content: guide.text }) }
  const note = context.background.find(item => item.id === id)
  if (note) return { id: note.id, name: note.label, content: note.value }
  const resource = context.resources.find(item => item.id === id)
  if (!resource) throw new HttpError(404, '当前工作区范围内没有该要素')
  const entry = elementIndex(resource, context.guideScope)
  if (entry.sensitive) return { ...entry, status: 'restricted' }
  if (resource.kind === 'file') {
    const path = resource.value.replaceAll('\\', '/')
    const external = isAbsolute(resource.value) || /^[a-z]:\/|^\/\//i.test(path) || !withinDirectory(context.directory, resolve(context.directory, path))
    return { ...entry, status: 'reference', path, external, note: resource.prompt }
  }
  if (resource.kind === 'url' && (resource.accountId || !resource.fetch)) {
    return { ...entry, status: 'reference', url: webUrl(resource.value).href, note: resource.prompt }
  }
  const resolved = await resolveResource(resource, [], context.directory, signal, () => '')
  if (resolved.readError) return { ...entry, status: 'reference', url: resolved.content, note: resource.prompt, readError: resolved.readError }
  if (resource.kind === 'url') return { ...entry, status: 'available', ...resolved, ...urlDocumentPage(resolved.content, page) }
  return { ...entry, status: 'available', ...resolved }
}
