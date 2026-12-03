import { createHash } from 'node:crypto'
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { FileChange } from '../../shared/contracts.ts'
import { previewText } from './file-preview.ts'

const ignored = new Set(['.git', '.front-day', '.cache', 'node_modules', 'dist', 'coverage', '.next'])
const maxFiles = 4000
const maxBytes = 80_000_000
type WorkspaceContents = Map<string, { hash: string; text?: string }>

export async function workspaceContents(directory: string, abort: AbortSignal) {
  const signal = AbortSignal.any([abort, AbortSignal.timeout(4000)])
  const files: WorkspaceContents = new Map()
  let total = 0
  async function* visit(path: string, depth: number): AsyncGenerator<string> {
    if (depth > 30) throw new Error('工作目录层级超出核对范围')
    signal.throwIfAborted()
    for (const entry of await readdir(join(directory, path), { withFileTypes: true })) {
      signal.throwIfAborted()
      if (ignored.has(entry.name) || /^\.front-day[.-]|^workbench\.sqlite(?:[.-]|$)/i.test(entry.name)) continue
      const relative = path ? `${path}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        yield* visit(relative, depth + 1)
      } else if (entry.isFile()) yield relative
    }
  }
  try {
    directory = await realpath(directory)
    const paths: string[] = []
    for await (const path of visit('', 0)) {
      if (paths.length >= maxFiles) return
      paths.push(path)
    }
    for (let offset = 0; offset < paths.length; offset += 8) {
      signal.throwIfAborted()
      const batch = paths.slice(offset, offset + 8).map(path => ({ path, file: join(directory, path) }))
      const sizes = await Promise.all(batch.map(async ({ file }) => (await stat(file)).size))
      if (total + sizes.reduce((sum, size) => sum + size, 0) > maxBytes) return
      const contents = await Promise.all(batch.map(async ({ path, file }) => {
        const bytes = await readFile(file, { signal })
        const candidate = previewText(path, bytes)
        const text = candidate !== undefined && await realpath(file).catch(() => undefined) === file ? candidate : undefined
        return { hash: createHash('sha256').update(bytes).digest('hex'), text, size: bytes.length }
      }))
      for (const [index, { hash, text, size }] of contents.entries()) {
        total += size
        if (total > maxBytes) return
        files.set(batch[index].path, { hash, text })
      }
    }
    return files
  }
  catch { abort.throwIfAborted(); return undefined }
}

export function changedWorkspaceFiles(before: WorkspaceContents, after: WorkspaceContents) {
  return [...new Set([...before.keys(), ...after.keys()])].sort().flatMap<FileChange>(path => {
    if (before.get(path)?.hash === after.get(path)?.hash) return []
    return [{ path, kind: !before.has(path) ? 'added' : after.has(path) ? 'modified' : 'deleted' }]
  })
}
