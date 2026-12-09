import { useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { isApiExecutor, terminalStatuses } from '../../shared/contracts.ts'
import { engineCapabilities } from '../../shared/engines.ts'
import type { Attempt, Run } from '../../shared/contracts.ts'
import { request } from '../api.ts'
import { Dialog, ErrorLine, Field, message } from '../components/ui.tsx'
import { CopyButton } from '../components/CopyButton.tsx'

export function DesktopHandoff({ run, stageIndex, attempt }: { run: Run; stageIndex: number; attempt?: Attempt }) {
  const [error, setError] = useState('')
  const [manualCopy, setManualCopy] = useState('')
  const stage = run.stages[stageIndex]
  const thread = stage.engine && !isApiExecutor(stage.engine) && engineCapabilities(stage.engine.provider).desktopHandoff && terminalStatuses.has(run.status)
    ? attempt?.sessionId : undefined
  const url = thread && /^[a-z0-9_-]{1,128}$/i.test(thread) && thread !== 'new' && /Windows|Macintosh/.test(navigator.userAgent)
    ? `codex://threads/${thread}` : undefined

  async function contextText() {
    const { text } = await request<{ text: string }>(`/runs/${encodeURIComponent(run.id)}/desktop-prompt?stage=${stageIndex}`)
    return text
  }

  return <>
    {url && <a className="button" href={url}><ExternalLink size={15} />在 Codex 桌面端打开</a>}
    <CopyButton label="复制上下文" text={contextText} pendingLabel="正在整理…" onStart={() => setError('')}
      onError={(failure, text) => { if (text === undefined) setError(message(failure)); else setManualCopy(text) }} />
    <ErrorLine text={error} />
    {manualCopy && <Dialog title="任务与上下文" note="选择文本后复制到原生应用。" onClose={() => setManualCopy('')}>
      <div className="dialog-body"><Field label="交接文本"><textarea autoFocus rows={14} readOnly value={manualCopy} onFocus={event => event.currentTarget.select()} /></Field></div>
    </Dialog>}
  </>
}
