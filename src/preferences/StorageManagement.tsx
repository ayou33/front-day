import { useEffect, useState } from 'react'
import { storageCleanupKinds } from '../../shared/storage-management.ts'
import type { StorageCleanupKind, StorageCleanupResult, StorageCompactResult, StorageUsage } from '../../shared/storage-management.ts'
import { read, request } from '../api.ts'
import { Check, ErrorLine, message } from '../components/ui.tsx'

const cleanupOptions = {
  'native-events': { label: '原始调试日志', detail: '移除「原始事件」里的调试记录，保留会话轮次和用量事件。' },
  'file-previews': { label: '文件差异预览', detail: '移除保存的文本差异，保留文件名和变更类型。' },
} satisfies Record<StorageCleanupKind, { label: string; detail: string }>

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MiB`
}

export function StorageManagement({ disabled, taskRunning }: { disabled: boolean; taskRunning: boolean }) {
  const [usage, setUsage] = useState<StorageUsage>()
  const [selected, setSelected] = useState<StorageCleanupKind[]>([])
  const [busy, setBusy] = useState<'clean' | 'compact'>()
  const [loading, setLoading] = useState(true)
  const [revision, setRevision] = useState(0)
  const [error, setError] = useState('')
  const [result, setResult] = useState('')
  const kinds = selected.filter(kind => usage?.cleanup[kind].records)
  const unavailable = disabled || loading || !!busy

  useEffect(() => {
    const controller = new AbortController()
    read<StorageUsage>('/storage', controller.signal)
      .then(value => { if (!controller.signal.aborted) setUsage(value) })
      .catch(error => { if (!controller.signal.aborted) setError(message(error)) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [revision])

  function reload() {
    setLoading(true)
    setError('')
    setResult('')
    setRevision(current => current + 1)
  }

  async function manage(action: 'clean' | 'compact') {
    if (unavailable || !usage) return
    if (action === 'clean' && (!kinds.length || !window.confirm(
      `清理已结束任务的${kinds.map(kind => `「${cleanupOptions[kind].label}」`).join('、')}？清理后无法恢复。`))) return
    if (action === 'compact' && taskRunning) return
    setBusy(action)
    setError('')
    setResult('')
    const target = { dataDirectory: usage.dataDirectory }
    try {
      if (action === 'clean') {
        const cleaned = await request<StorageCleanupResult>('/storage', 'POST', { ...target, action, kinds })
        setUsage(cleaned.usage)
        setSelected([])
        setResult(cleaned.deleted ? '已清理所选数据。空闲页可复用，也可以手动回收。' : '所选数据已清理。')
      } else {
        const compacted = await request<StorageCompactResult>('/storage', 'POST', { ...target, action })
        setUsage(compacted.usage)
        const freed = usage.databaseBytes + usage.walBytes - compacted.usage.databaseBytes - compacted.usage.walBytes
        setResult(compacted.checkpointPending ? '数据库已整理，写入日志仍被占用，稍后可再试。'
          : freed > 0 ? `已回收 ${formatBytes(freed)}。` : '整理完成，磁盘占用未减少。')
      }
    } catch (error) { setError(message(error)) }
    finally { setBusy(undefined) }
  }

  return <section className="panel" aria-labelledby="storage-management-title">
    <div className="panel-header"><div><h2 id="storage-management-title">存储管理</h2>
      <p>查看当前数据库的占用，手动清理已结束任务的可选数据。</p></div></div>
    <div className="preference-fields">
      {usage && <>
        <dl className="storage-usage">
          <div><dt>数据库</dt><dd>{formatBytes(usage.databaseBytes)}</dd></div>
          <div><dt>写入日志（WAL）</dt><dd>{formatBytes(usage.walBytes)}</dd></div>
          <div><dt>数据库内可复用空间</dt><dd>{formatBytes(usage.reusableBytes)}</dd></div>
        </dl>
        <fieldset className="storage-cleanup-options" aria-label="可清理的数据" disabled={unavailable}>
          {storageCleanupKinds.map(kind => {
            const { label, detail } = cleanupOptions[kind]
            return <Check key={kind} disabled={!usage.cleanup[kind].records}
              checked={kinds.includes(kind)} detail={detail} onChange={checked =>
                setSelected(current => checked ? [...current, kind] : current.filter(item => item !== kind))}>
              {label} · {formatBytes(usage.cleanup[kind].bytes)}
            </Check>
          })}
        </fieldset>
        <p className="caption">任务正文、结果和配置会保留。清理项显示的是数据大小，实际回收空间以整理后的占用为准。</p>
        {taskRunning && <p className="caption">任务结束后可以回收磁盘空间。</p>}
      </>}
      <ErrorLine text={error} />
      <div className="preference-actions">
        {(result || loading || busy) && <span className="caption storage-status" role="status">
          {loading ? '正在读取存储占用…' : busy === 'clean' ? '正在清理…' : busy === 'compact' ? '正在回收磁盘空间…' : result}
        </span>}
        <button type="button" className="button" disabled={unavailable} onClick={reload}>刷新占用</button>
        {usage && <>
          <button type="button" className="button" disabled={unavailable || taskRunning}
            onClick={() => void manage('compact')}>回收磁盘空间</button>
          <button type="button" className="button danger" disabled={unavailable || !kinds.length}
            onClick={() => void manage('clean')}>清理所选</button>
        </>}
      </div>
    </div>
  </section>
}
