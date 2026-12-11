import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { ApiExecutor, Run } from '../shared/contracts.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { deleteExperience, draftFromSource, experienceSources, experienceTurns, feedbackForRun, listProjectExperiences, matchingExperiences,
  pendingExperienceCount, saveExperienceFeedback, scanProjectExperiences, submitExperiences, suggestExperience, updateExperience } from '../server/project-experiences.ts'
import { ExperienceLearning, checkExperienceExecutor, experienceGenerator, experienceSettings, saveExperienceSettings } from '../server/experience-learning.ts'
import { continuationOutputs, preparePrompts } from '../server/run/workflow-context.ts'
import { stamp } from '../server/run/continuation-context.ts'
import { Workflow } from '../server/run/workflow.ts'
import { Store } from '../server/storage/index.ts'

function fixture(t: import('node:test').TestContext) {
  const store = new Store(':memory:')
  const origin = () => 'http://127.0.0.1:4317'
  const workflow = new Workflow(store, () => defaultPreferences, origin)
  t.after(async () => { await workflow.close(); store.close() })
  const project = store.saveConfig('projects', { name: '示例', directory: process.cwd(), description: '', testCommand: null,
    agentGuide: { text: '修改功能后更新应用内帮助', mode: 'with-elements', share: 'shared' } })
  const iteration = store.saveIteration({ projectId: project.id, name: '本期', description: '' })
  const engine = store.saveConfig('engines', { name: '本地引擎', provider: 'codex', executable: '', model: '', mode: 'ask' })
  async function completed(goal: string, input: Partial<Parameters<Workflow['dispatch']>[0]> = {}) {
    const run = await workflow.dispatch({ requestId: randomUUID(), projectId: project.id, engineId: engine.id,
      taskType: 'feature', goal, brief: '', start: false, ...input })
    run.started = true
    run.status = 'succeeded'
    run.attempts = [[{ number: 1, status: 'succeeded', startedAt: run.createdAt, output: '执行产出', sessionId: randomUUID() }]]
    store.saveRun(run)
    return run
  }
  function correction(run: Run, text: string) {
    const turn = store.append(run, 'turn', 'started', { text: run.goal })
    return store.append(run, 'turn', 'supplement', { turn: turn.seq, text })
  }
  return { store, origin, workflow, project, iteration, completed, correction }
}

test('手工提炼保留已送达的来源，人工确认后匹配范围，停用后保留历史和反馈', async t => {
  const { store, project, iteration, completed, correction } = fixture(t)
  const run = await completed('新增功能入口', { iterationId: iteration.id })
  store.append(run, 'input', '补充消息', { text: '还未送达的引导' })
  const { seq } = correction(run, '修改功能后更新应用内帮助')
  assert.deepEqual(experienceSources(store, run.id).sources.map(item => item.seq), [seq])
  assert.equal((await draftFromSource(store, { runId: run.id, seq }, '修改功能后更新应用内帮助')).created, 1)
  assert.equal((await draftFromSource(store, { runId: run.id, seq }, '修改功能后更新应用内帮助')).created, 0)
  const [draft] = listProjectExperiences(store, project.id)
  assert.equal(draft.status, 'pending')
  assert.equal(draft.iterationId, iteration.id)
  assert.match(draft.guideNote!, /项目指引已包含/)
  assert.deepEqual(matchingExperiences(store, run), [])

  updateExperience(store, project.id, draft.id, { ...draft, status: 'active' })
  assert.throws(() => updateExperience(store, project.id, draft.id, { ...draft, status: 'disabled' }), /经验已变更/)
  assert.deepEqual(matchingExperiences(store, { ...run, taskType: 'other' }), [])
  assert.deepEqual(matchingExperiences(store, { ...run, iteration: undefined }), [])
  const [applied] = matchingExperiences(store, run)
  assert.equal(applied.id, draft.id)
  assert.throws(() => saveExperienceFeedback(store, run, applied.id, applied.revision, 'helpful'), /未使用此版本/)
  run.attempts[0][0].projectExperiences = [applied]
  store.saveRun(run)
  saveExperienceFeedback(store, run, applied.id, applied.revision, 'helpful')
  saveExperienceFeedback(store, run, applied.id, applied.revision, 'inapplicable')
  assert.equal(feedbackForRun(store, run.id)[`${applied.id}:${applied.revision}`], 'inapplicable')
  updateExperience(store, project.id, draft.id, { ...draft, revision: applied.revision, status: 'disabled' })
  assert.deepEqual(matchingExperiences(store, run), [])
  assert.equal(store.getRun(run.id)!.attempts[0][0].projectExperiences?.[0].text, draft.text)
  assert.deepEqual(listProjectExperiences(store, project.id)[0].feedback, { helpful: 0, inapplicable: 1 })
})

test('菜单标识统计待确认经验，审核或忽略后归零', async t => {
  const { store, project, completed, correction } = fixture(t)
  assert.equal(pendingExperienceCount(store), 0)
  const run = await completed('菜单标识')
  const { seq } = correction(run, '修改功能后同步帮助')
  await draftFromSource(store, { runId: run.id, seq }, '修改功能时同步应用内帮助')
  assert.equal(pendingExperienceCount(store), 1)
  const [draft] = listProjectExperiences(store, project.id)
  updateExperience(store, project.id, draft.id, { ...draft, status: 'dismissed' })
  assert.equal(pendingExperienceCount(store), 0)
  await draftFromSource(store, { runId: run.id, seq }, '调整入口时同步帮助说明')
  assert.equal(pendingExperienceCount(store), 1)
  const pending = listProjectExperiences(store, project.id).find(item => item.status === 'pending')!
  updateExperience(store, project.id, pending.id, { ...pending, status: 'active' })
  assert.equal(pendingExperienceCount(store), 0)
})

test('扫描要求来自独立续改链的真实引用并去重', async t => {
  const { store, project, completed, correction } = fixture(t)
  const root = await completed('创建入口 A')
  correction(root, '入口变更需要更新说明')
  const child = await completed('记得同步说明页', { continuation: { parentId: root.id, mode: 'handoff' } })
  assert.equal(store.runRootId(child.id), root.id)
  assert.deepEqual(await scanProjectExperiences(store, project.id, async () => assert.fail('同一条链不足以调用引擎')),
    { created: 0, enoughEvidence: false })
  const other = await completed('创建入口 B')
  correction(other, '也要同步说明页')
  const generate = async (input: string, instructions: string) => {
    assert.match(instructions, /适用于一类问题的规则/)
    assert.match(instructions, /正文已经归纳为一类问题/)
    const { evidence } = JSON.parse(input) as { evidence: { rootId: string; index: number }[] }
    const same = evidence.filter(item => item.rootId === root.id).map(item => item.index)
    const distinct = [same[0], evidence.find(item => item.rootId === other.id)!.index]
    return JSON.stringify([{ text: '同会话的建议', evidence: same }, { text: '未知来源', evidence: [0, 999] },
      { text: '功能入口变化时同步说明页', evidence: distinct }])
  }
  assert.deepEqual(await scanProjectExperiences(store, project.id, generate), { created: 1, enoughEvidence: true })
  assert.deepEqual(await scanProjectExperiences(store, project.id, generate), { created: 0, enoughEvidence: true })
  const [item] = listProjectExperiences(store, project.id)
  assert.equal(item.status, 'pending')
  assert.equal(new Set(item.sources.map(source => source.rootId)).size, 2)
})

test('Agent 总结可生成候选，独立验收印证后启用，扫描过滤鉴权材料', async t => {
  const { store, project, completed } = fixture(t)
  const text = '默认来源不可用时，改用已授权的备用来源并核对能否读到目标内容'
  const run = await completed('检查来源 A')
  Object.assign(run.attempts[0][0], {
    output: '备用来源已成功读取目标内容。Cookie: session=fixture-sensitive。',
    acceptance: { status: 'passed', message: '已核对结果' },
  })
  store.saveRun(run)
  const generate = async (input: string) => {
    assert.doesNotMatch(input, /fixture-sensitive|Cookie:/)
    const { evidence } = JSON.parse(input)
    assert.ok(evidence.every((item: { verification: string }) => item.verification === 'acceptance'))
    return JSON.stringify([{ text, evidence: evidence.map((_: unknown, index: number) => index), assessment: 'reusable' }])
  }
  await scanProjectExperiences(store, project.id, generate, { automatic: true })
  const [candidate] = listProjectExperiences(store, project.id)
  assert.equal(candidate.status, 'pending')
  assert.equal(candidate.sources[0].verification, 'acceptance')
  const next = await completed('检查来源 B')
  Object.assign(next.attempts[0][0], {
    output: '换用已授权资料来源并核对成功。',
    acceptance: { status: 'passed', message: '已核对结果' },
  })
  store.saveRun(next)
  await scanProjectExperiences(store, project.id, generate, { automatic: true, newRuns: [next.id] })
  const [enabled] = listProjectExperiences(store, project.id)
  assert.equal(enabled.id, candidate.id)
  assert.equal(enabled.status, 'active')
  assert.equal(new Set(enabled.sources.map(source => source.rootId)).size, 2)
})

test('手动提取与自动扫描共用脱敏总结和厂商 API 资料范围', async t => {
  const { store, project, completed } = fixture(t)
  const run = await completed('验证可读取的备用资料')
  const attempt = run.attempts[0][0]
  const detail = '用已登录的浏览器打开受授权的资料，并核对说明已加载。'
  attempt.output = `${'前置说明。'.repeat(105)}\nCookie: session=fixture-sensitive\n${detail}`
  attempt.handoff = { changes: '核对资料可读', verification: '目标说明已加载', files: '', constraints: '' }
  store.saveRun(run)
  const turn = store.append(run, 'turn', 'started', { text: run.goal }).seq
  store.append(run, 'turn', 'finished', { turn, status: 'succeeded', text: attempt.output })
  const turnId = `${run.id}-${turn}`
  let expected: string | undefined
  for (const external of [false, true]) {
    await scanProjectExperiences(store, project.id, async input => {
      const entry = JSON.parse(input).evidence[0]
      assert.equal(entry.verification, 'reported')
      assert.ok(entry.text.includes(detail))
      assert.doesNotMatch(input, /fixture-sensitive/)
      expected = entry.text
      return '[]'
    }, { external })
    for (const selection of [undefined, turnId]) {
      await suggestExperience(store, run.id, selection, async input => {
        const [entry] = JSON.parse(input).agentSummaries
        assert.equal(entry.text, expected)
        assert.doesNotMatch(input, /fixture-sensitive/)
        return '[]'
      }, external)
    }
  }
  store.saveAgentGuide('projects', project.id, { ...project.agentGuide!, share: 'local' })
  store.saveRun(run)
  await suggestExperience(store, run.id, turnId, async input => {
    assert.deepEqual(JSON.parse(input).agentSummaries, [])
    return '[]'
  }, true)
  assert.deepEqual(await scanProjectExperiences(store, project.id, async () => assert.fail('云端不接收使用仅本机指引的总结'), { external: true }),
    { created: 0, enoughEvidence: false })
})

test('云端和本地均可手动提炼所选轮次中的可共享过程证据', async t => {
  const { store, completed } = fixture(t)
  const run = await completed('整理看板资料')
  const turn = store.append(run, 'turn', 'started', { text: run.goal }).seq
  const detail = '常规登录失败后，用已经登录的浏览器访问 Tower，看板已成功加载。'
  store.append(run, 'agent_text', 'agent_message_chunk', { id: 'one', text: detail.slice(0, 12) })
  store.append(run, 'agent_text', 'agent_message_chunk', { id: 'one', text: detail.slice(12) + '\nCook' })
  store.append(run, 'agent_text', 'agent_message_chunk', { id: 'one', text: 'ie: session=fixture-sensitive\n执行产出' })
  store.append(run, 'agent_item', 'tool_call_update', { rawOutput: '原始工具输出' })
  store.append(run, 'turn', 'finished', { turn, status: 'succeeded', text: '执行产出' })
  const next = store.append(run, 'turn', 'started', { text: '后续要求' }).seq
  store.append(run, 'agent_text', 'agent_message_chunk', { id: 'one', text: '后续轮次消息' })
  store.append(run, 'turn', 'finished', { turn: next, status: 'succeeded', text: '执行产出' })
  const turnId = `${run.id}-${turn}`
  for (const external of [false, true]) {
    await suggestExperience(store, run.id, turnId, async (input, instructions) => {
      assert.equal(JSON.parse(input).turns[0].agentProgress, detail)
      assert.match(instructions, /优先保留有结果支持的备选路径/)
      assert.doesNotMatch(input, /fixture-sensitive|原始工具输出|后续轮次消息/)
      return '[]'
    }, external)
  }
  run.attempts[0][0].localExperienceContext = true
  store.saveRun(run)
  await suggestExperience(store, run.id, turnId, async input => {
    assert.equal(JSON.parse(input).turns[0].agentProgress, detail)
    return '[]'
  }, true)
})

test('扫描和手动提炼使用同样的过程证据和云端共享限制', async t => {
  const { store, project, completed } = fixture(t)
  const run = await completed('读取 Tower 看板')
  const attempt = run.attempts[0][0]
  attempt.localExperienceContext = true
  attempt.projectExperiences = [{ id: randomUUID(), revision: 1, text: '交付前核对看板内容' }]
  attempt.handoff = { changes: '', files: '', constraints: '', verification: '已核对看板内容' }
  store.saveRun(run)
  const turn = store.append(run, 'turn', 'started', { text: run.goal }).seq
  store.append(run, 'agent_text', 'agent_message_chunk', { text: '常规登录失败后，用已登录的浏览器打开 Tower 看板，读取了目标条目。\nCookie: session=fixture-sensitive' })
  store.append(run, 'turn', 'finished', { turn, status: 'succeeded', text: attempt.output })
  for (const external of [false, true]) {
    let progress = ''
    await suggestExperience(store, run.id, `${run.id}-${turn}`, async input => {
      progress = JSON.parse(input).turns[0].agentProgress
      assert.match(progress, /读取了目标条目/)
      return '[]'
    }, external)
    await scanProjectExperiences(store, project.id, async (input, instructions) => {
      assert.equal(JSON.parse(input).evidence[0].agentProgress, progress)
      assert.doesNotMatch(input, /fixture-sensitive/)
      assert.match(instructions, /优先保留有结果支持的备选路径/)
      return '[]'
    }, { external })
  }
  attempt.projectExperiences[0].text = 'Cookie: session=fixture-sensitive'
  store.saveRun(run)
  await suggestExperience(store, run.id, `${run.id}-${turn}`, async input => {
    const { turns, agentSummaries } = JSON.parse(input)
    assert.equal(turns[0].agentProgress, undefined)
    assert.deepEqual(agentSummaries, [])
    return '[]'
  }, true)
  const result = await scanProjectExperiences(store, project.id, async () => assert.fail('云端不得收到受限的 Agent 证据'), { external: true })
  assert.equal(result.enoughEvidence, false)
})

test('续改任务仍受来源任务明确的资料限制', async t => {
  const { store, project, completed } = fixture(t)
  const parent = await completed('读取受限资料', { apiFiles: false })
  const run = await completed('继续核对结果', { continuation: { parentId: parent.id, mode: 'resume' } })
  const attempt = run.attempts[0][0]
  attempt.handoff = { changes: '', files: '', constraints: '', verification: '已核对执行结果' }
  store.saveRun(run)
  await suggestExperience(store, run.id, undefined, async input => {
    assert.deepEqual(JSON.parse(input).agentSummaries, [])
    return '[]'
  }, true)
  await scanProjectExperiences(store, project.id, async input => {
    assert.equal(JSON.parse(input).evidence.some((source: { verification?: string }) => !!source.verification), false)
    return '[]'
  }, { external: true })
})

test('现有 CLI 按云端处理，显式配置的本地推理保留本地材料范围', async t => {
  const { store, project } = fixture(t)
  const cloud = store.listConfig('engines')[0]
  const local = store.saveConfig('engines', { ...cloud, inferenceLocation: 'local' })
  assert.equal(experienceGenerator(store, cloud.id).external, true)
  assert.equal(experienceGenerator(store, local.id).external, false)
  const settings = { ...experienceSettings(store), enabled: true, executorId: cloud.id,
    projects: [{ projectId: project.id, allowApi: false }] }
  await assert.rejects(saveExperienceSettings(store, settings, process.cwd()), /使用云端模型时，需要授权/)
})

test('仅有 Agent 自报验证的经验保留为待确认', async t => {
  const { store, project, completed } = fixture(t)
  for (const goal of ['检查 A', '检查 B']) {
    const run = await completed(goal)
    run.attempts[0][0].handoff = { changes: '改用已授权的备用来源', verification: '从备用来源读取到了目标说明', files: '', constraints: '' }
    store.saveRun(run)
  }
  await scanProjectExperiences(store, project.id, async () => '[{"text":"更换资料来源后核对目标说明是否可读","evidence":[0,1],"assessment":"reusable"}]',
    { automatic: true })
  assert.equal(listProjectExperiences(store, project.id)[0]?.status, 'pending')
})

test('扫描兼容常见执行器输出，坏条目不影响有效条目，无法读取时自动重试一次', async t => {
  const { store, project, completed, correction } = fixture(t)
  for (const goal of ['任务 A', '任务 B']) correction(await completed(goal), '交付前核对验收记录')
  let calls = 0
  const result = await scanProjectExperiences(store, project.id, async (_input, instructions) => {
    assert.match(instructions, /"assessment":"reusable"/)
    if (++calls === 1) return '以下是扫描结果，JSON 未生成完成。'
    assert.match(instructions, /上次结果无法读取/)
    const response = { experiences: [
      { text: '检查任务验收记录', evidence: ['0', '1'], assessment: 'reusable', guideNote: null },
      { text: '核对页面变化相关验收项', evidence: [0, 1], assessment: 'reusable|uncertain|conflict|covered' },
      { text: '缺少证据的建议', evidence: [0] },
      { text: '引用不存在的建议', evidence: [0, 100] },
    ] }
    return `提炼结果\n\`\`\`json\n${JSON.stringify(response)}\n\`\`\``
  }, { automatic: true })
  assert.deepEqual(result, { created: 2, enoughEvidence: true })
  const items = listProjectExperiences(store, project.id)
  assert.equal(items.find(item => item.text === '检查任务验收记录')?.status, 'active')
  assert.equal(items.find(item => item.text === '核对页面变化相关验收项')?.status, 'pending')

  calls = 0
  await assert.rejects(scanProjectExperiences(store, project.id, async () => {
    calls++
    return '[{"text":"缺少证据的建议","evidence":[0]}]'
  }), /执行器重试后仍未返回可读取的经验/)
  assert.equal(calls, 2)
  assert.equal(listProjectExperiences(store, project.id).length, 2)
})

test('删除只允许当前版本的非启用经验，并保留任务当时使用的正文', async t => {
  const { store, project, completed, correction } = fixture(t)
  const run = await completed('核对使用记录')
  const { seq } = correction(run, '记录验收结果')
  for (const status of ['pending', 'dismissed', 'disabled'] as const) {
    await draftFromSource(store, { runId: run.id, seq }, `验证 ${status} 的历史记录`)
    let [item] = listProjectExperiences(store, project.id)
    if (status === 'disabled') {
      updateExperience(store, project.id, item.id, { ...item, status: 'active' })
      item = listProjectExperiences(store, project.id)[0]
      assert.throws(() => deleteExperience(store, item.id, item.revision), /先停用/)
      const [applied] = matchingExperiences(store, run)
      run.attempts[0][0].projectExperiences = [applied]
      store.saveRun(run)
      saveExperienceFeedback(store, run, item.id, applied.revision, 'helpful')
    }
    if (status !== 'pending') updateExperience(store, project.id, item.id, { ...item, status })
    const [current] = listProjectExperiences(store, project.id)
    assert.throws(() => deleteExperience(store, current.id, current.revision + 1), /经验已变更/)
    assert.deepEqual(deleteExperience(store, current.id, current.revision), { ok: true })
    assert.deepEqual(listProjectExperiences(store, project.id), [])
  }
  assert.equal(store.getRun(run.id)?.attempts[0][0].projectExperiences?.[0].text, '验证 disabled 的历史记录')
})

test('经验进入本机默认执行提示词，停用通知续改会话，外发交接默认隐藏相关产出', async t => {
  const { store, origin, workflow, project, completed, correction } = fixture(t)
  const run = await completed('确认示例流程')
  const text = '记得同步项目验收说明'
  const { seq } = correction(run, text)
  await draftFromSource(store, { runId: run.id, seq }, text)
  const [draft] = listProjectExperiences(store, project.id)
  updateExperience(store, project.id, draft.id, { ...draft, status: 'active' })
  const stage = run.stages[0]
  const prepare = (entry: typeof stage, preview = false) => preparePrompts(store, origin, run, entry, AbortSignal.timeout(1000), undefined, preview)
  const local = await prepare(stage)
  assert.match(local.freshPrompt(), /已确认的项目经验[\s\S]*记得同步项目验收说明/)
  assert.equal(local.experiences.length, 1)
  assert.doesNotMatch((await prepare(stage, true)).freshPrompt(), /记得同步项目验收说明/)
  assert.equal((await prepare({ ...stage, promptOverride: '自定义正文' })).freshPrompt(), '自定义正文')

  run.attempts[0][0].projectExperiences = local.experiences
  run.attempts[0][0].localExperienceContext = true
  run.attempts[0][0].contextStamps = local.entries.map(stamp)
  run.attempts[0][0].output = `执行产出：${text}`
  store.saveRun(run)
  const api = { ...stage, engine: { kind: 'api', mode: 'ask' } as ApiExecutor }
  assert.doesNotMatch((await prepare(api)).freshPrompt(), /记得同步项目验收说明/)
  assert.deepEqual(continuationOutputs(store, run, api, run), [])
  assert.doesNotMatch((await workflow.handoffExport(run.id, false)).body, /执行产出：记得同步项目验收说明/)
  assert.match((await workflow.handoffExport(run.id, true)).body, /执行产出：记得同步项目验收说明/)

  updateExperience(store, project.id, draft.id, { ...draft, revision: local.experiences[0].revision, status: 'disabled' })
  const continuation = await completed('继续核对流程', { continuation: { parentId: run.id, mode: 'resume' } })
  const next = await preparePrompts(store, origin, continuation, continuation.stages[0], AbortSignal.timeout(1000))
  assert.equal(next.useResume, true)
  assert.match(next.resumePrompt!, /已移除或当前不可用的旧上下文\n项目经验/)
  assert.deepEqual(next.experiences, [])
})

test('后台增量扫描自动启用明确的本地规则，跨项目建议需确认', async t => {
  const { store, project, completed, correction } = fixture(t)
  const other = store.saveConfig('projects', { name: '另一个项目', directory: process.cwd(), description: '', testCommand: null })
  for (const projectId of [project.id, other.id]) {
    for (const goal of ['任务 A', '任务 B']) {
      const run = await completed(goal, { projectId })
      correction(run, '完成后核对操作入口')
      run.updatedAt = new Date(Date.now() - 1000).toISOString()
      store.saveSummary(run)
    }
  }
  const defaults = experienceSettings(store)
  assert.equal(defaults.enabled, false)
  await assert.rejects(saveExperienceSettings(store, { ...defaults, enabled: true, projects: [{ projectId: project.id, allowApi: false }] }, process.cwd()), /执行器不可用/)
  const settings = { ...defaults, enabled: true, executorId: 'fixture', projects: [project, other].map(item => ({ projectId: item.id, allowApi: false })) }
  store.db.prepare('INSERT INTO settings VALUES (?, ?)').run('experience-learning', JSON.stringify(settings))
  const rule = '完成后核对操作入口'
  let calls = 0
  let busy = true
  const learning = new ExperienceLearning(() => store, () => busy, () => ({ external: false, generate: async () => {
    ++calls
    return JSON.stringify([{ text: rule, evidence: [0, 1], assessment: 'reusable' },
      { text: '有冲突的规则', evidence: [0, 1], assessment: 'conflict' }])
  } }))
  await learning.tick()
  assert.equal(calls, 0)
  busy = false
  await learning.tick()
  assert.equal(calls, 2)
  const candidates = listProjectExperiences(store)
  assert.equal(candidates.filter(item => item.projectId && item.text === rule && item.status === 'active').length, 2)
  assert.equal(candidates.find(item => !item.projectId && item.text === rule)?.status, 'pending')
  assert.equal(candidates.filter(item => item.text === '有冲突的规则' && item.status === 'pending').length, 2)
  assert.ok(learning.status(store).lastScan)
  store.db.prepare('DELETE FROM settings WHERE key = ?').run('experience-learning-status')
  await learning.tick()
  assert.equal(calls, 2, '游标已持久化，下一次检查没有新任务时不调用执行器')
  await saveExperienceSettings(store, { ...settings, enabled: false }, process.cwd())
  const task = await completed('新任务')
  assert.ok(matchingExperiences(store, task).some(item => item.text === rule))
  await learning.close()
})

test('手动从指定轮次提炼跨项目经验，反馈仅抑制对应项目和任务类型，修改正文开始新版本', async t => {
  const { store, project, completed, correction } = fixture(t)
  const other = store.saveConfig('projects', { name: '另一个项目', directory: process.cwd(), description: '', testCommand: null })
  const source = await completed('第一项任务')
  correction(source, '第一轮要求')
  const { turn } = experienceSources(store, source.id).sources[0]
  const turnId = `${source.id}-${turn}`
  const text = '补上使用说明'
  assert.deepEqual(await suggestExperience(store, source.id, turnId, async (input, instructions) => {
    assert.match(instructions, /具体页面名.*留在来源记录里/)
    assert.match(instructions, /保留对复用有用的组件类型和验证方法/)
    const payload = JSON.parse(input)
    assert.equal(payload.turns.length, 1)
    assert.deepEqual(payload.turns[0].supplements, ['第一轮要求'])
    assert.equal(payload.goal, undefined)
    return JSON.stringify([text])
  }, false), [text])
  assert.equal(submitExperiences(store, source.id, { turn: turnId, scope: 'global', taskType: 'feature' }, [text]).created, 1)
  await assert.rejects(suggestExperience(store, source.id, 'unknown-turn', async () => '[]', false), /找不到当前会话的该轮次/)

  const a = await completed('项目甲使用')
  const b = await completed('项目乙第一次使用', { projectId: other.id })
  const c = await completed('项目乙第二次使用', { projectId: other.id })
  const [applied] = matchingExperiences(store, b)
  assert.equal(applied.text, text)
  for (const run of [b, c]) {
    run.attempts[0][0].projectExperiences = [applied]
    store.saveRun(run)
    saveExperienceFeedback(store, run, applied.id, applied.revision, 'inapplicable')
    if (run === b) assert.equal(matchingExperiences(store, c)[0].id, applied.id)
  }
  assert.equal(matchingExperiences(store, a)[0].id, applied.id)
  assert.deepEqual(matchingExperiences(store, c), [])
  const [shared] = listProjectExperiences(store)
  assert.equal(shared.projectId, '')
  assert.equal(shared.sources[0].turn, turn)
  updateExperience(store, undefined, shared.id, { ...shared, text: '补上当前功能的使用说明' })
  assert.notEqual(matchingExperiences(store, c)[0]?.revision, applied.revision)
  assert.deepEqual(listProjectExperiences(store, project.id), [])
})

test('提炼范围枚举同会话续改中的历史轮次，来源链接指向原任务', async t => {
  const { store, completed, correction, project } = fixture(t)
  const first = await completed('初次需求')
  correction(first, '第一轮纠正')
  const firstTurn = experienceTurns(store, first.id)[0].id
  const current = await completed('继续修改', { continuation: { parentId: first.id, mode: 'resume' } })
  Object.assign(current.attempts[0][0], { contextMode: 'resume', sessionId: first.attempts[0][0].sessionId })
  store.saveRun(current)
  correction(current, '续改的补充')
  const separate = await completed('独立会话', { continuation: { parentId: first.id, mode: 'handoff' } })
  correction(separate, '独立会话纠正')
  const separateTurn = experienceTurns(store, separate.id)[0].id

  const turns = experienceTurns(store, current.id)
  assert.deepEqual(turns.map(item => item.label), ['初次需求', '继续修改'])
  assert.deepEqual(experienceTurns(store, first.id), turns)
  assert.equal(turns[0].id, firstTurn)
  await assert.rejects(suggestExperience(store, current.id, separateTurn, async () => '[]', false), /找不到当前会话的该轮次/)
  await suggestExperience(store, current.id, firstTurn, async input => {
    const material = JSON.parse(input)
    assert.equal(material.turns[0].input, '初次需求')
    assert.deepEqual(material.turns[0].supplements, ['第一轮纠正'])
    return '[]'
  }, false)
  await suggestExperience(store, current.id, undefined, async input => {
    assert.deepEqual(JSON.parse(input).turns.map((turn: { input: string }) => turn.input), ['继续修改'])
    return '[]'
  }, false)
  submitExperiences(store, current.id, { turn: firstTurn, scope: 'project' }, ['优先核对用户纠正'])
  const [item] = listProjectExperiences(store, project.id)
  assert.equal(item.sources[0].runId, first.id)
  assert.equal(item.sources[0].turnId, firstTurn)
})

test('执行使用已保存的扫描配置，并与自动总结共享增量进度', async t => {
  const { store, project, iteration, completed, correction } = fixture(t)
  let finish!: (result: string) => void
  const generation = new Promise<string>(resolve => { finish = resolve })
  const calls: string[] = []
  let taskRunning = false
  const learning = new ExperienceLearning(() => store, () => taskRunning, (_store, executorId) => ({ external: false, generate: async input => {
    calls.push(executorId)
    assert.ok(JSON.parse(input).evidence.every((item: { iterationId?: string }) => item.iterationId === iteration.id))
    return generation
  } }))
  const defaults = experienceSettings(store)
  assert.throws(() => learning.runNow(store), /请先保存默认执行器和扫描范围/)
  const settings = { ...defaults, executorId: 'saved-fixture', lookbackDays: 7, projects: [{ projectId: project.id, iterationId: iteration.id, allowApi: false }] }
  await saveExperienceSettings(store, settings, process.cwd())
  for (const goal of ['任务 A', '任务 B']) {
    const run = await completed(goal, { iterationId: iteration.id })
    correction(run, '核对验收记录')
    run.updatedAt = new Date(Date.now() - 1000).toISOString()
    store.saveSummary(run)
  }
  const oldRun = await completed('超过回看范围', { iterationId: iteration.id })
  correction(oldRun, '旧记录')
  oldRun.updatedAt = new Date(Date.now() - 10 * 86_400_000).toISOString()
  store.saveSummary(oldRun)
  taskRunning = true
  assert.throws(() => learning.runNow(store), /请等当前任务/)
  taskRunning = false
  const pending = learning.runNow(store)
  assert.equal(learning.status(store).running, true)
  assert.throws(() => learning.runNow(store), /已有扫描正在进行/)
  assert.equal(learning.tick(), undefined)
  finish(JSON.stringify([{ text: '交付前核对验收记录', evidence: [0, 1], assessment: 'reusable' }]))
  assert.deepEqual(await pending, { runs: 2, created: 1, more: false })
  assert.deepEqual(experienceSettings(store), settings)
  assert.ok(learning.status(store).lastScan)
  assert.equal(learning.status(store).nextScan, undefined)
  assert.deepEqual(await learning.runNow(store), { runs: 0, created: 0, more: false })
  store.db.prepare('UPDATE settings SET value = ? WHERE key = ?').run(JSON.stringify({ ...settings, enabled: true }), 'experience-learning')
  await learning.tick()
  assert.deepEqual(calls, ['saved-fixture'])
  assert.ok(learning.status(store).nextScan)
  await learning.close()
})

test('弹窗与启用经验总结使用厂商 API 的标准健康检查', async t => {
  const { store, project } = fixture(t)
  const model = store.saveModelApi({ provider: 'openai', model: 'fixture-model' }, 'fixture-key')
  const inputs: unknown[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    inputs.push(body.input)
    return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }] })
  })
  const result = await checkExperienceExecutor(store, model.id, process.cwd())
  assert.equal(result.status, 'ready')
  const settings = { ...experienceSettings(store), enabled: true, executorId: model.id, projects: [{ projectId: project.id, allowApi: true }] }
  await saveExperienceSettings(store, settings, process.cwd())
  assert.deepEqual(inputs, ['Ping', 'Ping'])
})
