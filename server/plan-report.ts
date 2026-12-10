import { promptInstructions, promptTemplateDetail } from './prompts/templates.ts'
import type { z } from 'zod'
import { isApiExecutor, statusLabels, terminalStatuses } from '../shared/contracts.ts'
import { planStatusLabels } from '../shared/plans.ts'
import { deliveryCounts, deliveryLabel } from '../shared/task-review.ts'
import type { PlanReport } from '../shared/plans.ts'
import type { planReportSchema } from '../shared/schemas.ts'
import { generateModelText } from './executors/api/model.ts'
import { HttpError } from './errors.ts'
import { defaultReportWorkbook, fillReportWorkbook, readReportWorkbook, reportPlaceholder } from './plan-workbook.ts'
import type { ReportField, ReportTaskRow } from './plan-workbook.ts'
import { generateLocalText } from './prompts/local.ts'
import type { Store } from './storage/index.ts'
import { taskChainDelivery } from './run/task-delivery.ts'

type ReportInput = z.infer<typeof planReportSchema>
const template = `# 任务总结

{{range}}

## 计划与交付概况
{{plans}}

{{summary}}

## 已完成事项及验证结果
{{completed}}

## 进行中与阻塞事项
{{ongoing}}

## 下一步
{{next}}`
const acceptanceLabels = { passed: '验收通过', failed: '验收未通过', blocked: '验收受阻', unchecked: '未验收' }
const localBoundary = (date: string, offset = 0) => {
  const time = new Date(`${date}T00:00:00`)
  time.setDate(time.getDate() + offset)
  return time.toISOString()
}
const markdownText = (value: string) => value.replace(/\s+/g, ' ').replace(/[\\`*_{}\[\]()<>#+!|~]/g, '\\$&')

export async function buildPlanReport(store: Store, input: ReportInput, origin: string): Promise<PlanReport> {
  const format = input.template ?? template
  const workbookTemplate = input.workbookTemplate ? await readReportWorkbook(input.workbookTemplate) : undefined
  const fields = workbookTemplate ? [...workbookTemplate.fields] : [...format.matchAll(reportPlaceholder)].map(match => match[1])
  if (!fields.some(field => field !== 'range' && field !== 'summary')) {
    throw new HttpError(400, '模板至少需要一个内容占位符，如 {{plans}} 或 {{completed}}')
  }
  const projects = new Map(store.listConfig('projects').map(project => [project.id, project.name]))
  const iterations = store.listConfig('iterations').filter(({ schedule, id, projectId }) =>
    schedule && schedule.startDate <= input.endDate && schedule.endDate >= input.startDate
      && (!input.projectId || projectId === input.projectId) && (!input.iterationId || id === input.iterationId))
  const from = localBoundary(input.startDate)
  const until = localBoundary(input.endDate, 1)
  const completed: ReportTaskRow[] = []
  const ongoing: ReportTaskRow[] = []
  const next: ReportTaskRow[] = []
  const records = store.planReportRuns(iterations.map(item => item.id), from, until, input)
  const groups = new Map<string, typeof records>()
  for (const record of records) {
    const group = groups.get(record.rootId)
    if (group) group.push(record)
    else groups.set(record.rootId, [record])
  }
  for (const group of groups.values()) {
    const [{ title, run, status, dueDate, rootId }] = group
    const changedInRange = group.some(record => record.changedInRange)
    const attempts = group.flatMap(record => record.run.attempts.flat())
    const checks = attempts.filter(attempt => attempt.endedAt && attempt.endedAt >= from && attempt.endedAt < until)
      .flatMap(attempt => [attempt.acceptance && acceptanceLabels[attempt.acceptance.status],
        attempt.test?.code != null && `测试退出码 ${attempt.test.code}`,
        attempt.test?.signal && `测试收到中断信号 ${attempt.test.signal}`].filter((value): value is string => !!value))
    const root = group.find(record => record.run.id === rootId)?.run ?? run
    const delivery = taskChainDelivery(root, group.map(record => record.run), run)
    const { remaining, blockedStages } = deliveryCounts(delivery)
    const needsReview = !!(remaining || blockedStages)
    const statusLabel = status === 'succeeded' ? `已执行 · ${deliveryLabel(delivery)}` : statusLabels[status]
    const item = { id: run.id, title, status: statusLabel, dueDate, checks: [...new Set(checks)] }
    if (status === 'succeeded' && !needsReview) {
      if (changedInRange) completed.push(item)
    } else if (status === 'succeeded') {
      ongoing.push(item)
    } else if (status === 'saved' || terminalStatuses.has(status)) {
      if (status === 'saved' || changedInRange) next.push(item)
    } else ongoing.push(item)
  }

  const list = (items: ReportTaskRow[]) => items.map(item =>
    `- [${markdownText(item.title)}](${origin}/#/runs/${encodeURIComponent(item.id)}) · ${item.status}${item.dueDate ? ` · ${item.dueDate} 交付` : ''}${item.checks.length ? ` · ${item.checks.join('、')}` : ''}`)
    .join('\n') || '暂无。'
  const plans = iterations.map(item => ({ ...item.schedule!, project: projects.get(item.projectId) ?? '项目', name: item.name,
    status: planStatusLabels[item.schedule!.status] }))
  const planText = plans.map(item => `- ${markdownText(item.project)} / ${markdownText(item.name)} · `
    + `${item.startDate} 至 ${item.endDate} · ${item.status}（当前）`).join('\n') || '本期没有迭代排期。'
  let summary = ''
  let warning: string | undefined
  if (input.executorId && [...completed, ...ongoing, ...next].length) {
    try {
      const executor = store.getExecutor(input.executorId, 'optimization')
      if (!executor) throw new Error('执行器不可用')
      const facts = JSON.stringify({ summaryPrompt: input.summaryPrompt || undefined, completed, ongoing, next },
        (key, value) => key === 'id' ? undefined : value)
      const version = promptTemplateDetail(store, 'plan-summary').effective
      const instructions = promptInstructions('plan-summary', version)
      summary = (isApiExecutor(executor)
        ? await generateModelText(executor, store.modelApiKey(executor.id), facts, instructions, { tokens: 1600 })
        : await generateLocalText(executor, store.listConfig('accounts').map(account => account.secretEnv), facts, instructions)).trim()
      if (!summary) throw new Error('总结为空')
    } catch {
      warning = '执行器未能生成总结，已根据任务记录生成可下载的版本。'
    }
  }
  const values: Record<ReportField, string> = {
    range: `${input.startDate} 至 ${input.endDate}`, plans: planText, completed: list(completed), ongoing: list(ongoing), next: list(next), summary,
  }
  const markdown = format.replace(reportPlaceholder, (_, key: ReportField) => values[key]).trim()
  const filename = `任务总结-${input.startDate}-${input.endDate}`
  if (input.template) return { format: 'markdown', markdown: summary && !fields.includes('summary') ? `${markdown}\n\n## 摘要\n${summary}` : markdown,
    filename: `${filename}.md`, warning }
  const taskGroups = [{ label: '已完成', items: completed }, { label: '进行中与阻塞', items: ongoing }, { label: '下一步', items: next }]
  const cellTasks = (items: ReportTaskRow[]) => items.map(item => [item.title, item.status,
    item.dueDate && `${item.dueDate} 交付`, ...item.checks].filter(Boolean).join(' · ')).join('\n') || '暂无。'
  const workbook = workbookTemplate
    ? fillReportWorkbook(workbookTemplate, {
      ...values, plans: plans.map(item => `${item.project} / ${item.name} · ${item.startDate} 至 ${item.endDate} · ${item.status}`).join('\n') || '本期没有迭代排期。',
      completed: cellTasks(completed), ongoing: cellTasks(ongoing), next: cellTasks(next),
    }) : await defaultReportWorkbook(input, plans, taskGroups, summary, origin)
  if (workbookTemplate && summary && !fields.includes('summary')) {
    let name = '执行摘要'
    for (let index = 2; workbook.getWorksheet(name); index++) name = `执行摘要 ${index}`
    const sheet = workbook.addWorksheet(name)
    sheet.getColumn(1).width = 90
    sheet.getCell('A1').value = summary
    sheet.getCell('A1').alignment = { wrapText: true }
  }
  return { format: 'xlsx', markdown, workbook: Buffer.from(await workbook.xlsx.writeBuffer()).toString('base64'), filename: `${filename}.xlsx`, warning }
}
