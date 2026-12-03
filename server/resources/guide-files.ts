import { realpath, stat } from 'node:fs/promises'
import { extname, relative, resolve } from 'node:path'
import { agentGuides } from '../../shared/agent-guides.ts'
import type { GuideScope } from '../../shared/agent-guides.ts'
import type { Project, Resource } from '../../shared/contracts.ts'
import { HttpError } from '../errors.ts'
import { projectDirectory, withinDirectory } from './index.ts'

export async function resolveGuideFile(directory: string, path: string) {
  const root = await projectDirectory(directory)
  const target = await realpath(resolve(root, path)).catch(() => undefined)
  if (!target || !withinDirectory(root, target) || !/^(\.md|\.markdown|\.mdx|\.txt)$/i.test(extname(target))) {
    throw new HttpError(400, '请选择工作区内的 Markdown 或文本文件')
  }
  const info = await stat(target).catch(() => undefined)
  if (!info?.isFile()) throw new HttpError(400, 'Agent 指引文件不存在或无法访问')
  return { path: relative(root, target).replaceAll('\\', '/'), target, version: `${info.size}:${info.mtimeMs}:${info.ctimeMs}` }
}

export async function normalizeGuideFile(guide: Project['agentGuide'], directory: string) {
  return guide?.path ? { ...guide, path: (await resolveGuideFile(directory, guide.path)).path } : guide
}

export async function resolveGuideScope<T extends GuideScope>(scope: T, directory: string, restrictedFiles: Resource[] = []) {
  const guides = agentGuides(scope).filter(guide => guide.path)
  const warnings: string[] = []
  const versions = new Map<string, string>()
  if (!guides.length) return { scope, warnings, versions }
  const restricted = await Promise.all(restrictedFiles.filter(resource => resource.kind === 'file').map(async resource => {
    const path = resolve(directory, resource.value)
    return realpath(path).catch(() => path)
  }))
  const resolved = { ...scope, project: { ...scope.project }, iteration: scope.iteration && { ...scope.iteration } }
  for (const guide of guides) {
    if (!guide.path) continue
    const owner = resolved[guide.level]!
    const file = await resolveGuideFile(directory, guide.path).catch(() => undefined)
    if (!file || restricted.some(path => withinDirectory(path, file.target))) {
      owner.agentGuide = undefined
      warnings.push(`${guide.label}的文件当前不可读取，已按常规使用有关要素。`)
    } else {
      owner.agentGuide = { path: file.path, mode: guide.mode, share: guide.share }
      versions.set(guide.id, file.version)
    }
  }
  return { scope: resolved, warnings, versions }
}
