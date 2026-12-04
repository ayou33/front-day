import { execFile } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import { statusLabels } from '../../shared/contracts.ts'
import type { ContextSnapshot, HandoffExport, Resource, Run } from '../../shared/contracts.ts'
import { taskFields, taskTypeLabel } from '../../shared/context.ts'
import { splitHandoff } from '../../shared/continuations.ts'
import { applyApiRestrictions, sharing } from '../../shared/task-context.ts'
import { projectEntries } from './continuation-context.ts'
import { hasLocalExperienceContext } from '../project-experiences.ts'
import { webUrl } from '../resources/index.ts'

const git = promisify(execFile)
const attemptLabels = { running: '运行中', succeeded: '已完成', failed: '失败', stopped: '已停止', interrupted: '已中断' }
const acceptanceLabels = { passed: '通过', failed: '未通过', blocked: '受阻', unchecked: '未自动验收' }
const changeLabels = { added: '新增', modified: '修改', deleted: '删除' }
const kindLabels = { text: '文本', url: '在线资料', file: '本地文件或文件夹' }

function label(value: string) {
  return value.replace(/\s+/g, ' ').trim().replace(/[\\`*_\[\]<>]/g, '\\$&')
}

function section(heading: string, text: string | undefined) {
  return text?.trim() ? `${heading}\n\n${text}` : ''
}

function literal(value: string) {
  const longest = (value.match(/~+/g) ?? []).reduce((length, run) => Math.max(length, run.length), 2)
  const fence = '~'.repeat(longest + 1)
  return `${fence}\n${value}\n${fence}`
}

function quote(value: string) {
  return value.trim() ? value.replace(/^/gm, '> ') : ''
}

function reference(resource: Resource) {
  if (resource.kind === 'text') return '见文末「文本要素全文」。'
  if (resource.kind === 'file') {
    // Legacy snapshots can contain paths from another platform.
    const external = isAbsolute(resource.value) || /^[a-z]:[\\/]|^\\\\/i.test(resource.value)
    const path = external ? resource.value : resource.value.replaceAll('\\', '/')
    return [external ? '本机绝对路径。请在接手的工作环境同步对应资料。' : '相对于项目工作目录。',
      literal(path)].join('\n\n')
  }
  try {
    const url = webUrl(resource.value)
    const href = url.href.replaceAll('<', '%3C').replaceAll('>', '%3E')
    return `[打开原始资料](<${href}>)${resource.accountId ? '。请使用目标环境中有权访问该资料的账户。' : ''}`
  } catch {
    return '请在 Front Day 中核对原地址。'
  }
}

async function gitInfo(directory: string) {
  const inspect = (args: string[]) => git('git', args, { cwd: directory, windowsHide: true, timeout: 2000, maxBuffer: 8192 })
    .then(result => result.stdout.trim()).catch(() => '')
  const [branch, commit] = await Promise.all([inspect(['symbolic-ref', '--quiet', '--short', 'HEAD']), inspect(['rev-parse', '--verify', 'HEAD'])])
  return [branch && `- **导出时的工作区分支** ${label(branch)}`, commit && `- **导出时的工作区提交** ${label(commit)}`]
}

function execution(run: Run, privateOutput: boolean) {
  const stages = run.stages.flatMap((stage, index) => {
    const attempt = run.attempts[index]?.at(-1)
    if (!attempt) return []
    if (privateOutput) return [`### ${label(stage.name)} · 第 ${attempt.number} 次尝试\n\n- **状态** ${attemptLabels[attempt.status]}\n- 阶段产出可能包含本机项目经验。`]
    const { text, handoff } = splitHandoff(attempt.output ?? '')
    const summary = attempt.handoff ?? handoff
    const workspace = attempt.fileChanges
    return [[
      `### ${label(stage.name)} · 第 ${attempt.number} 次尝试`,
      [
        `- **状态** ${attemptLabels[attempt.status]}`,
        attempt.acceptance && `- **验收** ${acceptanceLabels[attempt.acceptance.status]} · ${label(attempt.acceptance.message)}`,
        stage.testCommand && `- **测试命令** ${label([stage.testCommand.program, ...stage.testCommand.args.map(arg => JSON.stringify(arg))].join(' '))}`,
        attempt.test && `- **测试退出码** ${attempt.test.code ?? '未知'}${attempt.test.signal ? `（${label(attempt.test.signal)}）` : ''}`,
        attempt.error && `- **执行异常** ${label(attempt.error)}`,
        workspace?.coverage === 'unavailable' ? '- **文件变更** 无法核对'
          : workspace && `- **文件变更** 共记录 ${workspace.total} 项${workspace.coverage === 'api' ? '（API 操作）' : ''}`,
        ...(workspace?.files ?? []).map(file => `  - ${changeLabels[file.kind]} · ${label(file.path)}`),
        ...(!workspace ? attempt.acceptance?.files ?? [] : []).map(path => `- **相关文件** ${label(path)}`),
      ].filter(Boolean).join('\n'),
      summary && [
        section('#### 已完成', summary.changes),
        section('#### 关键约束', summary.constraints),
        section('#### 相关文件', summary.files),
        section('#### 验证结果', summary.verification),
      ].filter(Boolean).join('\n\n'),
      section('#### Agent 输出', quote(text)),
    ].filter(Boolean).join('\n\n')]
  })
  return stages.join('\n\n') || '尚无阶段执行记录。'
}

export async function buildHandoffExport(run: Run, context: ContextSnapshot, source: string, includeSensitive: boolean): Promise<HandoffExport> {
  const snapshot = { ...run, ...context }
  const restricted = applyApiRestrictions(run, context.project, context.resources)
  const excluded = new Set(restricted.resources.filter(resource => sharing(resource, run) === 'excluded').map(resource => resource.id))
  const related = new Set(run.stages.flatMap(stage => stage.resourceIds))
  const entries = context.resources.map((resource, index) => ({
    resource, number: index + 1,
    sensitive: excluded.has(resource.id) || sharing(resource, run) === 'excluded',
  }))
  const gitDetails = await gitInfo(run.project.directory)
  const intro = [
    `- **项目** ${label(context.project.name)}`,
    context.iteration && `- **迭代** ${label(context.iteration.name)}`,
    `- **任务状态** ${statusLabels[run.status]}`,
    run.taskType && `- **任务类型** ${taskTypeLabel(run.taskType)}`,
    `- **来源任务** ${run.id}`,
    `- **要素来源** ${source}`,
    ...gitDetails,
    run.project.directory !== context.project.directory && '- 项目工作目录已变更。要素相对路径以当前项目目录为准，Git 信息取自任务执行目录。',
  ].filter(Boolean).join('\n')
  const goal = [
    run.goal || run.title,
    ...taskFields.map(({ key, label }) => section(`### ${label}`, run.details?.[key])),
    section('### 其他补充', run.brief),
    run.goalImages?.length && `目标含 ${run.goalImages.length} 张图片，请从原任务获取附件。`,
  ].filter(Boolean).join('\n\n')
  const contextText = projectEntries(snapshot).filter(entry => entry.id !== 'project:name' && entry.id !== 'iteration:name')
    .map(entry => section(`### ${entry.label}`, entry.value)).join('\n\n')
  const index = entries.map(({ resource, number, sensitive }) => {
    const hidden = sensitive && !includeSensitive
    return [
      `### ${number}. ${label(resource.name)}`,
      `${resource.iterationId ? '迭代要素' : '项目要素'} · ${label(resource.category)} · ${kindLabels[resource.kind]}${related.has(resource.id) ? ' · 阶段已关联' : ''}${sensitive ? ' · 敏感' : ''}`,
      hidden ? '请从原资料所在环境访问。' : reference(resource),
      !hidden && resource.prompt?.trim() && `解析说明\n\n${literal(resource.prompt)}`,
    ].filter(Boolean).join('\n\n')
  }).join('\n\n')
  const texts = entries.flatMap(({ resource, number, sensitive }) => (includeSensitive || !sensitive) && resource.kind === 'text'
    ? [`### ${number}. ${label(resource.name)}\n\n${literal(resource.value)}`] : []).join('\n\n')
  const filename = run.title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').slice(0, 60).replace(/[. ]+$/, '') || '任务'
  const privateExecution = hasLocalExperienceContext(run)
  return {
    heading: `# ${label(run.title)}`,
    filename: `${filename}-交接.md`,
    elementCount: entries.length,
    sensitiveCount: entries.filter(entry => entry.sensitive).length,
    ...(privateExecution && { privateExecution }),
    body: [
      intro,
      section('## 任务目标', goal),
      section('## 执行进度', execution(run, !includeSensitive && privateExecution)),
      section('## 项目与迭代背景', contextText),
      section(`## 要素索引（${entries.length} 项）`, index || '当前范围内暂无要素。'),
      section('## 文本要素全文', texts),
    ].filter(Boolean).join('\n\n'),
  }
}
