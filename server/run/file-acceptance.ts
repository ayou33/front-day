import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { lstat, readdir, readFile, realpath } from 'node:fs/promises'
import { join, relative, isAbsolute, sep } from 'node:path'
import { promisify } from 'node:util'
import type { FileChange, FileCheckReason } from '../../shared/contracts.ts'
import { maxPreviewTextBytes, previewText } from './file-preview.ts'

const ignored = new Set(['.git', '.octoday', '.front-day', '.cache', 'node_modules', 'dist', 'coverage', '.next'])
const maxFiles = 4000
const maxBytes = 512 * 1024 * 1024
const snapshotTimeoutMs = 15_000
const gitLimits = { files: 32_000, bytes: 2 * 1024 ** 3, time: 45_000 }
const execGit = promisify(execFile)
type WorkspaceContents = Map<string, { hash: string; text?: string; identity?: string }>
type Snapshot = { files: WorkspaceContents; scope: 'git' | 'directory'; reason?: undefined }

function ignoredName(name: string) {
  return ignored.has(name) || /^\.(?:octoday|front-day)[.-]|^workbench\.sqlite(?:[.-]|$)/i.test(name)
}

async function gitPaths(directory: string, abort: AbortSignal) {
  try {
    const { stdout } = await execGit('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', '.'],
      { cwd: directory, windowsHide: true, signal: abort, timeout: 5000, maxBuffer: 8 * 1024 ** 2,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } })
    if (stdout.includes('\uFFFD')) return
    return new Set(stdout.split('\0').map(path => path.replace(/\/$/, '')).filter(path => path && !isAbsolute(path)
      && !path.split('/').some(name => name === '.' || name === '..' || ignoredName(name))))
  } catch { abort.throwIfAborted(); return undefined }
}

async function fingerprint(path: string, file: string, size: number, signal: AbortSignal) {
  const hash = createHash('sha256')
  if (size > maxPreviewTextBytes) {
    let read = 0
    // Read at most one extra byte to detect growth while bounding the scan.
    for await (const chunk of createReadStream(file, { end: size, signal })) {
      read += chunk.length
      hash.update(chunk)
    }
    if (read !== size) throw new Error('文件大小在核对期间发生变化')
    return { hash: hash.digest('hex') }
  }
  const bytes = await readFile(file, { signal })
  if (bytes.length !== size) throw new Error('文件大小在核对期间发生变化')
  const candidate = previewText(path, bytes)
  const text = candidate !== undefined && await realpath(file).catch(() => undefined) === file ? candidate : undefined
  return { hash: hash.update(bytes).digest('hex'), text }
}

export async function workspaceContents(directory: string, abort: AbortSignal, baseline?: Snapshot): Promise<Snapshot | { reason: FileCheckReason; files?: undefined }> {
  let listed: Set<string> | undefined
  try {
    directory = await realpath(directory)
    if (baseline?.scope !== 'directory') listed = await gitPaths(directory, abort)
    if (baseline?.scope === 'git' && !listed) return { reason: 'read-failed' }
  } catch { abort.throwIfAborted(); return { reason: 'read-failed' } }
  const scope = listed ? 'git' : 'directory'
  const limits = listed ? gitLimits : { files: maxFiles, bytes: maxBytes, time: snapshotTimeoutMs }
  const timeout = AbortSignal.timeout(limits.time)
  const signal = AbortSignal.any([abort, timeout])
  const files: WorkspaceContents = new Map()
  let total = 0
  async function* visit(path: string, depth: number): AsyncGenerator<string> {
    if (depth > 30) throw new Error('depth-limit')
    signal.throwIfAborted()
    for (const entry of await readdir(join(directory, path), { withFileTypes: true })) {
      signal.throwIfAborted()
      if (ignoredName(entry.name)) continue
      const relative = path ? `${path}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        yield* visit(relative, depth + 1)
      } else if (entry.isFile()) yield relative
    }
  }
  type FileInfo = { file: string; size: number; identity?: string }
  async function inspect(path: string): Promise<FileInfo | { nested: string[] } | undefined> {
    const requested = join(directory, path)
    try {
      const info = await lstat(requested, { bigint: true })
      if (!info.isFile() && !(listed && info.isDirectory())) return undefined
      const file = await realpath(requested)
      const local = relative(directory, file)
      if (local === '..' || local.startsWith(`..${sep}`) || isAbsolute(local) || relative(requested, file)) return undefined
      if (info.isDirectory()) {
        // Git lists a checked-out submodule or embedded repository as a directory entry.
        const children = await gitPaths(file, signal)
        if (!children) throw new Error('无法核对嵌套 Git 工作区')
        return { nested: [...children].map(child => `${path}/${child}`) }
      }
      // inode plus nanosecond timestamps prevent a same-size edit with a restored mtime from reusing an old hash.
      const identity = scope === 'git' && info.ino > 0n && info.ctimeNs > 0n
        ? [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':') : undefined
      return { file, size: Number(info.size), identity }
    } catch (error) {
      if (listed && (error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
  }
  try {
    // A file that becomes ignored during a run stays in scope if it existed in the baseline.
    if (listed && baseline) for (const path of baseline.files.keys()) listed.add(path)
    const paths = listed ? [...listed] : []
    if (!listed) {
      for await (const path of visit('', 0)) {
        if (paths.length >= limits.files) return { reason: 'file-limit' }
        paths.push(path)
      }
    }
    if (paths.length > limits.files) return { reason: 'file-limit' }
    for (let offset = 0; offset < paths.length;) {
      signal.throwIfAborted()
      const batch = await Promise.all(paths.slice(offset, offset + 16).map(async path => ({ path, info: await inspect(path) })))
      offset += batch.length
      const pending: { path: string; info: FileInfo }[] = []
      for (const { path, info } of batch) {
        if (!info) continue
        if ('nested' in info) {
          for (const child of info.nested) if (!listed!.has(child)) {
            listed!.add(child)
            paths.push(child)
          }
          if (paths.length > limits.files) return { reason: 'file-limit' }
          continue
        }
        const previous = baseline?.files.get(path)
        if (info.identity && info.identity === previous?.identity) files.set(path, previous)
        else { total += info.size; pending.push({ path, info }) }
      }
      if (total > limits.bytes) return { reason: 'size-limit' }
      const contents = await Promise.all(pending.map(async ({ path, info }) => {
        const content = await fingerprint(path, info.file, info.size, signal)
        const verified = info.identity ? await inspect(path) : undefined
        if (info.identity && (!verified || 'nested' in verified || info.identity !== verified.identity)) {
          throw new Error('文件在核对期间发生变化')
        }
        return { ...content, identity: info.identity }
      }))
      for (const [index, content] of contents.entries()) files.set(pending[index].path, content)
    }
    signal.throwIfAborted()
    return { files, scope }
  }
  catch (error) {
    abort.throwIfAborted()
    const reason: FileCheckReason = timeout.aborted ? 'timeout'
      : error instanceof Error && error.message === 'depth-limit' ? 'depth-limit' : 'read-failed'
    return { reason }
  }
}

export function changedWorkspaceFiles(before: WorkspaceContents, after: WorkspaceContents) {
  return [...new Set([...before.keys(), ...after.keys()])].sort().flatMap<FileChange>(path => {
    if (before.get(path)?.hash === after.get(path)?.hash) return []
    return [{ path, kind: !before.has(path) ? 'added' : after.has(path) ? 'modified' : 'deleted' }]
  })
}
