import assert from 'node:assert/strict'
import { test } from 'node:test'
import { allowsFetchMetadata } from '../server/http/fetch-metadata.ts'

const index = '/api/runs/run-id/context'
const detail = `${index}/resource%3Aresource-id`
const click = {
  'sec-fetch-site': 'cross-site',
  'sec-fetch-mode': 'navigate',
  'sec-fetch-dest': 'document',
  'sec-fetch-user': '?1',
}

test('任务资料链接允许本机终端、地址栏和主动打开的浏览器标签页', () => {
  for (const pathname of [index, detail]) {
    for (const headers of [{}, { 'sec-fetch-site': 'none' }, { 'sec-fetch-site': 'same-origin' }, click,
      { ...click, 'sec-fetch-site': 'same-site' }]) {
      assert.equal(allowsFetchMetadata({ method: 'GET', headers }, pathname), true)
    }
  }
})

test('跨站请求仍然需要主动打开资料页面', () => {
  for (const headers of [{ ...click, 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' },
    { ...click, 'sec-fetch-dest': 'iframe' }, { ...click, 'sec-fetch-user': undefined }]) {
    assert.equal(allowsFetchMetadata({ method: 'GET', headers }, detail), false)
  }
  assert.equal(allowsFetchMetadata({ method: 'POST', headers: click }, detail), false)
  for (const pathname of ['/api/runs/run-id', '/api/runs/run-id/handoff', `${detail}/extra`, '/mcp/workspace']) {
    assert.equal(allowsFetchMetadata({ method: 'GET', headers: click }, pathname), false)
  }
})
