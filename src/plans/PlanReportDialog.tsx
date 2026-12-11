import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Download } from 'lucide-react'
import type { Catalog } from '../../shared/contracts.ts'
import { maxPlanWorkbookBytes, planReportDates, planReportFields, planWorkbookMime } from '../../shared/plans.ts'
import type { PlanReport, PlanReportPreset } from '../../shared/plans.ts'
import { maxOptimizationInput } from '../../shared/prompt-optimizer.ts'
import { request } from '../api.ts'
import { Dialog, DisclosureSummary, ErrorLine, ExecutorOptions, Field, message } from '../components/ui.tsx'

export function PlanReportDialog({ catalog, month, today, initialIteration, close }: {
  catalog: Catalog; month: string; today: string; initialIteration?: string; close: () => void
}) {
  const [preset, setPreset] = useState<PlanReportPreset>('month')
  const [dates, setDates] = useState(() => planReportDates('month', today, month))
  const [filter, setFilter] = useState(() => ({ iterationId: initialIteration ?? '',
    projectId: catalog.iterations.find(item => item.id === initialIteration)?.projectId ?? '' }))
  const [executorId, setExecutorId] = useState('')
  const [summaryPrompt, setSummaryPrompt] = useState('')
  const [uploaded, setUploaded] = useState<{ name: string; value: string; format: 'xlsx' | 'markdown' } | null>(null)
  const [uploading, setUploading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [report, setReport] = useState<PlanReport>()
  const uploadVersion = useRef(0)

  async function upload(file?: File) {
    const version = ++uploadVersion.current
    setUploaded(null)
    setError('')
    if (!file) { setUploading(false); return }
    setUploading(true)
    try {
      const format = /\.xlsx$/i.test(file.name) ? 'xlsx' : 'markdown'
      if (!/\.(xlsx|md)$/i.test(file.name) || !file.size) throw new Error('请选择有效的 .xlsx 或 .md 模板')
      let value: string
      if (format === 'xlsx') {
        if (file.size > maxPlanWorkbookBytes) throw new Error('Excel 模板不能超过 1 MB')
        value = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result).split(',')[1])
          reader.onerror = () => reject(new Error('无法读取 Excel 模板'))
          reader.readAsDataURL(file)
        })
      } else {
        if (file.size > 160_000) throw new Error('Markdown 模板不能超过 160 KB')
        value = (await file.text()).trim()
        if (!value || value.length > 40_000) throw new Error('模板正文须为 1 至 40000 个字符')
      }
      if (version === uploadVersion.current) setUploaded({ name: file.name, value, format })
    } catch (error) {
      if (version === uploadVersion.current) setError(message(error))
    } finally { if (version === uploadVersion.current) setUploading(false) }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || uploading) return
    setBusy(true)
    setError('')
    setReport(undefined)
    try {
      setReport(await request<PlanReport>('/plans/report', 'POST', {
        ...dates, projectId: filter.projectId || undefined, iterationId: filter.iterationId || undefined,
        executorId: executorId || undefined, summaryPrompt: executorId ? summaryPrompt.trim() || undefined : undefined,
        ...(uploaded?.format === 'xlsx' ? { workbookTemplate: uploaded.value } : { template: uploaded?.value }),
      }))
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }

  function download() {
    if (!report) return
    const blob = report.format === 'xlsx'
      ? new Blob([Uint8Array.from(atob(report.workbook), char => char.charCodeAt(0))], { type: planWorkbookMime })
      : new Blob([report.markdown], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = report.filename
    document.body.append(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return <Dialog title="导出任务总结" wide onClose={close}>
    <form className="edit-form" onSubmit={submit} onChange={() => setReport(undefined)}>
      <div className="dialog-body">
        <Field label="统计范围"><select value={preset} disabled={busy} onChange={event => {
          const value = event.target.value as PlanReportPreset
          setPreset(value)
          if (value !== 'custom') setDates(planReportDates(value, today, month))
        }}>
          <option value="week">本周截至今天</option><option value="previous-week">上周</option>
          <option value="month">当前查看月份</option><option value="custom">自定义日期</option>
        </select></Field>
        <div className="form-columns">
          <Field label="开始日期"><input type="date" value={dates.startDate} required readOnly={preset !== 'custom'} disabled={busy}
            onChange={event => setDates({ ...dates, startDate: event.target.value })} /></Field>
          <Field label="结束日期"><input type="date" value={dates.endDate} required min={dates.startDate} readOnly={preset !== 'custom'} disabled={busy}
            onChange={event => setDates({ ...dates, endDate: event.target.value })} /></Field>
          <Field label="项目"><select value={filter.projectId} disabled={busy} onChange={event => setFilter({ projectId: event.target.value, iterationId: '' })}>
            <option value="">全部项目</option>{catalog.projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></Field>
          <Field label="迭代"><select value={filter.iterationId} disabled={busy} onChange={event => setFilter({ ...filter, iterationId: event.target.value })}>
            <option value="">全部迭代及项目直属任务</option>{catalog.iterations.filter(item => !filter.projectId || item.projectId === filter.projectId)
              .map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></Field>
        </div>
        <details className="optional-fields">
          <DisclosureSummary>高级选项{uploaded && <span className="chip">自定义模板</span>}{executorId && <span className="chip">使用总结执行器</span>}</DisclosureSummary>
          <div className="optional-body">
            <Field label="上传模板（可选）" detail={`支持 Excel 或 Markdown。可用占位符 ${planReportFields.map(key => `{{${key}}}`).join('、')}`}>
              <input type="file" accept={`.xlsx,${planWorkbookMime},.md,text/markdown`} disabled={busy} onChange={event => void upload(event.target.files?.[0])} />
            </Field>
            {uploaded && <div className="action-row"><span className="caption">{uploaded.name}</span>
              <button className="button compact" type="button" disabled={busy} onClick={event => {
                const file = event.currentTarget.form?.querySelector<HTMLInputElement>('input[type="file"]')
                if (file) file.value = ''
                setReport(undefined)
                void upload()
              }}>使用内置 Excel 模板</button></div>}
            <Field label="总结执行器（可选）" detail="选择执行器后，会发送任务名称、状态和验收结果以生成摘要。">
              <select value={executorId} disabled={busy} onChange={event => setExecutorId(event.target.value)}>
                <option value="">直接使用任务记录</option><ExecutorOptions catalog={catalog} purpose="optimization" />
              </select>
            </Field>
            {executorId && <Field label="总结提示词（可选）">
              <textarea rows={3} maxLength={maxOptimizationInput} value={summaryPrompt} disabled={busy}
                placeholder="例如：按项目归纳成果，突出未解决的阻塞和下一步。" onChange={event => setSummaryPrompt(event.target.value)} />
            </Field>}
          </div>
        </details>
        <ErrorLine text={error} />
        {report?.warning && <p className="caption" role="status">{report.warning}</p>}
        {report && <Field label="内容预览"><textarea className="mono" readOnly rows={12} value={report.markdown} /></Field>}
      </div>
      <div className="dialog-footer">
        <button type="button" className="button" onClick={close}>关闭</button>
        <button type="submit" className="button" disabled={busy || uploading}>{busy ? '正在生成…' : '生成预览'}</button>
        <button type="button" className="button primary" disabled={!report || busy} onClick={download}><Download size={15} />{uploaded?.format === 'markdown' ? '下载 Markdown' : '下载 Excel'}</button>
      </div>
    </form>
  </Dialog>
}
