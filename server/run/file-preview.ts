import type { FileChangePreview } from '../../shared/contracts.ts'

export const maxPreviewTextBytes = 32 * 1024
const maxComparisonCells = 400_000
const maxPreviewLines = 400
const maxLineLength = 500

export function protectedFilePath(path: string) {
  return path.replaceAll('\\', '/').split('/').some(part =>
    /^(?:\.git|\.(?:octoday|front-day)(?:[.\-].*)?|\.ssh|\.aws|node_modules|\.env(?:\..*)?)$/i.test(part) || /\.(?:pem|key|pfx|p12)$/i.test(part))
}

export function previewText(path: string, bytes: Buffer) {
  if (bytes.length > maxPreviewTextBytes || bytes.includes(0) || protectedFilePath(path)) return undefined
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }
  catch { return undefined }
}

type Line = FileChangePreview['lines'][number]

export function fileChangePreview(before: string, after: string): FileChangePreview {
  const split = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const oldLines = split(before)
  const newLines = split(after)
  let start = 0
  while (start < oldLines.length && oldLines[start] === newLines[start]) start++
  let oldEnd = oldLines.length
  let newEnd = newLines.length
  while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd--
    newEnd--
  }
  const width = newEnd - start + 1
  const cells = (oldEnd - start + 1) * width
  const matches = cells <= maxComparisonCells && oldEnd > start && newEnd > start ? new Uint16Array(cells) : undefined
  if (matches) {
    for (let old = oldEnd - 1; old >= start; old--) {
      for (let next = newEnd - 1; next >= start; next--) {
        const index = (old - start) * width + next - start
        matches[index] = oldLines[old] === newLines[next]
          ? 1 + matches[index + width + 1] : Math.max(matches[index + width], matches[index + 1])
      }
    }
  }

  const rows: Line[] = []
  const append = (kind: Line['kind'], text: string, old?: number, next?: number) => {
    const body = text.replace(/\r?\n$/, '')
    const ending = kind === 'context' ? '' : text.endsWith('\r\n') ? ' ␍' : text.endsWith('\n') ? '' : ' ⟨无行尾换行⟩'
    rows.push({ kind, text: body + ending, before: old === undefined ? undefined : old + 1,
      after: next === undefined ? undefined : next + 1 })
  }
  let old = Math.max(0, start - 3)
  let next = old
  while (old < start) append('context', oldLines[old], old++, next++)
  while (old < oldEnd || next < newEnd) {
    const index = (old - start) * width + next - start
    if (matches && old < oldEnd && next < newEnd && oldLines[old] === newLines[next]) {
      append('context', oldLines[old], old++, next++)
    } else if (old < oldEnd && (next === newEnd || !matches || matches[index + width] >= matches[index + 1])) {
      append('deleted', oldLines[old], old++)
    } else {
      append('added', newLines[next], undefined, next++)
    }
  }
  while (old < Math.min(oldLines.length, oldEnd + 3)) append('context', oldLines[old], old++, next++)
  const visible = rows.map(row => row.kind !== 'context')
  const lines: Line[] = []
  let last = -1
  let truncated = false
  for (const [index, line] of rows.entries()) {
    if (!visible.slice(Math.max(0, index - 3), index + 4).includes(true)) continue
    if (lines.length >= maxPreviewLines) { truncated = true; break }
    if (last >= 0 && last < index - 1) lines.push({ kind: 'gap', text: '…' })
    if (line.text.length > maxLineLength) {
      line.text = line.text.slice(0, maxLineLength).toWellFormed() + '…'
      truncated = true
    }
    lines.push(line)
    last = index
  }
  return { lines, truncated, ...(oldEnd > start && newEnd > start && !matches && { comparisonLimited: true }) }
}
