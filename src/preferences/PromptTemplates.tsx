import { useEffect, useRef, useState } from 'react'
import { Pencil, Sparkles } from 'lucide-react'
import type { Catalog } from '../../shared/contracts.ts'
import { promptTemplateError, renderPromptTemplate } from '../../shared/prompt-templates.ts'
import type { PromptTemplateDefinition, PromptTemplateDetail, PromptTemplateVersion } from '../../shared/prompt-templates.ts'
import type { PromptOptimizerSettings } from '../../shared/prompt-optimizer.ts'
import { request } from '../api.ts'
import { Dialog, EditForm, ErrorLine, Field, message } from '../components/ui.tsx'

const sourceLabels = { builtin: '内置', global: '全局', project: '项目', trial: '单次试用' }
const sourceDescriptions = { builtin: '系统默认', global: '全局默认', project: '项目专用', trial: '单次试用' }
const taskTemplateNotes: Record<string, string> = {
  'task-fresh': 'Agent 在新会话开始时，会收到这份提示词。',
  'task-resume': 'Agent 在原会话继续修改时，会收到这份提示词。',
  'task-test': '测试执行完毕后，Agent 按这份提示词解读结果。',
  'api-agent': '使用厂商 API 执行任务时，这份提示词用于说明 Agent 的角色和工作方式。',
}

const automaticContent = (label: string) => `{{自动填入 ${label}}}`
const variableReference = /{{\s*([\w-]+)\s*}}/g
const formatPromptBody = (body: string, labels: Record<string, string> = {}) => body.replace(variableReference,
  (match, key: string) => Object.hasOwn(labels, key) ? automaticContent(labels[key]) : match)

function promptTemplatePath(id: string, project?: string) {
  const base = `/prompt-templates/${encodeURIComponent(id)}`
  return project ? `${base}?projectId=${encodeURIComponent(project)}` : base
}

export function promptVersionLabel(version: PromptTemplateVersion) {
  return `${sourceLabels[version.source]} · ${version.id.slice(-8)}`
}

export function PromptTemplates({ catalog }: { catalog: Catalog }) {
  const [definitions, setDefinitions] = useState<PromptTemplateDefinition[]>()
  const [error, setError] = useState('')
  const [editing, setEditing] = useState('')
  const [project, setProject] = useState('')
  const [revision, setRevision] = useState(0)
  const projects = catalog.projects.filter(project => !project.archivedAt)
  const available = definitions?.filter(definition => !project || definition.project) ?? []
  const selected = available.find(definition => definition.id === editing) ?? available[0]

  useEffect(() => {
    let active = true
    void request<PromptTemplateDefinition[]>('/prompt-templates').then(result => {
      if (active) setDefinitions(result)
    }).catch(error => { if (active) setError(message(error)) })
    return () => { active = false }
  }, [])

  return <section className="panel" id="prompt-templates">
    <div className="panel-header"><div><h2>提示词</h2><p>编辑内置提示词，为特定项目设置版本，或恢复已保存的版本。</p></div></div>
    <div className="preference-fields stack">
      <ErrorLine text={error} />
      {definitions ? <>
        <div className="prompt-template-controls">
          <Field label="配置范围"><select value={project} onChange={event => {
            if (selected) setEditing(selected.id)
            setProject(event.target.value)
          }}>
            <option value="">全局</option>
            {projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></Field>
          <Field label="提示词模板"><select value={selected?.id ?? ''} disabled={!selected} onChange={event => setEditing(event.target.value)}>
            {!selected && <option value="">没有可用模板</option>}
            {[...new Set(available.map(item => item.group))].map(group => <optgroup label={group} key={group}>
              {available.filter(item => item.group === group).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </optgroup>)}
          </select></Field>
          {selected && <OpenPromptTemplate id={selected.id} project={project} onSaved={() => setRevision(value => value + 1)}
            projectName={projects.find(item => item.id === project)?.name} optimizer={catalog.promptOptimizer} />}
        </div>
        {selected && <details className="event-item" open>
          <summary>当前模板预览</summary>
          <PromptTemplatePreview key={`${project}:${selected.id}:${revision}`} id={selected.id} project={project} />
        </details>}
      </> : !error && <p className="caption">正在读取提示词模板…</p>}
    </div>
  </section>
}

function PromptTemplatePreview({ id, project }: { id: string; project: string }) {
  const [detail, setDetail] = useState<PromptTemplateDetail>()
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    void request<PromptTemplateDetail>(promptTemplatePath(id, project), 'GET', undefined, controller.signal).then(result => {
      if (!controller.signal.aborted) setDetail(result)
    }).catch(error => { if (!controller.signal.aborted) setError(message(error)) })
    return () => controller.abort()
  }, [id, project])
  if (!detail) return <div className="prompt-template-content">
    {error ? <ErrorLine text={error} /> : <p className="caption" role="status">正在读取模板正文…</p>}
  </div>
  return <>
    <p className="caption prompt-template-content">当前使用{sourceDescriptions[detail.effective.source]}提示词</p>
    <pre tabIndex={0} aria-label="当前模板正文">{formatPromptBody(detail.effective.body, detail.definition.variables)}</pre>
  </>
}

function OpenPromptTemplate({ id, project, projectName, optimizer, onSaved }: {
  id: string; project: string; projectName?: string; optimizer?: PromptOptimizerSettings; onSaved: () => void
}) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className="button" onClick={() => setOpen(true)}><Pencil size={15} />编辑提示词</button>
    {open && <PromptTemplateEditor id={id} projectId={project || undefined} projectName={projectName} optimizer={optimizer}
      onSaved={onSaved} close={() => setOpen(false)} />}
  </>
}

export function PromptTemplateEditor({ id, projectId, projectName, version, output, optimizer, close, trial, renderForAttempt, onSaved }: {
  id: string; projectId?: string; projectName?: string; version?: PromptTemplateVersion; output?: string
  optimizer?: PromptOptimizerSettings; close: () => void; trial?: (body: string) => Promise<void>
  renderForAttempt?: (body: string) => Promise<string>
  onSaved?: () => void
}) {
  const [scope, setScope] = useState(projectId ?? '')
  const [detail, setDetail] = useState<PromptTemplateDetail>()
  const [body, setBody] = useState(version?.body ?? '')
  const [feedback, setFeedback] = useState('')
  const [example, setExample] = useState('')
  const [selectedOutput, setSelectedOutput] = useState('')
  const [suggestion, setSuggestion] = useState('')
  const [rendered, setRendered] = useState<{ body: string; text: string }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState('')
  const [showSource, setShowSource] = useState(false)
  const editor = useRef<HTMLTextAreaElement>(null)
  const base = `/prompt-templates/${encodeURIComponent(id)}`
  const path = promptTemplatePath(id, scope)
  const definition = detail?.definition
  const validation = definition && promptTemplateError(definition, body)
  const variableLabels = definition?.variables ?? {}
  const variables = Object.entries(variableLabels)
  const labelsToKeys = new Map(variables.map(([key, label]) => [label, key]))
  const display = (text: string) => showSource ? text : formatPromptBody(text, variableLabels)
  const editableBody = display(body)
  const baseline = version ?? detail?.effective
  const preview = renderPromptTemplate(body, Object.fromEntries(variables.map(([key, label]) =>
    [key, key === 'protocol' ? definition?.contract ?? '' : `【${label}】`])))
  const usedVariables = new Set([...body.matchAll(variableReference)].map(match => match[1]))
  const missingVariables = variables.filter(([key]) => !usedVariables.has(key))
  const scopeName = projectName ?? '当前项目'
  const scopeNote = scope ? `保存后用于「${scopeName}」后续使用此模板的任务。`
    : definition?.project ? '保存后用于没有专用设置的项目。' : '保存后用于下次使用此功能。'

  useEffect(() => {
    let active = true
    void request<PromptTemplateDetail>(path).then(value => {
      if (!active) return
      setDetail(value)
      if (!version) setBody(value.effective.body)
      setError('')
    }).catch(error => { if (active) setError(message(error)) })
    return () => { active = false }
  }, [path, version])

  async function act(run: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    setSaved('')
    try { await run() }
    catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }

  async function save(change: { body: string } | { activate: null }) {
    if (!detail) return
    const result = await request<PromptTemplateDetail>(path, 'PUT', { ...change, expected: detail.effective.id })
    setDetail(result)
    setBody(result.effective.body)
    setSaved('activate' in change ? `已恢复使用${sourceDescriptions[result.effective.source]}提示词`
      : scope ? `已保存为「${scopeName}」的默认提示词` : '已保存为全局默认提示词')
    onSaved?.()
  }

  function setDraft(text: string) {
    setBody(text)
    setSaved('')
  }

  function changeBody(text: string) {
    setDraft(showSource ? text : text.replace(/{{自动填入 ([^{}]+)}}/g, (match, label: string) => {
      const key = labelsToKeys.get(label)
      return key ? `{{${key}}}` : match
    }))
  }

  function insertVariable(key: string) {
    const input = editor.current
    if (!input) return
    const start = input.selectionStart
    const token = display(`{{${key}}}`)
    const before = input.value.slice(0, start)
    const after = input.value.slice(start)
    const prefix = before && !/\s$/.test(before) ? '\n' : ''
    const suffix = after && !/^\s/.test(after) ? '\n' : ''
    changeBody(before + prefix + token + suffix + after)
    requestAnimationFrame(() => {
      input.focus()
      const caret = start + prefix.length + token.length
      input.setSelectionRange(caret, caret)
    })
  }

  return <Dialog wide title={definition ? `编辑提示词 · ${definition.label}` : '编辑提示词'} note={taskTemplateNotes[id]}
    onClose={() => { if (!busy) close() }}>
    <EditForm onClose={() => { if (!busy) close() }} submitLabel={scope ? '保存为项目默认' : '保存为全局默认'} submitDisabled={!detail || !!validation || busy}
      onSubmit={() => act(() => save({ body }))} onSave={trial ? () => act(() => trial(body)) : undefined}
      saveLabel="试用并重试一次" saveDisabled={!detail || !!validation || busy}>
      {detail && <>
        <div className="prompt-editor-scope">
          {version && projectId && <Field label="保存到"><select value={scope} disabled={busy} onChange={event => {
            setDetail(undefined)
            setScope(event.target.value)
            setSaved('')
          }}>
            <option value={projectId}>{scopeName}</option><option value="">全局</option>
          </select></Field>}
          <p>{scopeNote}</p>
        </div>
        <Field label="提示词正文" detail={variables.length ? '可直接添加给 Agent 的要求。标有「自动填入」的内容会在执行时替换成任务资料。' : undefined}>
          <textarea ref={editor} rows={10} required value={editableBody} disabled={busy} onChange={event => changeBody(event.target.value)} />
        </Field>
        {validation && <ErrorLine text={display(validation)} />}
        {trial && <p className="caption">「试用并重试一次」会立即开始重试，草稿只用于这次尝试。</p>}
        <details className="event-item">
          <summary>预览 Agent 会收到什么</summary>
          <div className="stack prompt-template-content">
            {renderForAttempt && <button type="button" disabled={!!validation || busy} className="button compact"
              onClick={() => void act(async () => setRendered({ body, text: await renderForAttempt(body) }))}>用本任务资料预览</button>}
            {rendered?.body === body ? <Field label="本任务预览"><textarea rows={10} readOnly value={rendered.text} /></Field>
              : <Field label="示例预览"><textarea rows={8} readOnly value={preview} /></Field>}
            {rendered?.body === body && <p className="caption">在线资料显示读取入口，测试结果以退出码表示。</p>}
            {definition?.contract && !definition.variables?.protocol && <Field label="同时发送的内置规则">
              <textarea rows={4} readOnly value={definition.contract} />
            </Field>}
          </div>
        </details>
        {variables.length > 0 && <details className="event-item">
          <summary>自动填入的内容</summary>
          <div className="stack prompt-template-content">
            <p className="caption">每项可插入一次。带「必需」的内容要保留在正文中。</p>
            <div className="action-row">
              {missingVariables.map(([key, label]) => <button type="button" key={key} className="button compact" disabled={busy}
                onClick={() => insertVariable(key)}>插入{label}{definition?.required?.includes(key) && '（必需）'}</button>)}
              {!missingVariables.length && <span className="caption">所有可用内容已在正文中。</span>}
            </div>
            <button type="button" className="button compact" disabled={busy}
              onClick={() => setShowSource(value => !value)}>{showSource ? '显示中文名称' : '显示变量代码'}</button>
          </div>
        </details>}
        <details className="event-item">
          <summary>使用以前的版本</summary>
          <div className="stack prompt-template-content">
            <p className="caption">当前默认使用{sourceDescriptions[detail.effective.source]}提示词。{version && `参考任务使用的是${sourceDescriptions[version.source]}提示词。`}</p>
            {detail.history.map(item => <div key={item.id} className="action-row">
              <span>{item.savedAt ? new Date(item.savedAt).toLocaleString() : promptVersionLabel(item)}{item.id === detail.activeId && '（当前版本）'}</span>
              <button type="button" className="button compact" disabled={busy} onClick={() => setDraft(item.body)}>载入到编辑框</button>
            </div>)}
            <button type="button" className="button compact" disabled={busy} onClick={() => setDraft(detail.definition.body)}>
              载入系统默认正文
            </button>
            {detail.activeId && <button type="button" className="button compact" disabled={busy} onClick={() => void act(() => save({ activate: null }))}>
              {scope ? `取消项目专用设置，改用${sourceDescriptions[detail.inherited.source]}` : '恢复系统默认'}
            </button>}
          </div>
        </details>
        {baseline && body !== baseline.body && <details className="event-item">
          <summary>对照修改前后</summary>
          <div className="form-columns prompt-template-content">
            <Field label="修改前"><textarea rows={7} readOnly value={display(baseline.body)} /></Field>
            <Field label="修改后"><textarea rows={7} readOnly value={editableBody} /></Field>
          </div>
        </details>}
        {optimizer?.enabled && <details className="event-item">
          <summary><Sparkles size={15} /> 让 AI 帮我改</summary>
          <div className="stack prompt-template-content">
          <Field label="希望怎样改进"><textarea rows={3} maxLength={2000} value={feedback} disabled={busy}
            onChange={event => setFeedback(event.target.value)} /></Field>
          {output && <><Field label="从本次输出选择片段"><textarea rows={5} readOnly value={output.slice(0, 12000)}
            onSelect={event => setSelectedOutput(event.currentTarget.value.slice(event.currentTarget.selectionStart, event.currentTarget.selectionEnd).slice(0, 3000))} /></Field>
            <button type="button" className="button compact" disabled={!selectedOutput || busy} onClick={() => setExample(selectedOutput)}>引用选中片段</button></>}
          <Field label="随反馈发送的示例（可选）"><textarea rows={3} maxLength={3000} value={example} disabled={busy}
            onChange={event => setExample(event.target.value)} /></Field>
          <button type="button" className="button compact" disabled={busy || !feedback.trim()} onClick={() => void act(async () => {
            setSuggestion('')
            const result = await request<{ body: string }>(`${base}/suggest`, 'POST', { body, feedback, example, executorId: optimizer.executorId })
            setSuggestion(result.body)
          })}>{busy ? '处理中…' : '生成优化建议'}</button>
          <p className="caption">模板正文、反馈和示例会发送给 {optimizer.executorName ?? '已配置的优化执行器'}。</p>
          {suggestion && <>
            <Field label="当前草稿"><textarea rows={7} readOnly value={editableBody} /></Field>
            <Field label="优化建议"><textarea rows={7} readOnly value={display(suggestion)} /></Field>
            <button type="button" className="button compact" disabled={busy} onClick={() => { setDraft(suggestion); setSuggestion('') }}>用建议替换草稿</button>
          </>}
          </div>
        </details>}
      </>}
      {!detail && !error && <p className="caption" role="status">正在读取提示词…</p>}
      <ErrorLine text={error} />
      {saved && <p className="caption" role="status">{saved}</p>}
    </EditForm>
  </Dialog>
}
