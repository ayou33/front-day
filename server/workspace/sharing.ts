import { randomBytes, timingSafeEqual } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import type { Iteration } from '../../shared/contracts.ts'
import type { WorkspaceOption, WorkspaceSharing } from '../../shared/workspaces.ts'
import { HttpError } from '../errors.ts'
import { projectDirectory } from '../resources/index.ts'
import type { Store } from '../storage/index.ts'
import { resolveWorkspace, workspaceDirectories } from './directories.ts'
import { digest, samePath } from './util.ts'

export type WorkspaceSettings = { directory?: string; iterations: Record<string, string | null>; tokenHashes: string[]; autoMcp?: boolean }

export function projectFor(store: Store, projectId: string) {
  const project = store.getConfig('projects', projectId)
  if (!project) throw new HttpError(404, '找不到项目')
  return project
}

export function requireActiveProject(store: Store, projectId: string) {
  const project = projectFor(store, projectId)
  if (project.archivedAt) throw new HttpError(409, '请先恢复归档项目')
  return project
}

export function projectIterations(store: Store, projectId: string) {
  return store.listConfig('iterations').filter(iteration => iteration.projectId === projectId && !iteration.archivedAt)
}

export function workspaceOption(settings: WorkspaceSettings, directory: string, iterations: Iteration[]): WorkspaceOption {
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
  const hook = fileURLToPath(new URL('../cursor-workspace-hook.ts', import.meta.url))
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
