import { useEffect, useState } from 'react'
import { BookmarkPlus } from 'lucide-react'
import type { Catalog, Run } from '../../shared/contracts.ts'
import { usesCloudInference } from '../../shared/contracts.ts'
import { experienceTextLimit } from '../../shared/project-experiences.ts'
import type { AppliedExperience, ExperienceFeedback, ExperienceOrigin } from '../../shared/project-experiences.ts'
import { read, request } from '../api.ts'
import { Check, Dialog, EditForm, ErrorLine, ExecutorOptions, Field, hasExecutor, message } from '../components/ui.tsx'
import { ExperienceTaskType } from '../catalog/ExperiencesView.tsx'
import { pageHash } from '../routes.ts'

export function ExtractExperience({ run, catalog, focusTurn }: { run: Run; catalog: Catalog; focusTurn?: string }) {
  const [open, setOpen] = useState(false)
  const [notice, setNotice] = useState('')
  return <div className="action-row">
    <button className="button compact" type="button" onClick={() => setOpen(true)}><BookmarkPlus size={15} />提炼经验</button>
    {notice && <span className="caption" role="status">{notice} <a href={pageHash('experiences')}>查看经验</a></span>}
    {open && <ExperienceSourceDialog run={run} catalog={catalog} focusTurn={focusTurn} close={() => setOpen(false)} done={created => {
      setNotice(created ? `已启用 ${created} 条经验。` : '已有同范围、同正文的经验，可在经验库管理。')
      setOpen(false)
    }} />}
  </div>
}

function ExperienceSourceDialog({ run, catalog, focusTurn, close, done }: {
  run: Run; catalog: Catalog; focusTurn?: string; close: () => void; done: (created: number) => void
}) {
  const path = `/runs/${encodeURIComponent(run.id)}/experience-extraction`
  const [turns, setTurns] = useState<{ id: string; label: string }[]>()
  const [turn, setTurn] = useState(focusTurn ?? '')
  const [scope, setScope] = useState<ExperienceOrigin['scope']>(run.iteration ? 'iteration' : 'project')
  const [taskType, setTaskType] = useState(run.taskType || undefined)
  const [texts, setTexts] = useState([''])
  const [executorId, setExecutorId] = useState('')
  const [mode, setMode] = useState<'manual' | 'executor'>('manual')
  const [allowExternal, setAllowExternal] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [generatedFrom, setGeneratedFrom] = useState<string>()
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    void read<{ turns: NonNullable<typeof turns>; executorId: string }>(path, controller.signal).then(result => {
      if (controller.signal.aborted) return
      setTurns(result.turns)
      setTurn(current => result.turns.some(item => item.id === current) ? current : '')
      setExecutorId(result.executorId)
    }).catch(error => {
      if (!controller.signal.aborted) setError(message(error))
    })
    return () => controller.abort()
  }, [path])
  const external = !!executorId && usesCloudInference(catalog.engines.find(engine => engine.id === executorId))
  async function generate() {
    setGenerating(true)
    setError('')
    setNotice('')
    try {
      const result = await request<string[]>(path, 'POST', { executorId, turn: turn || undefined, allowExternal })
      if (result.length) { setTexts(result); setGeneratedFrom(turn); setNotice('请核对、修改或删去建议后提交。') }
      else setNotice('未生成可复用的经验，可以手动填写。')
    } catch (error) { setError(message(error)) }
    finally { setGenerating(false) }
  }
  const sourceChanged = mode === 'executor' && generatedFrom !== undefined && generatedFrom !== turn
  return <Dialog wide title="提炼经验" onClose={close}>
    <EditForm onClose={close} submitLabel="提交并启用" submitDisabled={generating || sourceChanged || !texts.some(text => text.trim())
      || taskType?.trim() === '' || (!!turn && !turns)} onSubmit={async () => {
      const { created } = await request<{ created: number }>(path, 'PUT', {
        turn: turn || undefined, scope, taskType: taskType?.trim() || undefined, texts: texts.filter(text => text.trim()),
      })
      done(created)
    }}>
      <ErrorLine text={error} />
      <div className="form-columns">
        <Field label="提炼范围" detail="可选当前会话的任一已结束轮次。整个任务仅包含当前这次提交。"><select disabled={generating} value={turn} onChange={event => setTurn(event.target.value)}>
          <option value="">整个任务</option>{turns?.map((item, index) => <option key={item.id} value={item.id}>第 {index + 1} 轮 · {item.label}</option>)}
        </select></Field>
        <Field label="录入方式"><select disabled={generating} value={mode} onChange={event => setMode(event.target.value as typeof mode)}>
          <option value="manual">手动输入</option><option value="executor">让执行器提炼</option>
        </select></Field>
      </div>
      {mode === 'executor' && <>
        <Field label="提炼执行器"><select disabled={generating} value={executorId} onChange={event => { setExecutorId(event.target.value); setAllowExternal(false) }}>
          <option value="">选择 Agent 或 API</option><ExecutorOptions catalog={catalog} purpose="optimization" />
        </select></Field>
        {external && <Check checked={allowExternal} onChange={setAllowExternal} detail="发送前会过滤疑似凭据，含受限资料的 Agent 消息会被排除。">
          允许将裁剪后的任务记录发送给所选云端模型
        </Check>}
        <div className="action-row"><button className="button" type="button" disabled={generating || (!!turn && !turns)
          || !hasExecutor(catalog, executorId, 'optimization') || !!(external && !allowExternal)} onClick={() => void generate()}>
          {generating ? '正在提炼…' : '生成建议'}</button></div>
        {(notice || sourceChanged) && <p className="caption" role="status">{sourceChanged ? '提炼范围已变化，请重新生成建议或切换为手动输入。' : notice}</p>}
      </>}
      {texts.map((text, index) => <Field key={index} label={texts.length > 1 ? `经验 ${index + 1}` : '经验正文'}
        detail={texts.length > 1 ? '清空本条即可从提交中移除。' : undefined}>
        <textarea rows={4} disabled={generating} maxLength={experienceTextLimit} value={text}
          onChange={event => setTexts(current => current.map((item, i) => index === i ? event.target.value : item))} />
      </Field>)}
      <Field label="适用范围" detail={scope === 'global' ? '跨项目使用时，请移除项目专用信息。' : undefined}>
        <select value={scope} onChange={event => setScope(event.target.value as typeof scope)}>
          {run.iteration && <option value="iteration">当前迭代</option>}
          <option value="project">当前项目</option><option value="global">跨项目</option>
        </select>
      </Field>
      <ExperienceTaskType value={taskType} change={setTaskType} />
    </EditForm>
  </Dialog>
}

export function AppliedExperiences({ runId, entries, allowFeedback }: { runId: string; entries: AppliedExperience[]; allowFeedback: boolean }) {
  const path = `/runs/${encodeURIComponent(runId)}/experience-feedback`
  const [values, setValues] = useState<Record<string, ExperienceFeedback>>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!allowFeedback) return
    const controller = new AbortController()
    void read<Record<string, ExperienceFeedback>>(path, controller.signal).then(setValues).catch(error => {
      if (!controller.signal.aborted) setError(message(error))
    })
    return () => controller.abort()
  }, [path, allowFeedback])

  async function send(item: AppliedExperience, value: ExperienceFeedback) {
    setBusy(true)
    setError('')
    try {
      await request(path, 'PUT', { experienceId: item.id, revision: item.revision, value })
      setValues(current => ({ ...current, [`${item.id}:${item.revision}`]: value }))
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }

  return <details className="event-item" open><summary>本次使用的项目经验 · {entries.length} 条</summary>
    <div className="scope-body">
      {entries.map(item => <div key={item.id} className="stack">
        <div className="experience-text">{item.text}</div>
        {allowFeedback && <div className="action-row" role="group" aria-label="经验反馈">
          {(['helpful', 'inapplicable'] as const).map(value => {
            const selected = values?.[`${item.id}:${item.revision}`] === value
            return <button key={value} type="button" className={`button compact${selected ? ' primary' : ''}`} disabled={busy || !values}
              aria-pressed={selected} onClick={() => void send(item, value)}>{value === 'helpful' ? '有帮助' : '不适用'}</button>
          })}
        </div>}
      </div>)}
      <ErrorLine text={error} />
    </div>
  </details>
}
