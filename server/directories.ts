import { execFile } from 'node:child_process'
import { readdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, parse, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { DirectoryBrowser, DirectoryEntry, DirectoryShortcuts } from '../shared/contracts.ts'
import { HttpError } from './errors.ts'
import { projectDirectory } from './resources/index.ts'

async function isDirectory(path: string) {
  return (await stat(path).catch(() => undefined))?.isDirectory() ?? false
}

const exec = promisify(execFile)
let shortcutPaths: Promise<DirectoryShortcuts> | undefined

async function configuredShortcuts(): Promise<DirectoryShortcuts> {
  const options = { timeout: 2000, windowsHide: true, encoding: 'utf8' } as const
  if (process.platform === 'win32') {
    const script = String.raw`[Console]::OutputEncoding = [Text.Encoding]::UTF8
$folders = Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders'
@{ desktop = $folders.Desktop; downloads = $folders.'{374DE290-123F-4565-9164-39C4925E467B}' } | ConvertTo-Json -Compress`
    try {
      const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], options)
      return JSON.parse(stdout) as DirectoryShortcuts
    } catch { return {} }
  }
  if (process.platform === 'linux') {
    const [downloads, desktop] = await Promise.all(['DOWNLOAD', 'DESKTOP'].map(async name => {
      const result = await exec('xdg-user-dir', [name], options).catch(() => undefined)
      return result?.stdout.trim()
    }))
    return { downloads, desktop }
  }
  return {}
}

async function availableShortcuts(): Promise<DirectoryShortcuts> {
  const configured = await (shortcutPaths ??= configuredShortcuts())
  const home = homedir()
  const folders = { downloads: 'Downloads', desktop: 'Desktop' } as const
  const entries = await Promise.all((['downloads', 'desktop'] as const).map(async key => {
    const custom = configured[key]
    const path = custom && custom !== home && isAbsolute(custom) ? custom : join(home, folders[key])
    return [key, await isDirectory(path) ? path : undefined] as const
  }))
  return Object.fromEntries(entries)
}

export async function findDroppedPath({ name, size, currentDirectory, projectRoot }: {
  name: string; size?: number; currentDirectory?: string; projectRoot?: string
}): Promise<DirectoryEntry[]> {
  if (!name || ['.', '..'].includes(name.trim()) || /[\\/:\0]/.test(name)) throw new HttpError(400, '无效的文件或文件夹名称')
  const { downloads, desktop } = await availableShortcuts()
  const maxDirectories = 800
  const maxMatches = 24
  const pending: string[] = []
  const queued = new Set<string>()
  const matches: DirectoryEntry[] = []

  function enqueue(directory?: string) {
    if (!directory || !isAbsolute(directory) || pending.length >= maxDirectories) return
    const path = resolve(directory)
    const key = process.platform === 'win32' ? path.toLowerCase() : path
    if (queued.has(key)) return
    queued.add(key)
    pending.push(path)
  }

  for (const root of [currentDirectory, projectRoot, desktop, downloads]) enqueue(root)
  // Check shallower locations first and avoid revisiting overlapping search roots.
  for (const directory of pending) {
    const path = join(directory, name)
    const info = await stat(path).catch(() => undefined)
    if (size === undefined && info?.isDirectory()) matches.push({ name, path, kind: 'directory' })
    if (info?.isFile() && info.size === size) matches.push({ name, path, kind: 'file' })
    if (matches.length >= maxMatches) break
    if (parse(directory).root === directory || pending.length >= maxDirectories) continue
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name !== '.git' && entry.name !== 'node_modules') enqueue(join(directory, entry.name))
    }
  }
  return matches
}

async function locations(workspace: string) {
  const roots = process.platform === 'win32'
    ? Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ', drive => `${drive}:\\`)
    : [parse(workspace).root]
  const candidates: DirectoryEntry[] = [
    { name: '项目所在位置', path: resolve(workspace, '..'), kind: 'directory' },
    { name: '用户目录', path: homedir(), kind: 'directory' },
    ...roots.map(path => ({ name: path, path, kind: 'directory' as const })),
  ]
  const available = await Promise.all(candidates.map(async entry => await isDirectory(entry.path) ? entry : null))
  return available.filter((entry): entry is DirectoryEntry => entry !== null)
}

export async function browseDirectories(workspace: string, requested: string | null, includeFiles = false): Promise<DirectoryBrowser> {
  const shortcuts = availableShortcuts()
  if (requested === null) return { kind: 'locations', entries: await locations(workspace), shortcuts: await shortcuts }
  let selectedFile: string | undefined
  if (includeFiles && isAbsolute(requested) && (await stat(requested).catch(() => undefined))?.isFile()) {
    selectedFile = await realpath(requested).catch(() => undefined)
  }
  const path = await projectDirectory(selectedFile ? dirname(selectedFile) : requested)
  const entries = await readdir(path, { withFileTypes: true }).catch(() => {
    throw new HttpError(400, `无法浏览该目录 · ${path}`)
  })
  const children = await Promise.all(entries.map(async (entry): Promise<DirectoryEntry | null> => {
    const child = join(path, entry.name)
    const destination = entry.isSymbolicLink() ? await stat(child).catch(() => undefined) : entry
    if (destination?.isDirectory()) return { name: entry.name, path: child, kind: 'directory' }
    if (includeFiles && destination?.isFile()) return { name: entry.name, path: child, kind: 'file' }
    return null
  }))
  const parent = dirname(path)
  return { kind: 'directory', path, parent: parent === path ? null : parent, selectedFile, shortcuts: await shortcuts,
    entries: children.filter((entry): entry is DirectoryEntry => entry !== null)
      .sort((a, b) => Number(a.kind === 'file') - Number(b.kind === 'file') || a.name.localeCompare(b.name, 'zh-CN', { numeric: true })) }
}
