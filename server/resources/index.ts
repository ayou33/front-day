import { createHash } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { Account, Resource } from '../../shared/contracts.ts'
import { HttpError, errorMessage } from '../errors.ts'
import { extractHtmlDocument, paginateUrlDocument, urlDocumentPage } from './url-document.ts'

const maxBytes = 1_000_000
const allowedHeader = /^(authorization|cookie|api-key|x-[a-z0-9-]+)$/i
class UnavailableUrlBody extends Error {}

export async function projectDirectory(path: string) {
  if (!isAbsolute(path)) throw new HttpError(400, '项目目录须使用绝对路径')
  const directory = await realpath(path).catch(() => undefined)
  if (!directory || !(await stat(directory).catch(() => undefined))?.isDirectory()) throw new HttpError(400, `无法访问项目目录 · ${path}`)
  return directory
}

export function webUrl(value: string): URL {
  let url: URL
  try { url = new URL(value) }
  catch { throw new HttpError(400, '请输入完整的 HTTP 或 HTTPS 地址') }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new HttpError(400, '资源地址须使用 HTTP 或 HTTPS，认证请通过账户配置')
  }
  return url
}

export function accountOrigin(account: Omit<Account, 'id'>) {
  const url = webUrl(account.origin)
  if (url.pathname !== '/' || url.search || url.hash) throw new HttpError(400, '账户来源只填写协议、域名和端口')
  if (account.type === 'header' && !allowedHeader.test(account.header)) throw new HttpError(400, '请填写 Authorization、Cookie、API-Key 或 X- 开头的请求头')
  if (account.type === 'basic' && (!account.username.trim() || account.username.includes(':'))) throw new HttpError(400, 'Basic 认证需要有效用户名')
  return url.origin
}

type ReadPassword = (account: Account) => string

function authHeaders(url: URL, account: Account | undefined, readPassword: ReadPassword): { headers: Record<string, string>; redact: string[] } {
  if (!account) return { headers: {}, redact: [] }
  if (url.origin !== account.origin) throw new Error(`URL 来源与账户「${account.name}」不匹配`)
  const secret = account.credentialSource === 'saved' ? readPassword(account) : process.env[account.secretEnv]
  if (!secret) throw new Error(`缺少账户「${account.name}」的环境变量 ${account.secretEnv}`)
  if (account.type === 'basic') {
    const encoded = Buffer.from(`${account.username}:${secret}`).toString('base64')
    return { headers: { Authorization: `Basic ${encoded}` }, redact: [secret, JSON.stringify(secret).slice(1, -1), encoded] }
  }
  if (account.type === 'header') return { headers: { [account.header]: secret }, redact: [secret] }
  return { headers: { Authorization: `Bearer ${secret}` }, redact: [secret] }
}

async function fetchText(url: URL, account: Account | undefined, signal: AbortSignal, readPassword: ReadPassword) {
  const { headers, redact } = authHeaders(url, account, readPassword)
  const response = await fetch(url, {
    headers, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`HTTP ${response.status}`)
  }
  const type = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() ?? ''
  const html = type === 'text/html' || type === 'application/xhtml+xml'
  if (!(html || type.startsWith('text/') || type === 'application/json' || type.endsWith('+json'))) {
    await response.body?.cancel()
    throw new Error(`当前响应格式无法作为文本读取${type ? `（${type}）` : ''}`)
  }
  const reader = response.body?.getReader()
  let size = 0
  let text = ''
  const decoder = new TextDecoder()
  try {
    while (reader) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > maxBytes) throw new UnavailableUrlBody('响应超过 1 MB，请使用文档的正文地址或导出文件')
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
  } finally { await reader?.cancel().catch(() => {}) }
  const secrets = [...new Set(redact)].sort((a, b) => b.length - a.length)
  for (const secret of secrets) text = text.replaceAll(secret, '[REDACTED]')
  if (html) {
    text = extractHtmlDocument(text)
    if (!text) throw new UnavailableUrlBody('网页响应中没有可读取的正文，请使用文档的正文地址或导出文件')
    for (const secret of secrets) text = text.replaceAll(secret, '[REDACTED]')
  }
  return text
}

export function withinDirectory(root: string, file: string) {
  const rel = relative(root, file)
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

export async function localPath(value: string, directory: string) {
  const absolute = isAbsolute(value)
  const target = await realpath(absolute ? value : resolve(directory, value)).catch(() => undefined)
  const stats = target ? await stat(target).catch(() => undefined) : undefined
  if (!target || (!absolute && !withinDirectory(directory, target)) || !(stats?.isFile() || stats?.isDirectory())) {
    throw new HttpError(400, '无法读取所选本地文件或文件夹')
  }
  return { path: withinDirectory(directory, target) ? relative(directory, target) : target, folder: !!stats?.isDirectory() }
}

export async function resolveResource(resource: Resource, accounts: Account[], directory: string, signal: AbortSignal, readPassword: ReadPassword) {
  try {
    signal.throwIfAborted()
    let content = resource.value
    let source = '文本'
    let accountUsage = ''
    let readError: string | undefined
    if (resource.kind === 'file') {
      const local = await localPath(resource.value, directory)
      content = local.path
      source = local.folder
        ? (isAbsolute(content) ? '本机文件夹绝对路径，请读取该目录中的文件作为参考' : '项目文件夹相对路径，请读取该目录中的文件')
        : (isAbsolute(content) ? '本机文件绝对路径，请读取此文件作为参考' : '项目文件相对路径，请读取该文件')
    }
    if (resource.kind === 'url') {
      const url = webUrl(resource.value)
      source = 'URL 引用'
      if (resource.fetch) {
        const account = accounts.find(candidate => candidate.id === resource.accountId)
        if (resource.accountId && !account) throw new Error('所选 HTTP 账户已删除')
        try {
          content = await fetchText(url, account, signal, readPassword)
          accountUsage = account?.usage?.trim() ?? ''
          source = `从 ${url.origin}${url.pathname} 读取的原始资料`
        } catch (error) {
          if (!(error instanceof UnavailableUrlBody)) throw error
          readError = `资源「${resource.name}」读取失败 · ${error.message}`
        }
      }
    }
    return { name: resource.name, category: resource.category, source, content, prompt: resource.prompt,
      ...(accountUsage ? { accountUsage } : {}), ...(readError ? { readError } : {}) }
  } catch (error) {
    throw new Error(`资源「${resource.name}」读取失败 · ${errorMessage(error)}`)
  }
}

type PageSnapshot = {
  expires: number
  resource: Awaited<ReturnType<typeof resolveResource>>
  pagination: ReturnType<typeof paginateUrlDocument>
}
const pageSnapshots = new WeakMap<object, Map<string, PageSnapshot>>()

export async function resolveResourcePage(owner: object, scope: string, resource: Resource, accounts: Account[],
  directory: string, signal: AbortSignal, readPassword: ReadPassword, page = 1) {
  if (resource.kind !== 'url' || !resource.fetch) return resolveResource(resource, accounts, directory, signal, readPassword)
  signal.throwIfAborted()
  const account = accounts.find(item => item.id === resource.accountId)
  // Recheck credential access on every page. Only a digest is used as part of the cache key.
  let key: string
  try {
    if (resource.accountId && !account) throw new Error('所选 HTTP 账户已删除')
    const { headers } = authHeaders(webUrl(resource.value), account, readPassword)
    key = createHash('sha256').update(JSON.stringify([scope, directory, resource, account, headers])).digest('hex')
  } catch {
    return resolveResource(resource, accounts, directory, signal, readPassword)
  }
  const cache = pageSnapshots.get(owner) ?? new Map<string, PageSnapshot>()
  pageSnapshots.set(owner, cache)
  const now = Date.now()
  for (const [id, snapshot] of cache) if (snapshot.expires <= now) cache.delete(id)
  let snapshot = page > 1 ? cache.get(key) : undefined
  if (!snapshot) {
    cache.delete(key)
    const resolved = await resolveResource(resource, accounts, directory, signal, readPassword)
    if (resolved.readError) return resolved
    snapshot = { resource: resolved, pagination: paginateUrlDocument(resolved.content), expires: Date.now() + 30_000 }
    cache.set(key, snapshot)
    while (cache.size > 16) cache.delete(cache.keys().next().value!)
  }
  return { ...snapshot.resource, ...urlDocumentPage(snapshot.resource.content, page, snapshot.pagination) }
}
