import { useEffect, useId, useState } from 'react'
import type { Catalog } from '../../shared/contracts.ts'
import { usesCloudInference } from '../../shared/contracts.ts'
import { taskTypeDefinition, taskTypeLabel } from '../../shared/context.ts'
import { experienceStatusLabels, experienceTextLimit } from '../../shared/project-experiences.ts'
import type { ExperienceScanResult, ExperienceScanState, ExperienceSettings, ExperienceStatus, ProjectExperience } from '../../shared/project-experiences.ts'
import { read, request } from '../api.ts'
import { Check, Dialog, DisclosureSummary, EditForm, ErrorLine, ExecutorOptions, Field, SectionHeading, TaskTypeOptions, dateTime, hasExecutor, message } from '../components/ui.tsx'
import { pollVisible } from '../poll-visible.ts'
import { pageHash } from '../routes.ts'

const settingsPath = '/experiences/settings'
type SettingsResponse = { settings: ExperienceSettings; scan: ExperienceScanState }
const verificationLabels = { test: '测试通过', acceptance: '阶段验收通过', reported: 'Agent 自报验证' }

export function ExperiencesView({ catalog, taskRunning }: { catalog: Catalog; taskRunning: boolean }) {
  const [items, setItems] = useState<ProjectExperience[]>()
  const [state, setState] = useState<SettingsResponse>()
  const [error, setError] = useState('')
  const [config, setConfig] = useState<ExperienceSettings>()
  const [editing, setEditing] = useState<ProjectExperience>()
  const [busy, setBusy] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [scanError, setScanError] = useState('')
  const [scanNotice, setScanNotice] = useState('')
  const [filter, setFilter] = useState<ExperienceStatus>('active')
  const [scope, setScope] = useState('all')
  useEffect(() => pollVisible(async signal => {
    try {
      const [settings, experiences] = await Promise.all([read<SettingsResponse>(settingsPath, signal), read<ProjectExperience[]>('/experiences', signal)])
      if (!signal.aborted) { setState(settings); setItems(experiences); setError('') }
    } catch (error) { if (!signal.aborted) setError(message(error)) }
  }), [])

  async function update(item: ProjectExperience, status: ExperienceStatus) {
    setBusy(true)
    try {
      await request(`/experiences/${item.id}`, 'PUT', { ...item, global: !item.projectId, projectId: item.projectId || undefined,
        taskType: item.taskType?.trim() || undefined, status })
      setItems(await read<ProjectExperience[]>('/experiences'))
      setEditing(undefined)
      setFilter(status)
    } finally { setBusy(false) }
  }

  async function remove(item: ProjectExperience) {
    if (busy || !window.confirm('删除这条经验？删除后无法恢复。')) return
    setBusy(true)
    setError('')
    try {
      await request(`/experiences/${item.id}`, 'DELETE', { revision: item.revision })
      setItems(current => current?.filter(entry => entry.id !== item.id))
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }

  function closeEditor() {
    if (busy) return
    setEditing(undefined)
  }

  async function scanNow() {
    setScanning(true)
    setScanError('')
    setScanNotice('')
    try {
      const result = await request<ExperienceScanResult>('/experiences/scan', 'POST')
      setScanNotice(result.runs ? `已检查 ${result.runs} 个任务，新增 ${result.created} 条经验。${result.more ? '还有待扫描的任务，可再次执行。' : ''}` : '所选范围内没有新增任务。')
      const [latest, experiences] = await Promise.all([read<SettingsResponse>(settingsPath), read<ProjectExperience[]>('/experiences')])
      setState(latest)
      setItems(experiences)
    } catch (error) { setScanError(message(error)) }
    finally { setScanning(false) }
  }

  const scoped = items?.filter(item => scope === 'all' || item.projectId === scope) ?? []
  const visible = scoped.filter(item => item.status === filter)
  const editInvalid = busy || !editing?.text.trim() || editing.taskType?.trim() === ''
  const scanDisabled = !state || !canScan(catalog, state.settings) || taskRunning || scanning || state.scan.running
  return <>
    <SectionHeading title="经验与学习" description="管理任务中积累的规则及其适用范围。" />
    <div className="stack">
      <section className="panel">
        <div className="panel-header"><div><h2>自动总结</h2><p>{state?.settings.enabled ? '已开启' : '已关闭'}
          {state?.scan.lastScan && ` · 最近扫描 ${dateTime(state.scan.lastScan)}`}
          {state?.settings.enabled && state.scan.nextScan && ` · 下次检查 ${dateTime(state.scan.nextScan)}`}
          {state?.scan.running && ' · 扫描中'}</p></div>
          <div className="action-row">
            <button className="button" disabled={!state} onClick={() => {
              if (state) setConfig({ ...state.settings, projects: state.settings.projects.filter(entry => catalog.projects.some(project => project.id === entry.projectId && !project.archivedAt))
                .map(entry => entry.iterationId && !catalog.iterations.some(iteration => iteration.id === entry.iterationId)
                  ? { ...entry, iterationId: undefined, allowApi: false } : entry) })
            }}>配置自动总结</button>
            <button type="button" className="button" disabled={scanDisabled} onClick={() => void scanNow()}>
              {scanning ? '正在执行…' : '执行'}
            </button>
          </div>
        </div>
        {(scanNotice || scanError) && <div className="scope-body">
          {scanNotice && <p className="caption" role="status">{scanNotice}</p>}
          <ErrorLine text={scanError} />
        </div>}
        {state?.settings.enabled && state.scan.error && <div className="scope-body"><ErrorLine text={state.scan.error} /></div>}
      </section>
      <section className="panel">
        <div className="panel-header"><h2>经验库</h2>
          <select aria-label="筛选适用范围" value={scope} onChange={event => setScope(event.target.value)}>
            <option value="all">全部范围</option><option value="">跨项目</option>
            {catalog.projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
        </div>
        <div className="scope-body">
          <div className="action-row" aria-label="按经验状态筛选">{Object.entries(experienceStatusLabels).map(([status, label]) =>
            <button className={`button compact${filter === status ? ' primary' : ''}`} key={status} type="button" aria-pressed={filter === status}
              onClick={() => setFilter(status as ExperienceStatus)}>{label}{items && ` · ${scoped.filter(item => item.status === status).length}`}</button>)}</div>
          <ErrorLine text={error} />
          {!visible.length && !error && <p className="caption">{items ? `暂无${experienceStatusLabels[filter]}经验。` : '正在加载经验…'}</p>}
          {visible.map(item => <article className="event-item" key={item.id}><div className="scope-body">
            <div className="action-row">
              <span className="chip">{item.projectId ? catalog.projects.find(project => project.id === item.projectId)?.name ?? '项目' : '跨项目'}</span>
              {item.iterationId && <span className="chip">{catalog.iterations.find(iteration => iteration.id === item.iterationId)?.name ?? '迭代'}</span>}
              <span className="chip">{item.taskType ? taskTypeLabel(item.taskType) : '所有任务类型'}</span>
              <span className="caption">{item.feedback.helpful} 次有帮助 · {item.feedback.inapplicable} 次不适用</span>
            </div>
            <div className="experience-text">{item.text}</div>
            {item.guideNote && <p className="caption">{item.guideNote}</p>}
            <details className="resource-detail"><DisclosureSummary>查看来源 · {item.sources.length} 条</DisclosureSummary>
              {item.sources.map(source => {
                const turnId = source.turnId ?? (source.turn ? `${source.runId}-${source.turn}` : undefined)
                return <div className="scope-body" key={`${source.runId}:${source.seq ?? turnId ?? 'goal'}`}>
                  <div className="action-row">
                    <a href={`${pageHash('runs', source.runId)}${turnId ? `?turn=${encodeURIComponent(turnId)}` : '?records'}`}>{source.title}</a>
                    {source.verification && <span className="caption">{verificationLabels[source.verification]}</span>}
                  </div>
                  <blockquote className="experience-text">{source.text}</blockquote>
                </div>
              })}
            </details>
            <div className="action-row">
              <button className="button compact" disabled={busy} onClick={() => setEditing(item)}>{item.status === 'pending' ? '审核' : '编辑'}</button>
              {item.status === 'active' && <button className="button compact" disabled={busy}
                onClick={() => void update(item, 'disabled').catch(error => setError(message(error)))}>停用</button>}
              {item.status === 'pending' && <button className="button compact" disabled={busy}
                onClick={() => void update(item, 'dismissed').catch(error => setError(message(error)))}>忽略</button>}
              {item.status !== 'active' && <button type="button" className="button compact danger" disabled={busy}
                onClick={() => void remove(item)}>删除经验</button>}
            </div>
          </div></article>)}
        </div>
      </section>
    </div>
    {config && <LearningSettings catalog={catalog} value={config} change={setConfig} close={() => setConfig(undefined)} save={async () => {
      const settings = await request<ExperienceSettings>(settingsPath, 'PUT', config)
      setState({ settings, scan: { running: false } })
      setConfig(undefined)
    }} />}
    {editing && <Dialog title="编辑经验" onClose={closeEditor}>
      <EditForm onClose={closeEditor} submitDisabled={editInvalid} saveDisabled={editInvalid}
        submitLabel={editing.status === 'active' ? '保存经验' : '确认并启用'} onSubmit={() => update(editing, 'active')}
        onSave={editing.status === 'active' ? undefined : () => update(editing, editing.status)}>
        <Field label="经验正文"><textarea required rows={5} maxLength={experienceTextLimit} value={editing.text}
          onChange={event => setEditing({ ...editing, text: event.target.value })} /></Field>
        <Field label="适用项目" detail="共享时请保留通用规则，移除项目专用信息。">
          <select value={editing.projectId} onChange={event => setEditing({ ...editing, projectId: event.target.value, iterationId: undefined })}>
            <option value="">跨项目</option>{catalog.projects.filter(item => !item.archivedAt || item.id === editing.projectId)
              .map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
        </Field>
        {editing.projectId && <Field label="适用迭代"><select value={editing.iterationId ?? ''}
          onChange={event => setEditing({ ...editing, iterationId: event.target.value || undefined })}>
          <option value="">整个项目</option>
          {catalog.iterations.filter(item => item.projectId === editing.projectId && (!item.archivedAt || item.id === editing.iterationId))
            .map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></Field>}
        <ExperienceTaskType value={editing.taskType} change={taskType => setEditing({ ...editing, taskType })} />
        {editing.guideNote && <p className="caption">{editing.guideNote}</p>}
      </EditForm>
    </Dialog>}
  </>
}

export function ExperienceTaskType({ value, change }: { value?: string; change: (value?: string) => void }) {
  const [custom, setCustom] = useState(() => !!value && !taskTypeDefinition(value))
  return <>
    <Field label="适用任务类型"><select value={custom ? 'custom' : value ?? ''} onChange={event => {
      const selected = event.target.value
      setCustom(selected === 'custom')
      change(selected === 'custom' ? '' : selected || undefined)
    }}>
      <option value="">所有任务类型</option>
      <TaskTypeOptions />
      <option value="custom">自定义类型</option>
    </select></Field>
    {custom && <Field label="自定义任务类型"><input required maxLength={100} value={value ?? ''}
      onChange={event => change(event.target.value)} /></Field>}
  </>
}

function LearningSettings({ catalog, value, change, close, save }: {
  catalog: Catalog; value: ExperienceSettings; change: (value: ExperienceSettings) => void; close: () => void; save: () => Promise<void>
}) {
  return <Dialog wide title="配置自动总结" onClose={close}>
    <EditForm onClose={close} submitLabel="保存设置" onSubmit={save} submitDisabled={value.enabled && !canScan(catalog, value)}>
      <Check checked={value.enabled} onChange={enabled => change({ ...value, enabled })} detail="关闭后停止后台扫描，已启用经验仍用于任务。">自动总结经验</Check>
      <ScanOptionsFields catalog={catalog} value={value} change={change} />
    </EditForm>
  </Dialog>
}

function canScan(catalog: Catalog, value: ExperienceSettings) {
  const external = usesCloudInference(catalog.engines.find(engine => engine.id === value.executorId))
  const engine = catalog.engineAvailability?.find(item => item.id === value.executorId)
  const projects = value.projects.filter(scope => catalog.projects.some(project => project.id === scope.projectId && !project.archivedAt)
    && (!scope.iterationId || catalog.iterations.some(iteration => iteration.id === scope.iterationId && iteration.projectId === scope.projectId && !iteration.archivedAt)))
  return projects.length > 0 && hasExecutor(catalog, value.executorId, 'optimization')
    && (!engine || (!!engine.executable && engine.health?.auth !== 'required'))
    && (!external || projects.every(item => item.allowApi))
}

function ScanOptionsFields({ catalog, value, change }: {
  catalog: Catalog; value: ExperienceSettings; change: (value: ExperienceSettings) => void
}) {
  const executorLabel = useId()
  const [checking, setChecking] = useState(false)
  const [checked, setChecked] = useState<{ status: 'ready' | 'unknown'; message: string }>()
  const [checkError, setCheckError] = useState('')
  const external = !!value.executorId && usesCloudInference(catalog.engines.find(engine => engine.id === value.executorId))
  const projects = catalog.projects.filter(project => !project.archivedAt)
  const selectedId = new Set(value.projects.map(item => item.projectId))
  function editScope(projectId: string, patch: Partial<ExperienceSettings['projects'][number]>) {
    change({ ...value, projects: value.projects.map(item => item.projectId === projectId ? { ...item, ...patch } : item) })
  }
  async function checkExecutor() {
    setChecking(true)
    setChecked(undefined)
    setCheckError('')
    try {
      setChecked(await request<NonNullable<typeof checked>>('/experiences/check-executor', 'POST', { executorId: value.executorId }))
    } catch (error) { setCheckError(message(error)) }
    finally { setChecking(false) }
  }
  return <>
    <div className="field">
      <span id={executorLabel}>默认执行器</span>
      <div className="directory-address">
        <select value={value.executorId} aria-labelledby={executorLabel} aria-describedby={`${executorLabel}-hint`} disabled={checking}
          onChange={event => {
            setChecked(undefined)
            setCheckError('')
            change({ ...value, executorId: event.target.value, projects: value.projects.map(item => ({ ...item, allowApi: false })) })
          }}>
          <option value="">选择 Agent 或 API</option><ExecutorOptions catalog={catalog} purpose="optimization" />
        </select>
        <button type="button" className="button" disabled={checking || !hasExecutor(catalog, value.executorId, 'optimization')}
          onClick={() => void checkExecutor()}>{checking ? '检测中…' : '检测'}</button>
      </div>
      <small id={`${executorLabel}-hint`}>本机引擎也可能使用其连接的模型服务。</small>
      {checked && <small role="status">{checked.status === 'ready' ? '检测通过' : '认证待确认'} · {checked.message}</small>}
      <ErrorLine text={checkError} />
    </div>
    <div className="form-columns">
      <Field label="回看范围（天）"><input type="number" min={1} max={90} required value={value.lookbackDays || ''}
        onChange={event => change({ ...value, lookbackDays: Number(event.target.value) })} /></Field>
      <Field label="扫描间隔（小时）"><input type="number" min={1} max={168} required value={value.intervalHours || ''}
        onChange={event => change({ ...value, intervalHours: Number(event.target.value) })} /></Field>
    </div>
      <div className="stack"><strong>参与扫描的项目</strong>
        {projects.map(project => {
          const entry = value.projects.find(item => item.projectId === project.id)
          return <div className="stack" key={project.id}>
            <Check checked={selectedId.has(project.id)} onChange={checked => change({ ...value, projects: checked
              ? [...value.projects, { projectId: project.id, allowApi: false }] : value.projects.filter(item => item.projectId !== project.id) })}>{project.name}</Check>
            {entry && <>
              <Field label="扫描迭代"><select value={entry.iterationId ?? ''}
                onChange={event => editScope(project.id, { iterationId: event.target.value || undefined })}>
                <option value="">整个项目</option>{catalog.iterations.filter(item => item.projectId === project.id && (!item.archivedAt || item.id === entry.iterationId))
                  .map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select></Field>
              {external && <Check checked={entry.allowApi} onChange={allowApi => editScope(project.id, { allowApi })}>
                允许将此项目裁剪后的任务记录发送给所选云端模型
              </Check>}
            </>}
          </div>
        })}
      </div>
  </>
}
