import { useEffect, useState } from 'react'
import { Cable } from 'lucide-react'
import type { Iteration, Project } from '../../shared/contracts.ts'
import { workspaceMcpInstruction } from '../../shared/workspaces.ts'
import type { WorkspaceSharing } from '../../shared/workspaces.ts'
import { request } from '../api.ts'
import { Dialog, DisclosureSummary, ErrorLine, Field, message } from '../components/ui.tsx'

type Connection = { config: object; cursorHooks: object }

export function WorkspaceSharingButton({ project, iterations }: { project: Project; iterations: Iteration[] }) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className="button" onClick={() => setOpen(true)}><Cable size={15} />共享上下文</button>
    {open && <WorkspaceSharingDialog project={project} iterations={iterations} close={() => setOpen(false)} />}
  </>
}

function WorkspaceSharingDialog({ project, iterations, close }: { project: Project; iterations: Iteration[]; close: () => void }) {
  const [sharing, setSharing] = useState<WorkspaceSharing>()
  const [directory, setDirectory] = useState('')
  const [iteration, setIteration] = useState('auto')
  const [connection, setConnection] = useState<Connection>()
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const path = `/workspaces/${encodeURIComponent(project.id)}`
  const availableIteration = iteration === 'auto' || iteration === 'project' || iterations.some(item => item.id === iteration)

  useEffect(() => {
    let active = true
    void request<WorkspaceSharing>(path).then(value => {
      if (!active) return
      setSharing(value)
      setDirectory(value.directory)
      const configured = value.workspaces.find(item => item.directory === value.directory)?.configuredIterationId
      setIteration(configured === null ? 'project' : configured ?? 'auto')
    }).catch(error => { if (active) setError(message(error)) })
    return () => { active = false }
  }, [path])

  function select(value: string) {
    const configured = sharing?.workspaces.find(item => item.directory === value)?.configuredIterationId
    setDirectory(value)
    setIteration(configured === null ? 'project' : configured ?? 'auto')
    setConnection(undefined)
    setStatus('')
  }

  async function save(connect: boolean) {
    setBusy(true)
    setError('')
    setStatus('')
    try {
      const iterationId = iteration === 'auto' ? undefined : iteration === 'project' ? null : iteration
      const value = await request<WorkspaceSharing>(path, 'PUT', { directory, iterationId })
      setSharing(value)
      setStatus('已保存工作区设置')
      if (connect) {
        setConnection(await request<Connection>(`${path}/connection`, 'POST', { directory }))
        setSharing({ ...value, mcpEnabled: true })
      }
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }

  async function revoke() {
    setBusy(true)
    setError('')
    try {
      await request(`${path}/connection`, 'DELETE')
      setSharing(value => value && { ...value, mcpEnabled: false })
      setConnection(undefined)
      setStatus('已撤销此项目的 MCP 连接')
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }

  async function setAutomatic(enabled: boolean) {
    setBusy(true)
    setError('')
    setStatus('')
    try {
      const automatic = await request<NonNullable<WorkspaceSharing['automatic']>>(`${path}/automatic`, 'PUT', { enabled })
      setSharing(value => value && { ...value, automatic })
      setStatus(enabled ? '已重新检查项目级 MCP 配置' : '已停用自动接入')
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }

  const automatic = sharing?.automatic
  const configs = automatic?.results.filter(item => item.directory === directory) ?? []
  const issues = configs.filter(item => item.issue)

  return <Dialog wide title="共享上下文" note="为当前项目的各个工作区选择迭代。Front Day 和外部 GUI 会读取同一份项目资料。" onClose={close}>
    <div className="dialog-body">
      {sharing ? <>
        <Field label="工作区"><select value={directory} disabled={busy} onChange={event => select(event.target.value)}>
          {sharing.workspaces.map(item => <option value={item.directory} key={item.directory}>{item.directory}</option>)}
        </select></Field>
        <Field label="共享迭代"><select value={iteration} disabled={busy} onChange={event => { setIteration(event.target.value); setStatus('') }}>
          <option value="auto">自动使用已激活的迭代</option>
          <option value="project">只使用项目资料</option>
          {!availableIteration && <option value={iteration}>原关联迭代不可用</option>}
          {iterations.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
        </select></Field>
        <p className="caption">保存后，Front Day 新建任务默认使用这个工作区。各工作区的迭代关联独立保存。</p>
        {automatic && <>
          <div className="action-row">
            <strong>项目级 MCP</strong>
            {automatic.enabled && <button type="button" className="button compact" disabled={busy} onClick={() => void setAutomatic(true)}>重新检查</button>}
            <button type="button" className="button compact" disabled={busy} onClick={() => void setAutomatic(!automatic.enabled)}>
              {automatic.enabled ? '停用自动接入' : '启用自动接入'}
            </button>
          </div>
          {automatic.enabled && <p className="caption">{configs.length && !issues.length
            ? '已配置 Cursor 和 Claude Code。首次打开工作区时，按客户端提示启用。'
            : 'Front Day 会定期检查工作区配置。'}</p>}
          {issues.map(item => <ErrorLine key={item.file} text={[item.file, item.issue].filter(Boolean).join(' · ')} />)}
        </>}
        {connection && <>
          <Field label="本机 MCP 配置" detail="合并到 GUI 的用户级配置并启用此连接。连接密钥请保留在本机。">
            <textarea className="mono" readOnly rows={9} value={JSON.stringify(connection.config, null, 2)} onFocus={event => event.target.select()} />
          </Field>
          <details className="optional-fields"><DisclosureSummary>配置自动加载</DisclosureSummary><div className="optional-body">
            <Field label="Cursor 会话钩子" detail="将配置合并到此工作区的 .cursor/hooks.json，会话建立时自动读取简报。">
              <textarea className="mono" readOnly rows={7} value={JSON.stringify(connection.cursorHooks, null, 2)} onFocus={event => event.target.select()} />
            </Field>
            <Field label="项目指令" detail="将此规则加入项目指令，已有会话也能按任务刷新资料。">
              <textarea readOnly rows={3} value={workspaceMcpInstruction} onFocus={event => event.target.select()} />
            </Field>
          </div></details>
        </>}
      </> : !error && <p className="caption" role="status">正在读取工作区…</p>}
      <ErrorLine text={error} />
      {status && <p className="caption" role="status">{status}</p>}
    </div>
    <div className="dialog-footer action-row">
      {sharing?.mcpEnabled && <button type="button" className="button" disabled={busy} onClick={() => void revoke()}>撤销手动 MCP 连接</button>}
      <button type="button" className="button" disabled={busy || !sharing || !availableIteration} onClick={() => void save(false)}>保存工作区设置</button>
      <button type="button" className="button" disabled={busy || !sharing || !availableIteration} onClick={() => void save(true)}>生成 MCP 配置</button>
    </div>
  </Dialog>
}
