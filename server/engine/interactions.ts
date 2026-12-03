import type { Interaction, Provider } from '../../shared/contracts.ts'
import { engineGuides } from '../../shared/engines.ts'
import { HttpError } from '../errors.ts'
import { array, object, string } from '../rpc.ts'
import type { JsonObject, RpcId } from '../rpc.ts'

const codexDecisions: Record<string, string> = { accept: '本次允许', acceptForSession: '本会话允许', decline: '拒绝', cancel: '取消' }
const acpDecisions: Record<string, string> = { allow_once: '本次允许', allow_always: '始终允许', reject_once: '本次拒绝', reject_always: '始终拒绝' }

export type InteractionRequest = {
  interaction: Interaction
  answer: (data: JsonObject) => JsonObject
  cancel: JsonObject
  auto?: { approve?: string; deny?: string }
}
export type Pending = InteractionRequest & { wireId: RpcId }

export function interactionId(id: RpcId) { return `${typeof id}:${id}` }

function selected(data: JsonObject, choices: { id: string }[]) {
  const option = string(data.choice)
  if (!choices.some(choice => choice.id === option)) throw new HttpError(400, '请选择有效选项')
  return option
}

function queryAnswers(interaction: Interaction, data: JsonObject) {
  const answers = object(data.answers)
  return (interaction.questions ?? []).map(question => {
    const values = array(answers[question.id]).map(string).filter(Boolean)
    if (!values.length || (!question.multiple && values.length > 1) || values.some(value =>
      !question.freeText && !question.choices.some(choice => choice.id === value))) throw new HttpError(400, '请完成所有问题')
    return [question.id, values] as const
  })
}

function approvalFields(...entries: [label: string, value: unknown, code?: boolean][]): NonNullable<Interaction['fields']> {
  return entries.flatMap(([label, value, code]) => typeof value === 'string' && value.trim() ? [{ label, value, code }] : [])
}

export function toInteraction(provider: Provider, method: string, p: JsonObject, id: string): InteractionRequest | null {
  const approval = (title: string, detail: string, choices: NonNullable<Interaction['choices']>,
    response: (choice: string) => JsonObject, cancel: JsonObject, presentation?: Pick<Interaction, 'fields' | 'raw'>, auto?: InteractionRequest['auto']) => ({
    interaction: { id, type: 'approval' as const, title, detail, choices, ...presentation },
    answer: (data: JsonObject) => response(selected(data, choices)), cancel, auto,
  })
  if (method === 'session/request_permission') {
    const options = array(p.options).map(object)
    const choices = options.map(option => ({
      id: string(option.optionId), label: acpDecisions[string(option.kind)] || string(option.name) || string(option.optionId),
    })).filter(option => option.id)
    const tool = object(p.toolCall)
    const input = object(tool.rawInput)
    const paths = array(tool.locations).map(location => string(object(location).path)).filter(Boolean).join('\n')
    return approval(`${engineGuides[provider].name} 权限请求`, string(tool.title) || 'Agent 请求执行工具操作', choices,
      optionId => ({ outcome: { outcome: 'selected', optionId } }), { outcome: { outcome: 'cancelled' } }, {
        fields: approvalFields(['命令', string(input.command ?? input.cmd), true], ['涉及路径', paths || string(input.path ?? input.filePath), true], ['访问地址', input.url, true]),
        raw: JSON.stringify(tool, null, 2),
      }, { approve: string(options.find(option => option.kind === 'allow_once')?.optionId), deny: string(options.find(option => option.kind === 'reject_once')?.optionId) })
  }
  if (method === 'cursor/create_plan') {
    return approval(string(p.name) || 'Cursor 计划审批', string(p.plan), [{ id: 'accepted', label: '批准' }, { id: 'rejected', label: '拒绝' }],
      outcome => ({ outcome: { outcome } }), { outcome: { outcome: 'cancelled' } })
  }
  if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
    const available = array(p.availableDecisions)
    const names = available.length ? available.map(string).filter(value => value in codexDecisions) : Object.keys(codexDecisions)
    if (!names.includes('cancel')) names.push('cancel')
    const choices = names.map(value => ({ id: value, label: codexDecisions[value] }))
    const network = object(p.networkApprovalContext)
    const title = network.host ? 'Codex 网络访问审批' : p.command ? 'Codex 命令审批' : method.includes('fileChange') ? 'Codex 文件变更审批' : 'Codex 执行审批'
    return approval(title, string(p.reason), choices, decision => ({ decision }), { decision: 'cancel' }, {
      fields: approvalFields(['命令', p.command, true], ['工作目录', p.cwd, true], ['文件范围', p.grantRoot, true], ['网络主机', network.host, true]),
      raw: JSON.stringify(p, null, 2),
    }, { approve: names.includes('accept') ? 'accept' : undefined, deny: names.includes('decline') ? 'decline' : 'cancel' })
  }
  if (method === 'item/permissions/requestApproval') {
    const permissions = object(p.permissions)
    return approval('Codex 权限请求', string(p.reason),
      [{ id: 'allow', label: '本轮允许' }, { id: 'decline', label: '拒绝' }], choice => ({ permissions: choice === 'allow' ? p.permissions : {}, scope: 'turn' }),
      { permissions: {}, scope: 'turn' }, { fields: approvalFields(['请求范围', Object.keys(permissions).join('、')]), raw: JSON.stringify(permissions, null, 2) },
      { deny: 'decline' })
  }
  if (method === 'cursor/ask_question' || method === 'item/tool/requestUserInput') {
    const cursor = method === 'cursor/ask_question'
    const interaction: Interaction = { id, type: 'question', title: string(p.title) || 'Agent 需要回复', detail: '',
      questions: array(p.questions).map(object).map(question => ({ id: string(question.id), label: string(question.prompt ?? question.question),
        multiple: question.allowMultiple === true, freeText: question.isOther === true || !array(question.options).length, secret: question.isSecret === true,
        choices: array(question.options).map(object).map(option => ({ id: string(option.id ?? option.label), label: string(option.label) })),
      })) }
    return { interaction, answer: data => {
      const answers = queryAnswers(interaction, data)
      return cursor ? { outcome: { outcome: 'answered', answers: answers.map(([questionId, selectedOptionIds]) => ({ questionId, selectedOptionIds })) } }
        : { answers: Object.fromEntries(answers.map(([key, values]) => [key, { answers: values }])) }
    }, cancel: cursor ? { outcome: { outcome: 'cancelled' } } : { answers: {} } }
  }
  if (method === 'mcpServer/elicitation/request') {
    const form = p.mode !== 'url'
    const interaction: Interaction = { id, type: form ? 'form' : 'approval', title: `MCP · ${string(p.serverName)}`,
      detail: [string(p.message), string(p.url), form ? JSON.stringify(p.requestedSchema, null, 2) : ''].filter(Boolean).join('\n'),
      choices: [{ id: 'accept', label: '提交' }, { id: 'decline', label: '拒绝' }], defaultValue: '{}' }
    return { interaction, answer: data => {
      const action = selected(data, interaction.choices!)
      let content = null
      if (form && action === 'accept') {
        try { content = JSON.parse(string(data.value)) } catch { throw new HttpError(400, '请输入有效的 JSON') }
      }
      return { action, content, _meta: null }
    }, cancel: { action: 'cancel', content: null, _meta: null } }
  }
  return null
}
