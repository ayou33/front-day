import { File, FileDiff } from 'lucide-react'
import type { Attempt } from '../../shared/contracts.ts'
import { Empty } from '../ui.tsx'
import { fileBreakdown } from './run-summary.ts'

const labels = { added: '新增', modified: '修改', deleted: '删除', unknown: '有变更' }
const knownKinds = ['added', 'modified', 'deleted'] as const

export function FileChanges({ attempt }: { attempt: Attempt }) {
  const changes = attempt.fileChanges
  const legacy = attempt.acceptance?.files?.map(path => ({ path, kind: 'unknown' as const }))
  const files = changes?.files ?? legacy ?? []
  if (!files.length) {
    if (changes?.coverage === 'workspace' || changes?.coverage === 'api') {
      return <Empty icon={FileDiff} title="本次尝试暂无文件变更" />
    }
    if (changes?.coverage === 'unavailable') {
      return <Empty icon={FileDiff} title="未能核对工作区">工作目录可能超出扫描范围，或部分文件无法读取。</Empty>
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
      return <li key={path}>
        <File size={16} className="file-change-icon" aria-hidden="true" />
        <code className="file-change-path">
          {nameStart > 0 && <><span className="file-change-directory">{path.slice(0, nameStart)}</span><wbr /></>}
          <span className="file-change-name">{path.slice(nameStart)}</span>
        </code>
        <span className={`file-change-kind ${kind}`}>{labels[kind]}</span>
      </li>
    })}</ul>
  </section>
}
