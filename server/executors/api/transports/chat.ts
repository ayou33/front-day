import { z } from 'zod'
import type { GoalImageContent } from '../../../../shared/goal-images.ts'
import type { PromptOptimizerProvider } from '../../../../shared/prompt-optimizer.ts'
import { array, object, string } from '../../../rpc.ts'
import { usageFrom } from '../usage.ts'
import type { ApiTransport } from '../types.ts'

const noThinking = { type: 'disabled' }
type ChatProvider = Exclude<PromptOptimizerProvider, 'openai' | 'anthropic' | 'gemini' | 'xai'>

const chatProviders: Record<ChatProvider, { url: string; options: object }> = {
  deepseek: { url: 'https://api.deepseek.com/chat/completions', options: { thinking: noThinking } },
  mistral: { url: 'https://api.mistral.ai/v1/chat/completions', options: { reasoning_effort: 'none' } },
  qwen: { url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', options: { enable_thinking: false } },
  doubao: { url: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions', options: { thinking: noThinking } },
  kimi: { url: 'https://api.moonshot.cn/v1/chat/completions', options: {} },
  glm: { url: 'https://api.z.ai/api/paas/v4/chat/completions', options: {} },
  minimax: { url: 'https://api.minimax.cn/v1/chat/completions', options: { reasoning_split: true } },
}

const chatModelOptions: Partial<Record<ChatProvider, Record<string, object>>> = {
  kimi: { 'kimi-k2.6': { thinking: noThinking } },
  glm: { 'glm-5.2': { thinking: noThinking }, 'glm-5.1': { thinking: noThinking }, 'glm-5.3': { reasoning_effort: 'low' } },
  minimax: { 'MiniMax-M3.1-Flash': { reasoning_effort: 'low' } },
}

const textBlock = z.object({ type: z.string(), text: z.string().optional() })
const chatResponse = z.object({ choices: z.array(z.object({
  message: z.object({ content: z.union([z.string(), z.array(textBlock)]) }), finish_reason: z.literal('stop'),
})).min(1) })

export const chatTransport: ApiTransport = {
  request({ config, apiKey, input, instructions, maxOutputTokens, images, stream }) {
    const provider = config.provider as ChatProvider
    const { url, options } = chatProviders[provider]
    const limit = provider === 'kimi' || provider === 'minimax' ? { max_completion_tokens: maxOutputTokens } : { max_tokens: maxOutputTokens }
    const imageUrl = ({ mimeType, data }: GoalImageContent) => `data:${mimeType};base64,${data}`
    const userMessage = { role: 'user', content: input }
    return { url, headers: { Authorization: `Bearer ${apiKey}` }, body: {
      model: config.model, stream, ...limit, ...options, ...chatModelOptions[provider]?.[config.model],
      messages: [{ role: 'system', content: instructions }, images.length ? { role: 'user', content: [{ type: 'text', text: input },
        ...images.map(image => ({ type: 'image_url', image_url: { url: imageUrl(image) } }))] } : userMessage],
      ...(stream && ['qwen', 'deepseek'].includes(provider) && { stream_options: { include_usage: true } }),
    } }
  },
  text(payload) {
    const text = chatResponse.safeParse(payload).data?.choices[0].message.content
    return typeof text === 'string' ? text : text?.filter(part => part.type === 'text').map(part => part.text).join('\n')
  },
  usage(payload) { return usageFrom(object(payload).usage) },
  consume(event, state) {
    const choice = object(array(event.choices)[0])
    state.append(string(object(choice.delta).content))
    if (choice.finish_reason) state.completed = choice.finish_reason === 'stop'
    state.usage = { ...state.usage, ...usageFrom(object(event.usage)) }
  },
}
