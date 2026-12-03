import { useState } from 'react'
import { FolderOpen, Pencil } from 'lucide-react'
import { agentGuideModeLabels, agentGuideModes, agentGuideTextLimit } from '../../shared/agent-guides.ts'
import type { Iteration, Project } from '../../shared/contracts.ts'
import { request } from '../api.ts'
import { DirectoryPicker } from '../components/DirectoryPicker.tsx'
import { Check, Dialog, EditForm, Field } from '../components/ui.tsx'
import { filePickerStart } from './common.tsx'

type Guide = NonNullable<Project['agentGuide']>

export function AgentGuidePanel({ project, iteration, frozen, refresh }: {
  project: Project; iteration?: Iteration; frozen: boolean; refresh: () => Promise<void>
}) {
  const owner = iteration ?? project
  const guide = owner.agentGuide
  const title = iteration ? '迭代 Agent 指引' : '项目 Agent 指引'
  const [editing, setEditing] = useState(false)
  return <section className="panel">
    <div className="panel-header"><div><h2>{title}</h2><p>{iteration ? '说明本期范围、例外和验收。' : '说明项目的长期约定、执行边界和验证方式。'}</p></div>
      {!frozen && <button className="button" onClick={() => setEditing(true)}>
        <Pencil size={15} />{guide ? '编辑指引' : '添加指引'}
      </button>}
    </div>
    {guide ? <div className="scope-body">
      <p className="caption">{agentGuideModeLabels[guide.mode]} · {guide.share === 'local' ? '仅工作台本机执行器' : '允许用于厂商 API 和共享工作区'}</p>
      <details className="event-item"><summary>{guide.path ? '查看指引文件路径' : '查看指引正文'}</summary><pre>{guide.path ?? guide.text}</pre></details>
    </div> : <div className="panel-note">暂无指引，任务沿用当前的要素设置。</div>}
    {editing && <AgentGuideEditor guide={guide} directory={project.directory} title={title} close={() => setEditing(false)} save={async draft => {
      await request(`/config/${iteration ? 'iterations' : 'projects'}/${encodeURIComponent(owner.id)}/agent-guide`, 'PUT', draft)
      await refresh()
      setEditing(false)
    }} />}
  </section>
}

function AgentGuideEditor({ guide, directory, title, save, close }: {
  guide: Project['agentGuide']; directory: string; title: string; save: (guide: Guide | null) => Promise<void>; close: () => void
}) {
  const [mode, setMode] = useState<Guide['mode']>(guide?.mode ?? 'with-elements')
  const [share, setShare] = useState<Guide['share']>(guide?.share ?? 'shared')
  const [source, setSource] = useState(guide?.path ? 'file' : 'text')
  const [path, setPath] = useState(guide?.path ?? '')
  const [text, setText] = useState(guide?.text ?? '')
  const [picking, setPicking] = useState(false)

  return <><Dialog title={`编辑${title}`} onClose={close} wide>
    <EditForm onClose={close} onSubmit={() => {
      if (source === 'file') return save(path ? { mode, share, path } : null)
      return save(text.trim() ? { mode, share, text } : null)
    }}>
      <Field label="同级资料使用方式" detail={mode === 'guide-first'
        ? '同级要素默认按需读取。任务或流水线阶段可明确追加所需的原始要素。'
        : '任务使用指引，并按现有规则使用同级要素。'}>
        <select value={mode} onChange={event => setMode(event.target.value as Guide['mode'])}>
          {agentGuideModes.map(mode => <option value={mode} key={mode}>{agentGuideModeLabels[mode]}</option>)}
        </select>
      </Field>
      <Field label="指引来源">
        <select value={source} onChange={event => setSource(event.target.value)}>
          <option value="text">直接填写正文</option><option value="file">引用工作区文件</option>
        </select>
      </Field>
      {source === 'file' ? <>
        <div className="directory-address">
          <input className="mono" aria-label="指引文件路径" readOnly value={path} placeholder="选择项目内的 Markdown 或文本文件" />
          <button type="button" className="button" onClick={() => setPicking(true)}><FolderOpen size={16} />选择文件</button>
          {path && <button type="button" className="button" onClick={() => setPath('')}>清除</button>}
        </div>
        <p className="caption">保存工作区相对路径。任务执行时读取当前文件，清除路径并保存可移除指引。</p>
      </> : <Field label="指引正文（Markdown）" detail={guide ? '清空正文并保存可移除指引。' : undefined}>
        <textarea rows={12} maxLength={agentGuideTextLimit} value={text} onChange={event => setText(event.target.value)} />
      </Field>}
      <Check checked={share === 'shared'} onChange={value => setShare(value ? 'shared' : 'local')}
        detail="指引正文需要遵守其中引用资料的共享范围。关闭后仅由 Front Day 的本机执行器使用。">允许用于厂商 API 和共享工作区</Check>
    </EditForm>
  </Dialog>
    {picking && <DirectoryPicker fileMode title="选择指引文件" initial={filePickerStart(directory, path)} projectDirectory={directory}
      close={() => setPicking(false)} select={value => {
        if (value.replaceAll('\\', '/') !== filePickerStart(directory, path).replaceAll('\\', '/')) setShare('local')
        setPath(value)
        setPicking(false)
      }} />}
  </>
}
