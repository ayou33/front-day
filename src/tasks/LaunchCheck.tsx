import { useState } from 'react'
import type { LaunchCheckResult } from '../../shared/contracts.ts'
import { approvalLabels } from '../../shared/engines.ts'
import { request } from '../api.ts'
import { DisclosureSummary, ErrorLine, message } from '../components/ui.tsx'

const modes = { agent: '开发', ask: '问答', plan: '计划' }

export function LaunchCheck({ path, input }: { path: string; input?: object }) {
  const [result, setResult] = useState<LaunchCheckResult>()
  const [error, setError] = useState('')
  const [checking, setChecking] = useState(false)

  async function check() {
    setChecking(true)
    setError('')
    setResult(undefined)
    try { setResult(await request<LaunchCheckResult>(path, 'POST', input, AbortSignal.timeout(45_000))) }
    catch (error) { setError(message(error)) }
    finally { setChecking(false) }
  }

  return <details className="optional-fields">
    <DisclosureSummary>启动前检查{result?.warnings.length ? ` · ${result.warnings.length} 项需核对` : ''}</DisclosureSummary>
    <div className="optional-body">
      <p className="caption">核对工作目录、阶段设置、Agent 指引及最多 4 项本地文件或已启用正文读取的在线要素。在线检查会向资料来源发起读取。</p>
      <div className="action-row">
        <button type="button" className="button compact" disabled={checking} onClick={() => void check()}>
          {checking ? '检查中…' : result ? '重新检查' : '检查本次配置'}
        </button>
      </div>
      <ErrorLine text={error} />
      {result && <div className="launch-check-result" aria-live="polite">
        <p className="mono path">{result.directory}</p>
        <ul>{result.stages.map((stage, index) => <li key={index}>
          <strong>{stage.name}</strong>
          <p>{[stage.executor, stage.mode !== undefined && modes[stage.mode], stage.approval && approvalLabels[stage.approval], stage.acceptance].filter(Boolean).join(' · ')}</p>
          {stage.apiScope && <p className="caption">要素范围 · 初始发送 {stage.apiScope.automatic} · 按需读取 {stage.apiScope.onDemand} · 已排除 {stage.apiScope.excluded}</p>}
          {stage.test && <p className="mono path">{stage.test}</p>}
        </li>)}</ul>
        {!!result.warnings.length && <div className="error-line" role="alert"><ul>{result.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul></div>}
        {!!result.checked.length && <p>已检查资料 · {result.checked.join('、')}</p>}
        {result.skipped > 0 && <p className="caption">另有 {result.skipped} 项文件或在线要素未检查。</p>}
      </div>}
    </div>
  </details>
}
