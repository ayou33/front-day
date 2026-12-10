import { File, FileDiff, ChevronRight } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import type { Attempt, FileChangePreview } from '../../shared/contracts.ts'
import { read } from '../api.ts'
import { Empty, ErrorLine } from '../components/ui.tsx'
import { fileBreakdown, fileCheckIssue } from './run-summary.ts'

const labels = { added: '新增', modified: '修改', deleted: '删除', unknown: '有变更' }
const knownKinds = ['added', 'modified', 'deleted'] as const

function FilePreview({ runId, stage, attempt, path, id }: {
  runId: string; stage: number; attempt: number; path: string; id: string
}) {
  const [preview, setPreview] = useState<FileChangePreview | null>()
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    const query = new URLSearchParams({ stage: String(stage), attempt: String(attempt), path })
    read<FileChangePreview | null>(`/runs/${encodeURIComponent(runId)}/file-preview?${query}`, controller.signal)
      .then(value => { if (!controller.signal.aborted) setPreview(value) })
      .catch(error => { if (!controller.signal.aborted) setError(error.message) })
    return () => controller.abort()
  }, [runId, stage, attempt, path])

  return <div id={id} className="file-preview-body">
    {error ? <ErrorLine text={error} /> : preview === undefined ? <p role="status">正在读取变更预览…</p>
      : preview === null ? <p>本次尝试没有保存该文件的文本预览。</p>
        : preview.lines.length === 0 ? <p>文件没有文本行。</p> : <>
          {preview.comparisonLimited && <p className="caption">改动范围较大，变更前后的区段可能包含未修改的行。</p>}
          {preview.truncated && <p className="caption">部分内容超过预览长度，已省略。</p>}
          <div className="file-preview-diff" role="region" aria-label="文本差异" tabIndex={0}>
            {preview.lines.map(({ kind, text, before, after }, index) => <div className={`file-preview-line ${kind}`} key={index}>
              <span className="file-preview-number" aria-label={before === undefined ? undefined : `变更前第 ${before} 行`}>{before}</span>
              <span className="file-preview-number" aria-label={after === undefined ? undefined : `变更后第 ${after} 行`}>{after}</span>
              <span aria-label={kind === 'added' ? '新增' : kind === 'deleted' ? '删除' : undefined}>{kind === 'added' ? '+' : kind === 'deleted' ? '−' : ''}</span>
              <code>{text}</code>
            </div>)}
          </div>
        </>}
  </div>
}

export function FileChanges({ attempt, runId, stage, initialPath }: { attempt: Attempt; runId: string; stage: number; initialPath?: string }) {
  const [previewPath, setPreviewPath] = useState(initialPath)
  const previewId = useId()
  const changes = attempt.fileChanges
  const legacy = attempt.acceptance?.files?.map(path => ({ path, kind: 'unknown' as const }))
  const files = changes?.files ?? legacy ?? []
  if (!files.length) {
    if (changes?.coverage === 'workspace' || changes?.coverage === 'api') {
      return <Empty icon={FileDiff} title="本次尝试暂无文件变更" />
    }
    if (changes?.coverage === 'unavailable') {
      return <Empty icon={FileDiff} title="未能核对工作区">{fileCheckIssue(changes.issue) ?? '工作目录可能超出扫描范围，或部分文件无法读取。'}</Empty>
    }
    return <Empty icon={FileDiff} title={attempt.status === 'running' ? '执行结束后记录文件变更' : '本次尝试暂无文件变更记录'} />
  }
  const total = changes?.total ?? files.length
  const counts = changes && total === files.length ? fileBreakdown(files) : undefined
  return <section className="run-file-changes" aria-label="本次尝试的文件变更">
    <header className="file-change-summary">
      <div className="file-change-heading">
        <h3><FileDiff size={17} aria-hidden="true" />{total} 个变更文件</h3>
        {changes?.coverage === 'api' && <span className="caption">已核对 API 工具写入的文件</span>}
        {total > files.length && <span className="caption">显示前 {files.length} 个</span>}
      </div>
      {counts && <div className="file-change-counts">
        {knownKinds.filter(kind => counts[kind] > 0).map(kind =>
          <span className={`file-change-kind ${kind}`} key={kind}>{labels[kind]} {counts[kind]}</span>)}
      </div>}
    </header>
    <ul role="list">{files.map(({ path, kind }) => {
      const nameStart = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1
      const expanded = previewPath === path
      return <li key={path}>
        <button type="button" className="file-change-row" aria-expanded={expanded} aria-controls={expanded ? previewId : undefined}
          onClick={() => setPreviewPath(expanded ? undefined : path)}>
          <File size={16} className="file-change-icon" aria-hidden="true" />
          <code className="file-change-path">
            {nameStart > 0 && <><span className="file-change-directory">{path.slice(0, nameStart)}</span><wbr /></>}
            <span className="file-change-name">{path.slice(nameStart)}</span>
          </code>
          <span className={`file-change-kind ${kind}`}>{labels[kind]}</span>
          <ChevronRight size={15} className="file-change-icon file-change-chevron" aria-hidden="true" />
        </button>
        {expanded && <FilePreview runId={runId} stage={stage} attempt={attempt.number} path={path} id={previewId} />}
      </li>
    })}</ul>
  </section>
}
