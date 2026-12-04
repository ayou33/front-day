import { useEffect, useState } from 'react'
import { Clipboard, Download } from 'lucide-react'
import type { HandoffExport } from '../../shared/contracts.ts'
import { request } from '../api.ts'
import { Check, Dialog, ErrorLine, Field, message } from '../components/ui.tsx'

export function HandoffExportButton({ runId }: { runId: string }) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className="button" onClick={() => setOpen(true)}><Download size={15} />导出交接 Markdown</button>
    {open && <HandoffExportDialog runId={runId} close={() => setOpen(false)} />}
  </>
}

function HandoffExportDialog({ runId, close }: { runId: string; close: () => void }) {
  const [data, setData] = useState<HandoffExport>()
  const [error, setError] = useState('')
  const [copyStatus, setCopyStatus] = useState('')
  const [loading, setLoading] = useState(true)
  const [includeSensitive, setIncludeSensitive] = useState(false)
  const [next, setNext] = useState('')

  useEffect(() => {
    let active = true
    void request<HandoffExport>(`/runs/${encodeURIComponent(runId)}/handoff?includeSensitive=${includeSensitive}`)
      .then(result => { if (active) setData(result) })
      .catch(error => { if (active) { setData(undefined); setError(message(error)) } })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [runId, includeSensitive])

  const markdown = data ? [data.heading, next.trim() && `## 下一步\n\n${next.trim()}`, data.body].filter(Boolean).join('\n\n') + '\n' : ''
  const ready = !loading && !!data

  async function copy() {
    setError('')
    setCopyStatus('')
    try {
      await navigator.clipboard.writeText(markdown)
      setCopyStatus('已复制')
    } catch {
      setError('无法访问剪贴板，可以选择预览中的文本复制。')
    }
  }

  function download() {
    if (!data) return
    const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = data.filename
    document.body.append(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return <Dialog wide title="导出交接 Markdown" note="把交接文档交给接手的 Agent，在对应项目工作区继续。" onClose={close}>
    <div className="dialog-body">
      <Field label="下一步（可选）"><textarea rows={2} value={next} onChange={event => {
        setNext(event.target.value)
        setCopyStatus('')
      }} /></Field>
      {!!(data?.sensitiveCount || data?.privateExecution) && <Check checked={includeSensitive} onChange={checked => {
        if (loading) return
        setLoading(true)
        setError('')
        setCopyStatus('')
        setIncludeSensitive(checked)
      }}>包含{[data.sensitiveCount && `敏感要素内容（${data.sensitiveCount} 项）`, data.privateExecution && '可能包含项目经验的执行产出'].filter(Boolean).join('及')}</Check>}
      {loading ? <p className="caption" role="status">正在整理交接文档…</p> : data && <>
        <p className="caption">已索引 {data.elementCount} 项要素。在线资料保留原链接，文件按路径引用。</p>
        <Field label="Markdown 预览"><textarea className="mono" rows={12} readOnly value={markdown} /></Field>
      </>}
      <ErrorLine text={error} />
      {copyStatus && <p className="caption" role="status">{copyStatus}</p>}
    </div>
    <div className="dialog-footer">
      <button type="button" className="button" disabled={!ready} onClick={() => void copy()}><Clipboard size={15} />复制 Markdown</button>
      <button type="button" className="button primary" disabled={!ready} onClick={download}><Download size={15} />下载 Markdown</button>
    </div>
  </Dialog>
}
