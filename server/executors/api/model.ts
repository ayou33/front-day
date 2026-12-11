import { promptInstructions } from '../../prompts/templates.ts'
import { z } from 'zod'
import type { GoalImageContent } from '../../../shared/goal-images.ts'
import { taskTypeLabel } from '../../../shared/context.ts'
import { maxOptimizationInput, modelApiPurposes, optimizerProviderOptions, promptOptimizerProviders } from '../../../shared/prompt-optimizer.ts'
import type { ModelApiConfig, ModelApiHealth } from '../../../shared/prompt-optimizer.ts'
import { HttpError } from '../../errors.ts'
import { readModelStream } from './stream.ts'
import { apiTransports } from './transports/index.ts'
import { anthropicHeaders } from './transports/messages.ts'
import type { ModelTelemetry } from './types.ts'

const optionalExecutionLimit = z.int().positive().optional()
export const modelApiSettingsSchema = z.object({
  name: z.string().trim().min(1).max(150).optional(),
  purpose: z.enum(modelApiPurposes).optional(),
  model: z.string().trim().min(1, '请输入模型').max(150),
  apiKey: z.string().trim().min(1).max(1024).regex(/^[\x21-\x7e]+$/, 'API Key 格式无效').nullable().optional(),
  executionLimits: z.strictObject({
    rounds: optionalExecutionLimit, totalTokens: optionalExecutionLimit,
    inputChars: optionalExecutionLimit, outputTokens: optionalExecutionLimit,
  }).optional(),
})
export const modelApiProviderSchema = z.enum(promptOptimizerProviders)
export const optimizerSettingsSchema = z.object({ enabled: z.boolean(), executorId: z.string().max(150) })

export const optimizerInputSchema = z.object({
  goal: z.string().trim().min(1, '请先填写任务目标').max(maxOptimizationInput, '优化支持最多 12000 字符'),
  taskType: z.string().trim().max(100).optional(),
  projectId: z.string().min(1).max(100).optional(),
  executorId: z.string().max(150).optional(),
})

export const agentPromptOptimizerSchema = optimizerInputSchema.pick({ executorId: true }).extend({
  text: z.string().trim().min(1, '请输入提示词').max(maxOptimizationInput, '优化支持最多 12000 字符'),
})

class ModelApiError extends HttpError {
  category: ModelApiHealth['status']
  constructor(category: ModelApiHealth['status'], message: string) {
    super(502, message)
    this.category = category
  }
}

async function apiFailure(response: Response, label: string) {
  const error = z.object({ error: z.object({ code: z.union([z.string(), z.number()]).optional(), type: z.string().optional(),
    status: z.string().optional() }).optional() }).safeParse(await response.json().catch(() => null)).data?.error
  const code = [error?.code, error?.status, error?.type].join(' ').toLowerCase()
  const status = response.status
  if (status === 402 || status === 429 || /quota|billing|rate_limit|balance|resource_exhausted/.test(code)) {
    return new ModelApiError('quota', status === 402 ? `${label} 账户余额不足` : `${label} 配额、余额或调用频率受限`)
  }
  if (status === 401 || /authentication|api_key_invalid|invalid_api_key|unauthenticated/.test(code)) return new ModelApiError('key', `${label} 认证失败，请检查 API Key`)
  if (status === 403 || status === 404 || /model_not_found|invalid_model|permission_denied|access_denied/.test(code)) {
    return new ModelApiError('model', `${label} 模型或访问权限检查失败（HTTP ${status}）`)
  }
  return new ModelApiError('service', `${label} 请求失败（HTTP ${status}），请检查模型配置或稍后重试`)
}

export async function anthropicModelOutputLimit(config: ModelApiConfig, apiKey: string, signal: AbortSignal) {
  const timeout = AbortSignal.timeout(15_000)
  let response: Response
  try {
    response = await fetch(`https://api.anthropic.com/v1/models/${encodeURIComponent(config.model)}`, {
      headers: anthropicHeaders(apiKey), redirect: 'error', signal: AbortSignal.any([signal, timeout]),
    })
  } catch {
    signal.throwIfAborted()
    throw new ModelApiError('network', timeout.aborted ? '查询 Anthropic 模型输出上限超时' : '无法查询 Anthropic 模型输出上限，请检查网络')
  }
  if (!response.ok) throw await apiFailure(response, 'Anthropic Claude')
  const model = z.object({ max_tokens: z.int().positive() }).safeParse(await response.json().catch(() => null))
  signal.throwIfAborted()
  if (!model.success) throw new ModelApiError('model', 'Anthropic 未返回模型输出上限，请在「引擎与 API」中设置单轮输出上限')
  return model.data.max_tokens
}

type ModelTextOptions = { signal?: AbortSignal; tokens?: number | null; send?: typeof fetch; probe?: boolean;
  images?: GoalImageContent[]
  onText?: (delta: string) => void; onUsage?: (usage: ModelTelemetry) => void }
export type TextGenerator = (input: string, instructions: string) => Promise<string>

export async function generateModelText(config: ModelApiConfig, apiKey: string, input: string, instructions: string, options: ModelTextOptions = {}) {
  const transport = apiTransports[config.provider]
  const label = optimizerProviderOptions[config.provider].label
  const { signal, tokens = 6000, send = fetch } = options
  const started = performance.now()
  const { onText, onUsage } = options
  const request = transport.request({ config, apiKey, input, instructions, maxOutputTokens: tokens ?? undefined, images: options.images ?? [], stream: !!onText })
  const timeout = AbortSignal.timeout(options.probe ? 15_000 : signal ? 90_000 : 45_000)
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
  let response: Response
  try {
    response = await send(request.url, {
      method: 'POST', redirect: 'error', signal: requestSignal,
      headers: { 'Content-Type': 'application/json', ...request.headers }, body: JSON.stringify(request.body),
    })
  } catch {
    signal?.throwIfAborted()
    throw new ModelApiError('network', timeout.aborted ? `${label} 请求超时，请稍后重试` : `无法连接 ${label}，请检查网络`)
  }
  if (!response.ok) {
    throw await apiFailure(response, label)
  }
  if (onText && response.body && response.headers.get('Content-Type')?.includes('text/event-stream')) {
    try {
      const result = await readModelStream(transport, response.body, onText)
      onUsage?.({ ...result.usage, elapsedMs: Math.round(performance.now() - started) })
      return result.text.trim()
    } catch {
      signal?.throwIfAborted()
      throw new ModelApiError(timeout.aborted ? 'network' : 'service', `${label} 流式响应中断或未返回完整正文`)
    }
  }
  const payload = await response.json().catch(() => null)
  signal?.throwIfAborted()
  if (timeout.aborted) throw new ModelApiError('network', `${label} 请求超时，请稍后重试`)
  if (options.probe) {
    const result = z.object({ choices: z.array(z.unknown()).optional(), candidates: z.array(z.unknown()).optional(),
      output: z.array(z.unknown()).optional(), content: z.array(z.unknown()).optional(), error: z.unknown().optional() }).safeParse(payload).data
    if (result && !result.error && (result.choices || result.candidates || result.output || result.content)) return ''
  }
  const result = transport.text(payload)?.trim()
  if (!result) throw new HttpError(502, `${label} 未返回完整文本，请检查模型配置或稍后重试`)
  onUsage?.({ ...transport.usage(payload), elapsedMs: Math.round(performance.now() - started) })
  return result
}

export async function inspectModelApi(config: ModelApiConfig, key: string): Promise<ModelApiHealth> {
  const start = performance.now()
  try {
    await generateModelText(config, key, 'Ping', 'Reply with OK.', { tokens: 64, probe: true })
    return { status: 'ready', message: '所配置的模型已响应', elapsedMs: Math.round(performance.now() - start) }
  } catch (error) {
    return { status: error instanceof ModelApiError ? error.category : 'service',
      message: error instanceof HttpError ? error.message : '厂商检查失败', elapsedMs: Math.round(performance.now() - start) }
  }
}

export async function generateOptimization(generate: TextGenerator, input: object, instructions: string) {
  const result = (await generate(JSON.stringify(input), instructions)).trim()
  if (!result || result.length > maxOptimizationInput) throw new HttpError(502, '执行器未返回可用的优化结果，请稍后重试')
  return result
}

export async function optimizePrompt(generate: TextGenerator, input: z.infer<typeof optimizerInputSchema>, instructions = promptInstructions('optimize-goal')) {
  const goal = await generateOptimization(generate, {
    goal: input.goal, ...(input.taskType && { taskType: taskTypeLabel(input.taskType) }),
  }, instructions)
  return { goal }
}

export async function optimizeAgentPrompt(generate: TextGenerator, input: string, instructions = promptInstructions('optimize-agent')) {
  return { text: await generateOptimization(generate, { text: input }, instructions) }
}
