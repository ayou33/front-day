import { execFile } from 'node:child_process'
import { stat } from 'node:fs/promises'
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
