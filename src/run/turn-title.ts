import { links } from '../rich-text/links.ts'

const maxTitleLength = 80
const characters = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
type TitlePart = { text: string; url?: string }

export function turnTitle(text: string) {
  const original = text.split(/\r?\n/, 1)[0]
  const parts: TitlePart[] = []
  let start = 0
  for (const link of links(original)) {
    let url: URL
    try { url = new URL(link.href) }
    catch { continue }
    if (!url.host) continue
    if (link.start > start) parts.push({ text: original.slice(start, link.start) })
    const shortened = url.pathname !== '/' || Boolean(url.search || url.hash)
    parts.push({ text: url.host + (shortened ? '…' : ''), url: original.slice(link.start, link.end) })
    start = link.end
  }
  if (start < original.length) parts.push({ text: original.slice(start) })

  const segments = characters.segment(parts.map(part => part.text).join(''))[Symbol.iterator]()
  let end = 0
  for (let index = 0; index < maxTitleLength; index++) {
    const next = segments.next()
    if (next.done) return { original, parts }
    end = next.value.index
  }
  if (segments.next().done) return { original, parts }
  const visible: TitlePart[] = []
  for (const part of parts) {
    if (end <= 0) break
    visible.push({ ...part, text: part.text.slice(0, end) })
    end -= part.text.length
  }
  if (!visible.at(-1)?.text.endsWith('…')) visible.push({ text: '…' })
  return { original, parts: visible }
}
