import { randomBytes, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { applyEdits, modify, parse } from 'jsonc-parser'
import type { JSONPath, ParseError } from 'jsonc-parser'
import type { WorkspaceMcpSetup } from '../../shared/workspaces.ts'
import { legacyWorkspaceMcpMarker, workspaceMcpMarker } from '../../shared/workspaces.ts'
import { errorMessage, HttpError } from '../errors.ts'
import { localMcpAuthorized } from '../local-workspace-mcp.ts'
import { projectDirectory, withinDirectory } from '../resources/index.ts'
import type { Store } from '../storage/index.ts'
import { workspaceDirectories } from './directories.ts'
import type { WorktreeCache } from './directories.ts'
import { samePath } from './util.ts'

const stdio = fileURLToPath(new URL('../workspace-stdio.ts', import.meta.url))
const hook = fileURLToPath(new URL('../cursor-workspace-hook.ts', import.meta.url))
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

function atomicWrite(path: string, text: string, mode = 0o600) {
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, text, { flag: 'wx', mode })
    renameSync(temporary, path)
  } finally { rmSync(temporary, { force: true }) }
}

function currentFile(path: string) {
  const stats = lstatSync(path, { throwIfNoEntry: false })
  if (!stats) return
  if (!stats.isFile() || stats.isSymbolicLink()) throw new Error('请选择普通配置文件')
  return { text: readFileSync(path, 'utf8'), mode: stats.mode }
}

type Edit = { path: JSONPath; value: unknown }

function mergeConfig(path: string, edit: (config: Record<string, unknown>) => Edit | Edit[] | undefined) {
  const parent = dirname(path)
  const dir = lstatSync(parent, { throwIfNoEntry: false })
  if (dir && (!dir.isDirectory() || dir.isSymbolicLink())) throw new Error('配置目录需为普通目录')
  const existing = currentFile(path)
  const source = existing?.text.replace(/^\uFEFF/, '') ?? '{}\n'
  const errors: ParseError[] = []
  const data: unknown = parse(source, errors, { allowTrailingComma: true })
  if (errors.length || !isRecord(data)) throw new Error('现有配置格式有误')
  const next = edit(data)
  if (!next) return
  const formattingOptions = { eol: source.includes('\r\n') ? '\r\n' : '\n', insertSpaces: true, tabSize: 2 }
  const text = (Array.isArray(next) ? next : [next]).reduce((current, change) =>
    applyEdits(current, modify(current, change.path, change.value, { formattingOptions })), source)
  if (text === source) return
  mkdirSync(parent, { recursive: true })
  if (currentFile(path)?.text !== existing?.text) throw new Error('配置刚刚变更，稍后将重新检查')
  atomicWrite(path, (existing?.text.startsWith('\uFEFF') ? '\uFEFF' : '') + text, existing?.mode)
}

function serverEntry(manifest: string, directory: string) {
  return { type: 'stdio', command: process.execPath, args: [stdio, manifest, directory, workspaceMcpMarker] }
}

function mcpEdit(entry: ReturnType<typeof serverEntry>, data: Record<string, unknown>): Edit | undefined {
  const servers = data.mcpServers
  if (servers !== undefined && !isRecord(servers)) throw new Error('mcpServers 需为对象')
  // Keep an existing connection's ID so client trust and references remain valid.
  const id = servers?.octoday === undefined && servers?.['front-day'] !== undefined ? 'front-day' : 'octoday'
  const previous = servers?.[id]
  if (previous !== undefined && !(isRecord(previous) && Array.isArray(previous.args)
    && previous.args.some(arg => arg === workspaceMcpMarker || arg === legacyWorkspaceMcpMarker))) {
    throw new Error(`已存在名为 ${id} 的手动连接`)
  }
  const value = isRecord(previous) ? { ...previous, ...entry } : entry
  if (JSON.stringify(previous) === JSON.stringify(value)) return
  return { path: ['mcpServers', id], value }
}

function hookCommand(manifest: string, directory: string, host: 'cursor' | 'claude') {
  const quote = (part: string) => process.platform === 'win32' ? `"${part}"` : `'${part.replaceAll("'", "'\\''")}'`
  return [process.execPath, hook, workspaceMcpMarker, manifest, directory, host].map(quote).join(' ')
}

function hookEdit(data: Record<string, unknown>, event: string, command: string, claude: boolean): Edit[] {
  if (!claude && data.version !== undefined && data.version !== 1) throw new Error('Cursor 钩子配置版本需为 1')
  const hooks = data.hooks
  if (hooks !== undefined && !isRecord(hooks)) throw new Error('hooks 需为对象')
  const entries = hooks?.[event]
  if (entries !== undefined && !Array.isArray(entries)) throw new Error(`${event} 需为列表`)
  const same = (entry: unknown) => isRecord(entry) && typeof entry.command === 'string'
    && (entry.command.includes(workspaceMcpMarker) || entry.command.includes(legacyWorkspaceMcpMarker))
  const position = entries?.findIndex(entry => claude
    ? isRecord(entry) && Array.isArray(entry.hooks) && entry.hooks.length === 1 && same(entry.hooks[0]) : same(entry)) ?? -1
  const edits: Edit[] = []
  if (!claude && data.version === undefined) edits.push({ path: ['version'], value: 1 })
  if (position >= 0) {
    const entry = claude ? entries?.[position].hooks[0] : entries?.[position]
    if (entry.command !== command) edits.push({ path: ['hooks', event, position, ...(claude ? ['hooks', 0] : []), 'command'], value: command })
  } else {
    const value = claude ? { hooks: [{ type: 'command', command, timeout: 5 }] } : { command }
    edits.push({ path: ['hooks', event, -1], value })
  }
  return edits
}

type Workspace = { projectId: string; directory: string; primary: boolean; enabled: boolean }
const directoryKey = (path: string) => process.platform === 'win32' ? path.toLowerCase() : path

function configStamp(path: string) {
  const parent = lstatSync(dirname(path), { throwIfNoEntry: false, bigint: true })
  if (parent && (!parent.isDirectory() || parent.isSymbolicLink())) throw new Error('配置目录需为普通目录')
  const file = lstatSync(path, { throwIfNoEntry: false, bigint: true })
  return [parent, file].map(info => info ? [info.dev, info.ino, info.mode, info.size, info.mtimeNs, info.ctimeNs].join(':') : '').join('|')
}

function preferredWorkspaces(matches: Workspace[]) {
  const first = matches.sort((a, b) => b.directory.length - a.directory.length || Number(b.primary) - Number(a.primary))[0]
  return first ? matches.filter(item => samePath(first.directory, item.directory) && first.primary === item.primary && item.enabled) : []
}

export class AutomaticWorkspaceMcp {
  private readonly secret = randomBytes(32).toString('base64url')
  private readonly file: string
  private mapping: Workspace[] = []
  private results = new Map<string, WorkspaceMcpSetup[]>()
  private worktreeCache: WorktreeCache = new Map()
  private configCache = new Map<string, { stamp: string; expires: number; result: WorkspaceMcpSetup }>()
  private queue = Promise.resolve()
  private queued = 0
  private ready = false
  private stopped = false

  constructor(preferencesFile: string, store: () => Store) {
    const name = `${basename(preferencesFile)}.mcp-local.json`
    const legacy = join(dirname(preferencesFile), '.front-day', name)
    this.file = basename(preferencesFile) === '.front-day.preferences.json' || lstatSync(legacy, { throwIfNoEntry: false })
      ? legacy : join(dirname(preferencesFile), '.octoday', name)
    this.store = store
  }

  private readonly store: () => Store

  start(origin: string) {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
    atomicWrite(this.file, JSON.stringify({ origin, secret: this.secret }))
    this.ready = true
  }

  refresh(background: boolean) {
    if (this.stopped || (background && this.queued)) return this.queue
    this.queued++
    const result = this.queue.then(() => this.discover(background)).finally(() => { this.queued-- })
    this.queue = result.catch(() => {})
    return result
  }

  stop() {
    this.stopped = true
    this.ready = false
  }

  status(projectId: string) {
    return { enabled: this.store().workspaceSettings(projectId).autoMcp !== false, results: this.results.get(projectId) ?? [] }
  }

  async resolve(requested: string | null, header?: string) {
    if (!this.ready || !requested || !localMcpAuthorized(this.secret, requested, header)) throw new HttpError(401, '需要有效的 OctoDay 本机连接')
    const directory = await projectDirectory(requested)
    const [first, second] = preferredWorkspaces(this.mapping.filter(item => withinDirectory(item.directory, directory)))
    if (!first) throw new HttpError(404, '该工作区未启用 OctoDay 自动共享')
    if (second) throw new HttpError(409, '该工作区已登记为多个项目')
    if (this.store().workspaceSettings(first.projectId).autoMcp === false) throw new HttpError(403, '此项目的自动共享已停用')
    return first
  }

  private async discover(background: boolean) {
    if (this.stopped) return
    const store = this.store()
    const scan = { cache: this.worktreeCache, pending: new Map<string, Promise<string>>(), background }
    const projects = store.listConfig('projects').map(project => ({ project, enabled: store.workspaceSettings(project.id).autoMcp !== false }))
    const workspaces = await Promise.all(projects.map(async ({ project, enabled }) => {
      try {
        const directories = await workspaceDirectories(project, scan)
        return { projectId: project.id, enabled, directories, results: [] as WorkspaceMcpSetup[] }
      } catch (error) {
        return { projectId: project.id, enabled, directories: [], results: [{ directory: project.directory, file: '', issue: errorMessage(error) }] }
      }
    }))
    if (this.stopped) return
    const mapping = workspaces.flatMap(({ projectId, enabled, directories }) => directories.map((directory, index) => ({
      projectId, directory, enabled, primary: index === 0,
    })))
    this.mapping = mapping
    const byDirectory = new Map<string, Workspace[]>()
    for (const workspace of mapping) {
      const key = directoryKey(workspace.directory)
      const peers = byDirectory.get(key)
      if (peers) peers.push(workspace)
      else byDirectory.set(key, [workspace])
    }
    const previous = this.configCache
    this.configCache = new Map()
    for (const key of this.worktreeCache.keys()) if (!scan.pending.has(key)) this.worktreeCache.delete(key)
    for (const report of workspaces) {
      if (!report.enabled) continue
      for (const directory of report.directories) {
        const peers = byDirectory.get(directoryKey(directory)) ?? []
        const preferred = preferredWorkspaces(peers)
        if (preferred.length !== 1 || preferred[0].projectId !== report.projectId) {
          report.results.push({ directory, file: '', issue: '此工作区还关联了另一个项目' })
        } else if (this.ready) {
          report.results.push(...this.provision(directory, background ? previous : undefined))
        } else {
          report.results.push({ directory, file: '', issue: '无法保存本机 MCP 连接，请检查 OctoDay 数据目录权限' })
        }
      }
    }
    this.results = new Map(workspaces.map(report => [report.projectId, report.results]))
  }

  private provision(directory: string, previous?: typeof this.configCache) {
    const entry = serverEntry(this.file, directory)
    const configs: [string, (data: Record<string, unknown>) => Edit | Edit[] | undefined][] = [
      ['.cursor/mcp.json', data => mcpEdit(entry, data)],
      ['.mcp.json', data => mcpEdit(entry, data)],
      ['.cursor/hooks.json', data => hookEdit(data, 'sessionStart', hookCommand(this.file, directory, 'cursor'), false)],
      ['.claude/settings.local.json', data => hookEdit(data, 'SessionStart', hookCommand(this.file, directory, 'claude'), true)],
    ]
    return configs.map(([file, edit]) => {
      const path = join(directory, file)
      let result: WorkspaceMcpSetup = { directory, file }
      try {
        const stamp = configStamp(path)
        const cached = previous?.get(path)
        if (cached?.stamp === stamp && cached.expires > Date.now()) {
          this.configCache.set(path, cached)
          return cached.result
        }
        mergeConfig(path, edit)
        this.configCache.set(path, { stamp: configStamp(path), expires: Date.now() + 60_000, result })
      } catch (error) { result = { ...result, issue: errorMessage(error) } }
      return result
    })
  }
}
