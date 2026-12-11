import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Attempt, Run } from '../shared/contracts.ts'
import { splitHandoff } from '../shared/continuations.ts'
import { publicRun } from '../server/http/respond.ts'
import { saveHandoff } from '../server/run/continuation-context.ts'

const handoff = { changes: '改完入口', constraints: '沿用旧接口', files: 'src/a.ts', verification: '用例通过' }
const wrap = (value: unknown, before = '说明', after = '结束') =>
  `${before}\n\n<front-day-handoff>${JSON.stringify(value)}</front-day-handoff>\n\n${after}`

test('交接块兼容新标记和历史标记，并要求起止标记配对', () => {
  const legacy = wrap(handoff)
  assert.deepEqual(splitHandoff(legacy.replaceAll('front-day-handoff', 'octoday-handoff')), splitHandoff(legacy))
  const mismatched = legacy.replace('<front-day-handoff>', '<octoday-handoff>')
  assert.deepEqual(splitHandoff(mismatched), { text: mismatched })
})

test('交接块支持文件数组并保留块外正文', () => {
  const result = splitHandoff(wrap({ ...handoff, files: ['src/a.ts', 'src/b.ts'] }))
  assert.deepEqual(result.handoff, { ...handoff, files: 'src/a.ts、src/b.ts' })
  assert.match(result.text, /^说明[\s\S]*结束$/)
  assert.doesNotMatch(result.text, /front-day-handoff|"changes"/)
})

test('交接块兼容代码围栏，四项都支持字符串数组', () => {
  const text = `说明\n\n<front-day-handoff>\n\`\`\`json\n${JSON.stringify({
    changes: ['改完入口', '补测试'], constraints: ['沿用旧接口'], files: [], verification: ['用例通过'],
  })}\n\`\`\`\n</front-day-handoff>`
  assert.deepEqual(splitHandoff(text), {
    text: '说明',
    handoff: { changes: '改完入口、补测试', constraints: '沿用旧接口', files: '', verification: '用例通过' },
  })
})

test('类型不符合的交接块原样保留', () => {
  for (const files of [1, { path: 'src/a.ts' }, ['src/a.ts', 1], null]) {
    const text = wrap({ ...handoff, files })
    assert.deepEqual(splitHandoff(text), { text })
  }
  for (const key of ['changes', 'constraints', 'verification'] as const) {
    const text = wrap({ ...handoff, [key]: 1 })
    assert.deepEqual(splitHandoff(text), { text })
  }
})

test('没有交接块或不含有效 JSON 时不改动正文', () => {
  assert.deepEqual(splitHandoff('只有说明'), { text: '只有说明' })
  assert.deepEqual(splitHandoff('<front-day-handoff>不是 JSON</front-day-handoff>'),
    { text: '<front-day-handoff>不是 JSON</front-day-handoff>' })
})

test('保存交接时把文件数组写成字符串正文', () => {
  const attempt = {} as Attempt
  const output = saveHandoff(attempt, wrap({ ...handoff, files: ['src/a.ts', 'src/b.ts'] }))
  assert.equal(attempt.handoff?.files, 'src/a.ts、src/b.ts')
  assert.doesNotMatch(output, /front-day-handoff|"changes"/)
})

test('长输出预览先解析交接再截断，避免尾部交接块丢失', () => {
  const block = `<front-day-handoff>${JSON.stringify({ ...handoff, files: ['src/a.ts', 'src/b.ts'] })}</front-day-handoff>`
  const run = { id: 'run', attempts: [[{ number: 1, status: 'succeeded', output: `${'A'.repeat(12_100)}\n\n${block}` }]] } as unknown as Run
  const attempt = (publicRun(run, true) as Run).attempts[0][0]
  assert.equal(attempt.handoff?.files, 'src/a.ts、src/b.ts')
  assert.ok((attempt.output ?? '').length <= 12_000)
  assert.doesNotMatch(attempt.output ?? '', /front-day-handoff/)
})
