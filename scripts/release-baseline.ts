import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright-core'
import type { Run, RunRecord } from '../shared/contracts.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { publicRun } from '../server/http/respond.ts'
import { changedWorkspaceFiles, workspaceContents } from '../server/run/file-acceptance.ts'
import { createBackup, prepareRestore } from '../server/storage/backup.ts'
import { readEventPage } from '../server/storage/event-blocks.ts'
import { Store } from '../server/storage/index.ts'

const { values } = parseArgs({ options: {
  run: { type: 'string' }, workspace: { type: 'string' }, browser: { type: 'boolean' },
  port: { type: 'string', default: '4317' }, samples: { type: 'string', default: '3' },
} })
const port = integer(values.port, 1, 65_535)
const samples = integer(values.samples, 1, 10)
if (values.browser && !values.run) throw new Error('浏览器首开基线需要 --run')
if (values.run && !/^[a-z\d-]{1,100}$/i.test(values.run)) throw new Error('请指定有效的任务 ID')
const origin = `http://127.0.0.1:${port}`

function integer(value: string, min: number, max: number) {
  const number = Number(value)
  if (!/^\d+$/.test(value) || !Number.isInteger(number) || number < min || number > max) throw new Error(`请输入 ${min} 到 ${max} 的整数`)
  return number
}

function milliseconds(start: number) { return Number((performance.now() - start).toFixed(1)) }

function distribution(times: number[]) {
  const sorted = [...times].sort((left, right) => left - right)
  return { samples: sorted.length, p50Ms: sorted[Math.ceil(sorted.length / 2) - 1], maxMs: sorted.at(-1) }
}

async function configuredData() {
  const response = await fetch(`${origin}/api/preferences`, { redirect: 'error', signal: AbortSignal.timeout(3000) })
  if (!response.ok) throw new Error(`无法读取运行中服务的偏好 · HTTP ${response.status}`)
  const result = await response.json() as { dataDirectory: string }
  return realpath(result.dataDirectory)
}

async function historyBaseline(runId: string) {
  const db = new DatabaseSync(join(await configuredData(), 'workbench.sqlite'), { readOnly: true })
  try {
    db.exec('PRAGMA query_only = ON; BEGIN')
    const row = db.prepare('SELECT json FROM runs WHERE id = ?').get(runId)
    if (!row) throw new Error('找不到用于基线对比的任务')
    const run = JSON.parse(String(row.json)) as Run
    if (run.archivedAt || run.status !== 'succeeded') throw new Error('请选择已完成且任务记录可打开的任务')
    const cursor = Number(db.prepare('SELECT max(seq) AS seq FROM run_events WHERE run_id = ?').get(runId)?.seq ?? 0)
    const snapshotBytes = Buffer.byteLength(JSON.stringify({ record: publicRun(run, true), cursor }))
    const overviewReplay = readEventPage(db, runId, cursor, 100, { kinds: ['state', 'turn'] })
    let after = 0
    let historicalEvents = 0
    let historicalEventBytes = 0
    const started = performance.now()
    // Page through the same history a classic task-detail subscription would receive.
    const eventLimit = 50_000
    while (historicalEvents < eventLimit) {
      const page = readEventPage(db, runId, after, Math.min(500, eventLimit - historicalEvents))
      if (!page.length) break
      for (const event of page) historicalEventBytes += Buffer.byteLength(JSON.stringify(event))
      historicalEvents += page.length
      after = page.at(-1)!.seq
    }
    const historyDecodeMs = milliseconds(started)
    const latest = db.prepare(`SELECT seq, json_extract(json, '$.stageIndex') AS stage, json_extract(json, '$.attempt') AS attempt
      FROM run_events WHERE run_id = ? AND json_extract(json, '$.kind') = 'turn' AND json_extract(json, '$.name') = 'started'
      ORDER BY seq DESC LIMIT 1`).get(runId)
    let latestTurnEvents: number | undefined
    if (latest) {
      const through = db.prepare(`SELECT min(seq) AS seq FROM run_events WHERE run_id = ? AND seq > ?
        AND json_extract(json, '$.kind') = 'turn' AND json_extract(json, '$.name') = 'finished' AND json_extract(json, '$.data.turn') = ?`)
        .get(runId, Number(latest.seq), Number(latest.seq))?.seq
      latestTurnEvents = readEventPage(db, runId, Number(latest.seq) - 1, eventLimit, {
        stage: Number(latest.stage), attempt: Number(latest.attempt),
        through: through == null ? undefined : Number(through), kinds: ['state', 'system', 'turn', 'input', 'agent_text', 'test_result'],
      }).length
    }
    return { runId, historicalEvents, historicalEventBytes, capped: historicalEvents === eventLimit,
      historyDecodeMs, overviewSnapshotBytes: snapshotBytes, overviewReplayEvents: overviewReplay.length, latestTurnEvents }
  } finally { db.close() }
}

async function browserBaseline(runId: string) {
  const probe = await fetch(`${origin}/api/runs/${runId}?view=1`, { redirect: 'error', signal: AbortSignal.timeout(5000) })
  if (!probe.ok || !('record' in (await probe.json() as RunRecord | { record: RunRecord }))) {
    await probe.body?.cancel().catch(() => {})
    throw new Error('当前服务尚未加载按需读取接口，浏览器首开基线需要由你重启服务后复跑')
  }
  const executablePath = process.env.OCTODAY_BROWSER || process.env.FRONT_DAY_BROWSER || [
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].find(existsSync)
  const browser = await chromium.launch({ executablePath, headless: true })
  const openMs: number[] = []
  try {
    for (let index = 0; index < samples; index++) {
      const page = await browser.newPage()
      try {
        const started = performance.now()
        await page.goto(`${origin}/#/runs/${runId}`, { waitUntil: 'domcontentloaded', timeout: 20_000 })
        await page.getByRole('region', { name: '变更与验证' }).waitFor({ timeout: 20_000 })
        openMs.push(milliseconds(started))
      } finally { await page.close() }
    }
  } finally { await browser.close() }
  return { runId, overviewVisible: distribution(openMs) }
}

async function workspaceBaseline(directory: string) {
  const cold: number[] = []
  const comparison: number[] = []
  let files = 0
  let scope = ''
  const changes: number[] = []
  const signal = new AbortController().signal
  for (let index = 0; index < samples; index++) {
    let started = performance.now()
    const before = await workspaceContents(directory, signal)
    cold.push(milliseconds(started))
    if (!before.files) throw new Error(`工作区基线读取失败 · ${before.reason}`)
    started = performance.now()
    const after = await workspaceContents(directory, signal, before)
    if (!after.files) throw new Error(`工作区二次核对失败 · ${after.reason}`)
    changes.push(changedWorkspaceFiles(before.files, after.files).length)
    comparison.push(milliseconds(started))
    scope = after.scope
    files = after.files.size
  }
  return { scope, files, snapshots: distribution(cold), comparisons: distribution(comparison), changes }
}

async function recoveryBaseline() {
  const parent = await realpath(tmpdir())
  const directory = await mkdtemp(join(parent, 'octoday-baseline-'))
  const backupMs: number[] = []
  const restoreMs: number[] = []
  let databaseBytes = 0
  try {
    const active = join(directory, 'source')
    const store = new Store(join(active, 'workbench.sqlite'))
    try {
      const project = store.saveConfig('projects', { name: '恢复基线样本', directory: active, description: '', testCommand: null })
      store.saveModelApi({ provider: 'openai', model: 'synthetic-baseline' }, 'synthetic-key')
      const date = '2026-01-01T00:00:00.000Z'
      const run: Run = { id: 'restore-baseline', title: '合成任务', brief: '', project, templateName: '', stages: [], resources: [], accounts: [],
        status: 'running', started: true, stageIndex: 0, pending: [], attempts: [], createdAt: date, updatedAt: date }
      store.saveRun(run)
      for (let index = 0; index < 4000; index++) store.appendOutput(run, 'agent_text', 'chunk', { text: randomBytes(512).toString('base64') })
      store.saveRun({ ...run, status: 'succeeded' })
      for (let index = 0; index < samples; index++) {
        const started = performance.now()
        const backup = await createBackup(store, directory, { ...defaultPreferences, dataDirectory: active })
        backupMs.push(milliseconds(started))
        databaseBytes = (await stat(join(backup.directory, 'workbench.sqlite'))).size
        const restoreStart = performance.now()
        const restored = await prepareRestore(backup.directory, directory)
        if (restored.counts.projects !== 1 || restored.counts.runs !== 1 || restored.counts.credentials !== 1 || !restored.counts.templates) {
          throw new Error('恢复验证未找到样本项目、任务、模板或凭据')
        }
        restoreMs.push(milliseconds(restoreStart))
      }
    } finally { store.close() }
    return { databaseBytes, syntheticEvents: 4000, backup: distribution(backupMs), restore: distribution(restoreMs) }
  } finally {
    // Only remove the fresh directory owned by this command.
    if (dirname(directory) === parent && basename(directory).startsWith('octoday-baseline-')) {
      await rm(directory, { recursive: true, force: true, maxRetries: 4 })
    }
  }
}

const report: Record<string, unknown> = { schema: 1, node: process.version, platform: process.platform }
const checks = [
  ...(values.run ? [['history', () => historyBaseline(values.run!)] as const] : []),
  ...(values.browser ? [['browser', () => browserBaseline(values.run!)] as const] : []),
  ...(values.workspace ? [['workspace', () => workspaceBaseline(resolve(values.workspace!))] as const] : []),
  ['recovery', recoveryBaseline] as const,
]
for (const [name, check] of checks) {
  try { report[name] = await check() }
  catch (error) {
    report[name] = { error: error instanceof Error ? error.message : String(error) }
    process.exitCode = 1
  }
}
console.log(JSON.stringify(report, null, 2))
