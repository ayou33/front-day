import { promptContextLabels } from '../../shared/prompt-context.ts'
import type { PromptContextItem, PromptContextManifest } from '../../shared/prompt-context.ts'
import { DisclosureSummary } from '../components/ui.tsx'

const modeLabels: Record<PromptContextManifest['mode'], string> = {
  fresh: '自动组装提示词', resume: '接着原会话，沿用已有资料并补充本轮更新', custom: '使用手动编辑的提示词',
}

type ContextRow = { id: string; estimated?: PromptContextItem; actual?: PromptContextItem }

function ContextTable({ rows, runId, stage, submitted, showEstimate = false }: {
  rows: ContextRow[]; runId: string; stage: number; submitted: boolean; showEstimate?: boolean
}) {
  return <div className="table-scroll"><table className="scope-table prompt-context-table">
    <thead><tr><th scope="col">资料</th><th scope="col">{submitted ? '本次提交时如何处理' : '预计如何处理'}</th></tr></thead>
    <tbody>{rows.map(({ id, estimated, actual }) => {
      const item = submitted ? actual : estimated
      return <tr key={id}>
        <td><div className="prompt-context-source"><strong>{(actual ?? estimated)?.label}</strong>
          {item?.link && <a className="run-evidence-action" href={`/api/runs/${encodeURIComponent(runId)}/context/${encodeURIComponent(id)}?stage=${stage}`}
            target="_blank" rel="noreferrer">打开资料</a>}</div></td>
        <td>
          {item ? promptContextLabels[item.status] : '本次提交记录中未列出'}
          {item?.detail && <small>{item.detail}</small>}
          {showEstimate && <small>原预计 · {estimated ? promptContextLabels[estimated.status] : '提交前的预览中未列出'}
            {estimated?.detail && estimated.detail !== item?.detail && `（${estimated.detail}）`}</small>}
        </td>
      </tr>
    })}</tbody>
  </table></div>
}

export function PromptContext({ runId, stage, preview, submitted }: {
  runId: string; stage: number; preview?: PromptContextManifest; submitted?: PromptContextManifest
}) {
  const mode = submitted?.mode ?? preview?.mode
  if (!mode) return null
  const before = new Map(preview?.items.map(item => [item.id, item]))
  const after = new Map(submitted?.items.map(item => [item.id, item]))
  const rows = [...new Set([...before.keys(), ...after.keys()])].map(id => ({ id, estimated: before.get(id), actual: after.get(id) }))
  const compare = !!preview && !!submitted
  const changed = compare ? rows.filter(({ estimated, actual }) => estimated?.status !== actual?.status) : []
  const matching = changed.length ? rows.filter(({ estimated, actual }) => estimated?.status === actual?.status) : rows
  const modeChanged = compare && preview.mode !== submitted.mode
  const title = submitted ? '本次提交的资料明细' : '本阶段预计使用的资料'
  return <details className="event-item" open={changed.length > 0 || modeChanged || undefined}>
    <DisclosureSummary><span>{title}{changed.length > 0 && ` · ${changed.length} 项与预计不同`}</span></DisclosureSummary>
    <div className="scope-body">
      <p><strong>{submitted ? '本轮' : '预计'}{modeLabels[mode]}。</strong></p>
      {modeChanged && <p className="caption">提交前原预计{modeLabels[preview.mode]}。</p>}
      {mode === 'custom' && <p className="caption">手动编辑的正文替代自动填入的背景、指引和要素。验收清单及适用的阶段结果仍会附上。</p>}
      <p className="caption">{submitted
        ? '这里记录当前阶段这次尝试开始时，哪些资料发给了 Agent、是怎么发的。Agent 后续有没有打开查看，不在这里记录。'
        : '在线正文、上一阶段结果和测试日志会在执行时按配置读取或补入。'}</p>
      {changed.length > 0 && <ContextTable rows={changed} runId={runId} stage={stage} submitted showEstimate />}
      {matching.length > 0 && (changed.length > 0
        ? <details className="event-item prompt-context-matching"><DisclosureSummary>与预计一致的资料（{matching.length} 项）</DisclosureSummary>
          <ContextTable rows={matching} runId={runId} stage={stage} submitted /></details>
        : <>
          {compare && <p className="caption">资料处理方式与提交前的预计一致。</p>}
          <ContextTable rows={matching} runId={runId} stage={stage} submitted={!!submitted} />
        </>)}
      {rows.length === 0 && <p className="caption">此阶段没有列出资料。</p>}
    </div>
  </details>
}
