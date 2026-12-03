import { defaultTreeAdapter, parse } from 'parse5'
import type { DefaultTreeAdapterMap } from 'parse5'
import { HttpError } from '../errors.ts'

type Node = DefaultTreeAdapterMap['node']
const omittedTags = new Set(['head', 'script', 'style', 'template', 'noscript', 'svg', 'canvas', 'nav', 'footer', 'aside', 'form'])
const blockTags = new Set(['article', 'blockquote', 'div', 'dl', 'dt', 'dd', 'figure', 'figcaption', 'header', 'li', 'main', 'ol', 'p', 'pre', 'section', 'table', 'tr', 'ul'])
const headings = /^h([1-6])$/

function omitted(node: DefaultTreeAdapterMap['element']) {
  return omittedTags.has(node.tagName) || node.attrs.some(({ name, value }) =>
    name === 'hidden' || (name === 'aria-hidden' && value === 'true'))
}

function* elements(root: Node) {
  const stack = [root]
  while (stack.length) {
    const node = stack.pop()!
    if (defaultTreeAdapter.isElementNode(node)) {
      if (omitted(node)) continue
      yield node
    }
    if ('childNodes' in node) for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i])
  }
}

export function extractHtmlDocument(html: string) {
  const document = parse(html)
  const htmlElement = document.childNodes.find(node => defaultTreeAdapter.isElementNode(node) && node.tagName === 'html')
  const body = htmlElement && defaultTreeAdapter.isElementNode(htmlElement)
    ? htmlElement.childNodes.find(node => defaultTreeAdapter.isElementNode(node) && node.tagName === 'body') : undefined
  if (!body) return ''
  const candidates = [...elements(body)]
  const main = candidates.find(node => node.tagName === 'main' || node.attrs.some(({ name, value }) => name === 'role' && value === 'main'))
  const root = main ?? candidates.find(node => node.tagName === 'article') ?? body
  const parts: string[] = []
  const stack: { node: Node; pre?: boolean; closing?: string }[] = [{ node: root }]
  while (stack.length) {
    const { node, pre, closing } = stack.pop()!
    if (closing) { parts.push(closing); continue }
    if (defaultTreeAdapter.isTextNode(node)) { parts.push(pre ? node.value : node.value.replace(/\s+/g, ' ')); continue }
    if (!defaultTreeAdapter.isElementNode(node) || omitted(node)) continue
    const { tagName } = node
    const heading = headings.exec(tagName)
    if (heading) parts.push(`\n\n${'#'.repeat(Number(heading[1]))} `)
    else if (tagName === 'li') parts.push('\n- ')
    else if (tagName === 'br') parts.push('\n')
    else if (blockTags.has(tagName) || tagName === 'hr') parts.push('\n\n')
    const separator = heading || blockTags.has(tagName) ? '\n\n' : tagName === 'td' || tagName === 'th' ? '\t' : ''
    if (separator) stack.push({ node, closing: separator })
    for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push({ node: node.childNodes[i], pre: pre || tagName === 'pre' })
  }
  return parts.join('').replace(/[ \t]+(?=\r?\n)/g, '').replace(/\n{3,}/g, '\n\n').trim()
}

const pageLength = 8_000

export function paginateUrlDocument(content: string) {
  const pages: string[] = []
  const sections: { title: string; page: number }[] = []
  const headingLines = content.matchAll(/^#{1,6}[ \t]+([^\r\n]+)$/gm)
  let heading = headingLines.next()
  let start = 0
  while (start < content.length) {
    let end = Math.min(start + pageLength, content.length)
    if (end < content.length) {
      const minimum = start + pageLength / 2
      const window = content.slice(minimum, end)
      const sectionBreak = window.lastIndexOf('\n#')
      const paragraphBreak = window.lastIndexOf('\n\n')
      if (sectionBreak >= 0) end = minimum + sectionBreak + 1
      else if (paragraphBreak >= 0) end = minimum + paragraphBreak + 2
      else if (/[\uDC00-\uDFFF]/.test(content[end])) end--
    }
    pages.push(content.slice(start, end))
    while (!heading.done && heading.value.index < end) {
      sections.push({ title: heading.value[1].trim().slice(0, 96).toWellFormed(), page: pages.length })
      heading = headingLines.next()
    }
    start = end
  }
  return { pages, sections }
}

export function urlDocumentPage(content: string, page = 1, pagination = paginateUrlDocument(content)) {
  const { pages, sections } = pagination
  const pageCount = Math.max(1, pages.length)
  if (page > pageCount) throw new HttpError(404, '该资料没有这一页')
  if (pageCount === 1) return { content }
  return { content: pages[page - 1], page, pageCount, nextPage: page < pageCount ? page + 1 : undefined,
    sections: (page === 1 ? sections : sections.filter(section => section.page === page)).slice(0, 24) }
}
