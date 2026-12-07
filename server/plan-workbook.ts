import type { Cell, Worksheet } from 'exceljs'
import { maxPlanWorkbookBytes, planReportFields } from '../shared/plans.ts'
import type { PlanDates } from '../shared/plans.ts'
import { HttpError } from './errors.ts'

export type ReportField = (typeof planReportFields)[number]
export type ReportTaskRow = { title: string; id: string; status: string; dueDate?: string; checks: string[] }
export type ReportPlanRow = PlanDates & { project: string; name: string; status: string }
export const reportPlaceholder = new RegExp(`{{\\s*(${planReportFields.join('|')})\\s*}}`, 'g')

export async function readReportWorkbook(base64: string) {
  const { default: ExcelJS } = await import('exceljs')
  const workbook = new ExcelJS.Workbook()
  const bytes = Buffer.from(base64, 'base64')
  if (bytes.byteLength > maxPlanWorkbookBytes) throw new HttpError(400, 'Excel 模板不能超过 1 MB')
  try { await workbook.xlsx.load(Uint8Array.from(bytes).buffer) }
  catch { throw new HttpError(400, '无法读取 Excel 模板，请上传有效的 .xlsx 文件') }
  const cells: { cell: Cell; text: string }[] = []
  const fields = new Set<ReportField>()
  for (const sheet of workbook.worksheets) sheet.eachRow(row => row.eachCell(cell => {
    if (cell.master !== cell || typeof cell.value !== 'string') return
    const matches = [...cell.value.matchAll(reportPlaceholder)]
    if (!matches.length) return
    for (const match of matches) fields.add(match[1] as ReportField)
    cells.push({ cell, text: cell.value })
  }))
  return { workbook, cells, fields }
}

export function fillReportWorkbook(source: Awaited<ReturnType<typeof readReportWorkbook>>, values: Record<ReportField, string>) {
  for (const { cell, text } of source.cells) {
    const value = text.replace(reportPlaceholder, (_, key: ReportField) => values[key])
    if (value.length > 32_767) throw new HttpError(400, '模板占位符生成的内容超过单元格上限，请缩小统计范围或改用内置模板')
    cell.value = value
    if (value.includes('\n')) cell.alignment = { ...cell.alignment, wrapText: true }
  }
  return source.workbook
}

const excelDate = (date: string) => new Date(`${date}T00:00:00Z`)

export async function defaultReportWorkbook(dates: PlanDates, plans: ReportPlanRow[], groups: { label: string; items: ReportTaskRow[] }[],
  summary: string, origin: string) {
  const { default: ExcelJS } = await import('exceljs')
  const workbook = new ExcelJS.Workbook()
  const report = workbook.addWorksheet('任务总结', { views: [{ showGridLines: false }] })
  report.columns = [{ width: 2 }, { width: 28 }, { width: 24 }, { width: 26 }, { width: 28 }]
  report.mergeCells('B2:E2')
  report.getCell('B2').value = '任务总结'
  report.getCell('B2').font = { name: 'Helvetica Neue', size: 14, bold: true }
  report.getCell('B2').border = { bottom: { style: 'thin', color: { argb: 'FFD4D4D4' } } }
  report.getRow(2).height = 24
  report.getCell('B4').value = '开始日期'
  report.getCell('C4').value = '结束日期'
  report.getCell('B5').value = excelDate(dates.startDate)
  report.getCell('C5').value = excelDate(dates.endDate)
  report.getCell('B5').numFmt = report.getCell('C5').numFmt = 'yyyy-mm-dd'
  report.getRow(7).values = ['', '迭代排期', ...groups.map(group => group.label)]
  report.getRow(8).values = ['', plans.length, ...groups.map(group => group.items.length)]
  if (summary) {
    report.getCell('B10').value = '摘要'
    report.mergeCells('B11:E11')
    report.getCell('B11').value = summary
    report.getCell('B11').alignment = { wrapText: true, vertical: 'top' }
    report.getRow(11).height = Math.min(400, Math.max(36, Math.ceil(summary.length / 50) * 15))
  }

  const table = (name: string, columns: { header: string; width: number; numFmt?: string }[]) => {
    const sheet = workbook.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] })
    sheet.columns = columns.map(({ numFmt, ...column }) => ({ ...column, style: {
      ...(numFmt && { numFmt }), alignment: { vertical: 'middle', wrapText: true }, font: { name: 'Helvetica Neue', size: 10 },
    } }))
    return sheet
  }
  const schedule = table('迭代排期', [{ header: '项目', width: 25 }, { header: '迭代', width: 36 },
    { header: '开始日期', width: 16, numFmt: 'yyyy-mm-dd' }, { header: '结束日期', width: 16, numFmt: 'yyyy-mm-dd' }, { header: '当前计划状态', width: 18 }])
  for (const plan of plans) schedule.addRow([plan.project, plan.name, excelDate(plan.startDate), excelDate(plan.endDate), plan.status])
  const tasks = table('任务明细', [{ header: '分组', width: 20 }, { header: '任务', width: 48 }, { header: '状态', width: 24 },
    { header: '交付日期', width: 16, numFmt: 'yyyy-mm-dd' }, { header: '验证结果', width: 40 }])
  for (const { label, items } of groups) for (const item of items) {
    const row = tasks.addRow([label, { text: item.title, hyperlink: `${origin}/#/runs/${encodeURIComponent(item.id)}` }, item.status,
      item.dueDate ? excelDate(item.dueDate) : undefined, item.checks.join('、')])
    row.getCell(2).font = { name: 'Helvetica Neue', size: 10, color: { argb: 'FF1E5590' }, underline: true }
  }
  for (const [sheet, row] of [[report, 4], [report, 7], [schedule, 1], [tasks, 1]] as [Worksheet, number][]) {
    sheet.getRow(row).eachCell(cell => {
      if (!cell.value) return
      cell.font = { name: 'Helvetica Neue', size: 10, bold: true }
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F2F2' } }
    })
  }
  schedule.autoFilter = 'A1:E1'
  tasks.autoFilter = 'A1:E1'
  return workbook
}
