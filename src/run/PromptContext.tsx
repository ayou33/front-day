import { promptContextLabels } from '../../shared/prompt-context.ts'
import type { PromptContextManifest } from '../../shared/prompt-context.ts'
import { DisclosureSummary } from '../components/ui.tsx'

const modes: Record<PromptContextManifest['mode'], string> = { fresh: '新轮完整组装', resume: '续接时发送增量', custom: '自定义正文' }

export function PromptContext({ runId, stage, preview, submitted }: {
  runId: string; stage: number; preview?: PromptContextManifest; submitted?: PromptContextManifest
}) {
  if (!preview && !submitted) return null
  const before = new Map(preview?.items.map(item => [item.id, item]))
  const after = new Map(submitted?.items.map(item => [item.id, item]))
  const ids = [...new Set([...before.keys(), ...after.keys()])]
  const compare = !!preview && !!submitted
  const differences = compare ? ids.filter(id => before.get(id)?.status !== after.get(id)?.status).length : 0
  const mode = submitted?.mode ?? preview?.mode
  return <details className="event-item" open={compare && (differences > 0 || preview.mode !== submitted.mode) || undefined}>
    <DisclosureSummary>{submitted ? '资料预览与实际提交' : '本阶段预计使用的资料'}{differences ? ` · ${differences} 项差异` : ''}</DisclosureSummary>
    <div className="scope-body">
      <p className="caption">{compare
        ? `发送前估计：${modes[preview.mode]}。实际提交：${modes[submitted.mode]}。`
        : mode && modes[mode]}</p>
      <p className="caption">{submitted
        ? '预览列按本次执行配置在提交前生成。实际列记录首次请求如何携带资料；引用和按需条目可能在后续读取。'
        : '预览不读取在线正文。上一阶段结果、测试日志以及续接方式会在执行时确认。'}</p>
      {mode === 'custom' && <p className="caption">自定义正文替代自动组装的背景、指引和要素正文。验收清单与适用的阶段结果仍会补入；允许使用的资料可从索引访问。</p>}
      {!!ids.length && <div className="table-scroll"><table className="scope-table">
        <thead><tr><th scope="col">资料</th>{preview && <th scope="col">预览</th>}{submitted && <th scope="col">实际提交</th>}</tr></thead>
        <tbody>{ids.map(id => {
          const estimated = before.get(id)
          const actual = after.get(id)
          const item = actual ?? estimated!
          const link = submitted ? actual?.link : estimated?.link
          return <tr key={id}>
            <td><strong>{item.label}</strong>{item.detail && <small>{item.detail}</small>}
              {link && <a className="run-evidence-action" href={`/api/runs/${encodeURIComponent(runId)}/context/${encodeURIComponent(id)}?stage=${stage}`}
                target="_blank" rel="noreferrer">打开资料</a>}</td>
            {preview && <td>{estimated ? promptContextLabels[estimated.status] : '预览时未列出'}</td>}
            {submitted && <td>{actual ? promptContextLabels[actual.status] : '本次未使用'}</td>}
          </tr>
        })}</tbody>
      </table></div>}
    </div>
  </details>
}
