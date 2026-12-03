import { isAbsolute, resolve } from 'node:path'
import type { Resource } from '../../shared/contracts.ts'
import { agentGuides, resourceUse, sharedGuideScope } from '../../shared/agent-guides.ts'
import type { GuideScope } from '../../shared/agent-guides.ts'
import { taskElements } from '../../shared/context.ts'
import { resolveGuideScope } from '../resources/guide-files.ts'
import { excerpt, projectEntries } from '../run/continuation-context.ts'
import { HttpError } from '../errors.ts'
import { resolveResource, webUrl, withinDirectory } from '../resources/index.ts'
import type { Store } from '../storage/index.ts'
import { urlDocumentPage } from '../resources/url-document.ts'
import { resolveWorkspace } from './directories.ts'
import { projectFor, projectIterations, workspaceOption } from './sharing.ts'
import { digest } from './util.ts'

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
