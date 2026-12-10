import { useEffect, useState } from 'react'
import { Folder } from 'lucide-react'
import type { Engine, Iteration, LaunchCheckResult, Project, Run } from '../../shared/contracts.ts'
import { engineGuides } from '../../shared/engines.ts'
import { request } from '../api.ts'
import { EngineCommand } from '../catalog/EnginesView.tsx'
import { Dialog, EditForm, ErrorLine, ExternalLink, Field, message } from '../components/ui.tsx'
import { RichTextInput } from '../rich-text/RichTextInput.tsx'
import type { RichTextValue } from '../rich-text/RichTextContent.tsx'
import { taskGoalPayload } from './task-goal.ts'

const example = '请检查这个项目。用三点说明项目用途、如何启动和主要代码入口，并为每一点列出依据的文件路径。'

export function FirstReadOnlyTask({ project, iteration, directory, engines, close, onStart }: {
  project: Project; iteration?: Iteration; directory?: string; engines: Engine[]; close: () => void; onStart: (run: Run) => void
}) {
  const [requestId] = useState(() => crypto.randomUUID())
  const [goal, setGoal] = useState<RichTextValue>({ text: example, images: [] })
  const codex = engines.filter(engine => engine.provider === 'codex')
  const [selection, setSelection] = useState('')
  const engineId = codex.find(engine => engine.id === selection)?.id ?? codex[0]?.id ?? ''
  const [checkVersion, setCheckVersion] = useState(0)
  const [check, setCheck] = useState<{ key: string; result?: LaunchCheckResult; error?: string }>()
  const iterationId = iteration?.id ?? null
  const projectId = project.id
  const key = JSON.stringify([engineId, projectId, iterationId, directory, checkVersion])
  const result = check?.key === key ? check.result : undefined
  const health = result?.firstReadOnlyHealth
  const ready = !!health?.connected && health.auth === 'ready' && !!health.sessionReady
  const checking = !!engineId && check?.key !== key
  const guide = engineGuides.codex

  useEffect(() => {
    if (!engineId) return
    const controller = new AbortController()
    void request<LaunchCheckResult>('/runs/launch-check', 'POST', {
      requestId, projectId, iterationId, workspaceDirectory: directory, engineId, firstReadOnly: true,
    }, controller.signal).then(result => {
      if (!controller.signal.aborted) setCheck({ key, result })
    }, error => {
      if (!controller.signal.aborted) setCheck({ key, error: message(error) })
    })
    return () => controller.abort()
  }, [directory, engineId, iterationId, key, projectId, requestId])

  async function start() {
    if (!ready) throw new Error('请先通过 Codex 只读连接检查')
    if (!goal.text.trim() && !goal.images.length) throw new Error('请输入任务目标')
    onStart(await request<Run>('/runs', 'POST', {
      requestId, projectId, iterationId, workspaceDirectory: directory, engineId,
      firstReadOnly: true, start: true, ...await taskGoalPayload(goal),
    }))
  }

  return <Dialog title="运行首个只读任务" onClose={close}>
    <EditForm onClose={close} onSubmit={start} submitLabel="开始只读任务" submitDisabled={!ready || !goal.text.trim() && !goal.images.length}>
      <div className="task-project">
        <div className="list-icon"><Folder size={18} /></div>
        <div><strong>{project.name} / {iteration?.name ?? '项目级任务'}</strong>
          <p className="mono path">{result?.directory ?? directory ?? project.directory}</p></div>
      </div>
      <Field label="本机执行器">
        <select value={engineId} onChange={event => setSelection(event.target.value)} disabled={!codex.length}>
          {!codex.length && <option value="">未配置 Codex</option>}
          {codex.map(engine => <option key={engine.id} value={engine.id}>{engine.name}</option>)}
        </select>
      </Field>
      <p className="caption">使用 Codex 只读沙箱，拒绝额外授权，不运行项目测试命令。Codex 可能将任务内容及它读取的代码发送给所连接的模型服务。此任务不会自动读取登记的在线要素。</p>
      <div className="event-item scope-body">
        <strong role="status">{checking ? '正在检查 Codex 连接…' : ready ? 'Codex 只读会话已就绪'
          : !engineId ? '请先添加 Codex 配置' : health?.auth === 'required' ? 'Codex 需要登录'
            : health && !health.installed ? '未找到 Codex CLI' : '只读连接尚未就绪'}</strong>
        <ErrorLine text={check?.key === key ? check.error ?? (!ready ? health?.message : undefined) ?? '' : ''} />
        {health?.auth === 'required' && <EngineCommand label="在终端登录" command={guide.login} executable={health.executable} codexHome={health.codexHome} />}
        {!ready && !checking && <div className="action-row">
          {(!engineId || !health?.installed) && <ExternalLink href={guide.docs}>Codex 安装说明</ExternalLink>}
          <a href="#/settings" target="_blank" rel="noreferrer">打开引擎与 API</a>
        </div>}
        <div className="action-row"><button type="button" className="button compact" disabled={checking}
          onClick={() => setCheckVersion(value => value + 1)}>重新检查</button></div>
      </div>
      <RichTextInput label="任务目标" placeholder="填写希望 Codex 检查的内容" value={goal} onChange={setGoal} />
    </EditForm>
  </Dialog>
}
