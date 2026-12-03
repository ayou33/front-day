import { execFile } from 'node:child_process'
import { readFile, realpath, stat } from 'node:fs/promises'
import { dirname, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { Project } from '../../shared/contracts.ts'
import { HttpError } from '../errors.ts'
import { projectDirectory, withinDirectory } from '../resources/index.ts'
import { samePath } from './util.ts'

const execGit = promisify(execFile)

async function git(directory: string, ...args: string[]) {
  return execGit('git', args, { cwd: directory, windowsHide: true, timeout: 2500, maxBuffer: 512_000 })
    .then(({ stdout }) => stdout).catch(() => '')
}

export type WorktreeCache = Map<string, { stamp: string; expires: number; list: string }>
type WorktreeScan = { cache: WorktreeCache; pending: Map<string, Promise<string>>; background: boolean }

async function listWorktrees(primary: string, root: string, markerIsFile: boolean, scan: WorktreeScan) {
  try {
    const marker = resolve(root, '.git')
    const gitFile = markerIsFile ? /^gitdir: (.+)$/m.exec(await readFile(marker, 'utf8'))?.[1].trim() : undefined
    if (markerIsFile && !gitFile) return git(primary, 'worktree', 'list', '--porcelain', '-z')
    const gitDir = gitFile ? resolve(root, gitFile) : marker
    const commonDir = await readFile(resolve(gitDir, 'commondir'), 'utf8').catch(() => '')
    const common = await realpath(resolve(gitDir, commonDir.trim()))
    const existing = scan.pending.get(common)
    if (existing) return existing
    const read = (async () => {
      const metadata = await stat(resolve(common, 'worktrees'), { bigint: true }).catch(() => undefined)
      const stamp = metadata ? `${metadata.ino}:${metadata.mtimeNs}:${metadata.ctimeNs}` : ''
      const cached = scan.cache.get(common)
      if (scan.background && cached?.stamp === stamp && cached.expires > Date.now()) return cached.list
      const list = await git(primary, 'worktree', 'list', '--porcelain', '-z')
      if (list) scan.cache.set(common, { stamp, list, expires: Date.now() + 30_000 })
      return list
    })()
    scan.pending.set(common, read)
    return read
  } catch { return git(primary, 'worktree', 'list', '--porcelain', '-z') }
}

export async function workspaceDirectories(project: Project, scan?: WorktreeScan) {
  const primary = await projectDirectory(project.directory)
  let gitRoot = primary
  let markerIsFile = false
  for (;;) {
    const marker = await stat(resolve(gitRoot, '.git')).catch(() => undefined)
    if (marker?.isDirectory() || marker?.isFile()) { markerIsFile = marker.isFile(); break }
    const parent = dirname(gitRoot)
    if (parent === gitRoot) return [primary]
    gitRoot = parent
  }
  const prefix = relative(gitRoot, primary)
  const list = await (scan ? listWorktrees(primary, gitRoot, markerIsFile, scan) : git(primary, 'worktree', 'list', '--porcelain', '-z'))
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
