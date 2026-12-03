import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { createDesktopNotifier } from '../server/desktop-notifications.ts'
import { Store } from '../server/storage/index.ts'
import { TaskNotificationDelivery } from '../server/task-notification-delivery.ts'
import { Workflow } from '../server/run/workflow.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { taskNotificationPath } from '../shared/task-notifications.ts'
import type { TaskNotification } from '../shared/task-notifications.ts'

test('任务通知持久化、审批独立显示、审批解决后移除并区分验收失败', async t => {
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: '示例', directory: process.cwd(), description: '', testCommand: null })
  const engine = store.saveConfig('engines', { name: 'Cursor', provider: 'cursor', executable: '', mode: 'agent', model: '' })
  const run = await workflow.dispatch({ requestId: randomUUID(), projectId: project.id, engineId: engine.id, goal: '整理报名', brief: '', start: false })
  assert.deepEqual(store.listTaskNotices(), [])
  run.status = 'waiting_approval'
  run.pending = [{ id: 'approve:1', type: 'approval', title: '授权', detail: '内部请求内容' }]
  store.saveRun(run)
  const [approval] = store.listTaskNotices()
  assert.equal(approval.label, '等待授权')
  assert.equal(approval.detail, undefined)
  assert.match(taskNotificationPath(approval), /interaction=approve%3A1$/)
  run.pending.push({ id: 'approve:2', type: 'approval', title: '授权', detail: '' })
  store.saveRun(run)
  assert.deepEqual(store.listTaskNotices().map(item => item.interactionId), ['approve:2', 'approve:1'])
  run.pending = []
  run.status = 'waiting_stage'
  store.saveRun(run)
  assert.deepEqual(store.listTaskNotices().map(item => item.label), ['等待放行'])

  run.status = 'succeeded'
  run.attempts[0] = [{ number: 1, status: 'succeeded', startedAt: run.createdAt, acceptance: { status: 'failed', message: '测试失败' } }]
  store.saveRun(run)
  store.saveRun(run)
  assert.deepEqual(store.listTaskNotices().map(({ kind, label }) => ({ kind, label })), [{ kind: 'failed', label: '执行结束，验收需处理' }])
  run.attempts[0].push({ number: 2, status: 'succeeded', startedAt: run.createdAt, acceptance: { status: 'passed', message: '' } })
  store.saveRun(run)
  assert.deepEqual(store.listTaskNotices().map(item => item.kind), ['completed', 'failed'])

  run.status = 'failed'
  run.error = 'Agent 请求超时 · session/load'
  run.attempts[0].push({ number: 3, status: 'failed', startedAt: run.createdAt })
  store.saveRun(run)
  const [failure] = store.listTaskNotices()
  assert.equal(failure.label, '任务失败')
  assert.equal(failure.detail, run.error)
  assert.match(taskNotificationPath(failure), /execution=timeline$/)
})

test('任务通知在前台确认后只发站内提醒，后台和关页时走系统通知', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const desktop: number[] = []
  const received: number[] = []
  const delivery = new TaskNotificationDelivery(notice => desktop.push(notice.id))
  const close = delivery.connect('tab', (event, notice) => {
    if (event === 'delivery' && !Array.isArray(notice)) received.push(notice.id)
    return true
  })
  const notice: TaskNotification = { id: 1, runId: randomUUID(), at: '', title: '任务', label: '等待授权', kind: 'action' }
  delivery.report('tab', 1, true)
  delivery.publish([notice], [notice])
  t.mock.timers.tick(250)
  assert.deepEqual(received, [1])
  assert.equal(delivery.report('tab', 2, true, 1), true)
  t.mock.timers.tick(1800)
  assert.deepEqual(desktop, [])

  delivery.report('tab', 4, false)
  delivery.report('tab', 3, true)
  const background = { ...notice, id: 2 }
  delivery.publish([background], [background])
  t.mock.timers.tick(250)
  delivery.report('tab', 5, true)
  const closed = { ...notice, id: 3 }
  delivery.publish([closed], [closed])
  close()
  t.mock.timers.tick(250)
  assert.deepEqual(desktop, [2, 3])

  delivery.connect('stale', () => true)
  delivery.report('stale', 1, true)
  const missingAck = { ...notice, id: 4 }
  delivery.publish([missingAck], [missingAck])
  t.mock.timers.tick(250)
  t.mock.timers.tick(1800)
  assert.deepEqual(desktop, [2, 3, 4])
  const resolved = { ...notice, id: 5 }
  delivery.publish([resolved], [resolved])
  delivery.publish([])
  t.mock.timers.tick(2500)
  assert.deepEqual(desktop, [2, 3, 4])
})

const desktopNotice: TaskNotification = { id: 1, at: '', runId: 'task-1', title: '--草稿 <代码> & 引号\0', label: '等待授权', kind: 'action', interactionId: 'approve:1' }
const desktopOrigin = 'http://127.0.0.1:4317'
const desktopTaskUrl = `${desktopOrigin}/#/runs/task-1?interaction=approve%3A1`

test('macOS 优先使用可打开任务的通知程序，缺少时使用系统 AppleScript', async () => {
  const calls: Array<[string, string[]]> = []
  const installed = createDesktopNotifier('darwin', async (file, args) => { calls.push([file, args]); return '' })
  await installed(desktopNotice, desktopOrigin)
  assert.deepEqual(calls, [['terminal-notifier', ['-title', 'Front Day · 等待授权', '-message', '--草稿 <代码> & 引号', '-open', desktopTaskUrl]]])

  const builtIn = createDesktopNotifier('darwin', async (file, args) => {
    if (file === 'terminal-notifier') throw Object.assign(new Error(), { code: 'ENOENT' })
    calls.push([file, args])
    return ''
  })
  await builtIn(desktopNotice, desktopOrigin)
  const [program, args] = calls[1]
  assert.equal(program, '/usr/bin/osascript')
  assert.match(args[1], /display notification \(item 2 of argv\)/)
  assert.deepEqual(args.slice(2), ['--', 'Front Day · 等待授权', '--草稿 <代码> & 引号'])
})

test('Linux 在支持时附加打开任务操作，旧版 notify-send 仍可显示通知', async () => {
  const calls: string[][] = []
  const opened: string[] = []
  const modern = createDesktopNotifier('linux', async (file, args) => {
    assert.equal(file, 'notify-send')
    calls.push(args)
    return args[0] === '--help' ? '  -A, --action=TEXT\n  -a, --app-name=NAME' : 'front-day-open\n'
  }, url => opened.push(url))
  await Promise.all([modern(desktopNotice, desktopOrigin), modern(desktopNotice, desktopOrigin)])
  assert.deepEqual(calls, [['--help'], ...Array.from({ length: 2 }, () => [
    '--expire-time=10000', '--app-name=Front Day', '--action=front-day-open=打开任务', '--', 'Front Day · 等待授权', '--草稿 &lt;代码&gt; &amp; 引号',
  ])])
  assert.deepEqual(opened, [desktopTaskUrl, desktopTaskUrl])

  const legacy = createDesktopNotifier('linux', async (_file, args) => { calls.push(args); return '' }, () => assert.fail('旧版不支持通知操作'))
  await legacy(desktopNotice, desktopOrigin)
  assert.deepEqual(calls.at(-1), ['--expire-time=10000', '--', 'Front Day · 等待授权', '--草稿 &lt;代码&gt; &amp; 引号'])
})
