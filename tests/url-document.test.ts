import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Account, Resource } from '../shared/contracts.ts'
import { resolveResource } from '../server/resources/index.ts'
import { paginateUrlDocument, urlDocumentPage } from '../server/resources/url-document.ts'

const resource: Resource = {
  id: 'document', projectId: 'project', name: '需求文档', category: '需求', kind: 'url',
  value: 'https://example.com/document', prompt: '', fetch: true, accountId: '',
}
const signal = new AbortController().signal

test('超过旧上限的分享页提取静态正文与章节，跳过页面外壳', async t => {
  const html = `<title>分享页面</title><script>${'a'.repeat(110_000)}</script><nav>分享按钮</nav>
    <main><h1>活动需求 &amp; 规则</h1><p>${'规则'.repeat(3000)}</p>
    <h2>验收条款</h2><p>保留这段需求。${'检查'.repeat(1500)}<span hidden>隐藏内容</span></p></main><footer>版权信息</footer>`
  t.mock.method(globalThis, 'fetch', async () => new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }))

  const resolved = await resolveResource(resource, [], '.', signal, () => '')
  assert.match(resolved.content, /^# 活动需求 & 规则/)
  assert.doesNotMatch(resolved.content, /分享页面|分享按钮|隐藏内容|版权信息|a{100}/)
  const first = urlDocumentPage(resolved.content)
  const second = urlDocumentPage(resolved.content, 2)
  assert.equal(first.nextPage, 2)
  assert.deepEqual(first.sections, [{ title: '活动需求 & 规则', page: 1 }, { title: '验收条款', page: 2 }])
  assert.match(second.content, /^## 验收条款\s+保留这段需求。/)
  assert.equal(first.content + second.content, resolved.content)
  assert.throws(() => urlDocumentPage(resolved.content, 3), /没有这一页/)
})

test('分页不会截断代理对，简单的文本和 JSON 保持原文', async t => {
  const original = `${'文'.repeat(7999)}📝尾`
  const { pages } = paginateUrlDocument(original)
  assert.equal(pages.join(''), original)
  assert.ok(pages.every(page => page.isWellFormed() && page.length <= 8000))

  const json = '{"要求": "保留原文"}\n'
  t.mock.method(globalThis, 'fetch', async () => new Response(json, { headers: { 'Content-Type': 'application/json' } }))
  const resolved = await resolveResource(resource, [], '.', signal, () => '')
  assert.deepEqual(urlDocumentPage(resolved.content), { content: json })
})

test('超限与只有脚本的分享页保留原链接并说明原因', async t => {
  let response = new Response('界'.repeat(333_334), { headers: { 'Content-Type': 'text/plain' } })
  t.mock.method(globalThis, 'fetch', async () => response)
  const oversized = await resolveResource(resource, [], '.', signal, () => '')
  assert.equal(oversized.content, resource.value)
  assert.match(oversized.readError ?? '', /超过 1 MB/)
  response = new Response('<main id="app"></main><script>render()</script>', { headers: { 'Content-Type': 'text/html' } })
  const dynamic = await resolveResource(resource, [], '.', signal, () => '')
  assert.equal(dynamic.content, resource.value)
  assert.match(dynamic.readError ?? '', /没有可读取的正文/)
})

test('HTML 正文提取后仍脱敏，包括实体编码的密钥', async t => {
  const account: Account = { id: 'protected', name: '文档账户', type: 'header', header: 'X-Token',
    origin: 'https://example.com', credentialSource: 'saved', username: '', secretEnv: '', usage: '' }
  t.mock.method(globalThis, 'fetch', async () => new Response('<main><p>测试 key&amp;value</p></main>', { headers: { 'Content-Type': 'text/html' } }))
  const result = await resolveResource({ ...resource, accountId: account.id }, [account], '.', signal, () => 'key&value')
  assert.equal(result.content, '测试 [REDACTED]')
})
