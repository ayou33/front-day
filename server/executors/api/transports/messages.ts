import { z } from 'zod'
import type { GoalImageContent } from '../../../../shared/goal-images.ts'
import { object, string } from '../../../rpc.ts'
import { usageFrom } from '../usage.ts'
import type { ApiTransport } from '../types.ts'

const textBlock = z.object({ type: z.string(), text: z.string().optional() })
const anthropicResponse = z.object({ stop_reason: z.literal('end_turn'), content: z.array(textBlock) })
export const anthropicHeaders = (apiKey: string) => ({ 'x-api-key': apiKey, 'anthropic-version': '2026-10-21' })

export const messagesTransport: ApiTransport = {
  request({ config, apiKey, input, instructions, maxOutputTokens, images, stream }) {
    const userMessage = { role: 'user', content: input }
    return { url: 'https://api.anthropic.com/v1/messages', headers: anthropicHeaders(apiKey),
      body: { model: config.model, system: instructions, messages: [images.length ? { role: 'user', content: [
        ...images.map(({ mimeType, data }: GoalImageContent) => ({ type: 'image', source: { type: 'base64', media_type: mimeType, data } })),
        { type: 'text', text: input }] } : userMessage], max_tokens: maxOutputTokens, ...(stream && { stream: true }) } }
  },
  text(payload) {
    return anthropicResponse.safeParse(payload).data?.content.filter(part => part.type === 'text').map(part => part.text).join('\n')
  },
  usage(payload) { return usageFrom(object(payload).usage, true) },
  consume(event, state) {
    state.usage = { ...state.usage, ...usageFrom(object(event.usage), true) }
    if (event.type === 'message_start') state.usage = usageFrom(object(event.message).usage, true)
    const delta = object(event.delta)
    const block = object(event.content_block)
    if (event.type === 'content_block_start' && block.type === 'text') state.append(string(block.text))
    if (event.type === 'content_block_delta' && delta.type === 'text_delta') state.append(string(delta.text))
    if (event.type === 'message_delta' && delta.stop_reason) state.normalEnd = delta.stop_reason === 'end_turn' || delta.stop_reason === 'stop_sequence'
    if (event.type === 'message_stop') state.completed = state.normalEnd === true
  },
  finish(state) {
    if (state.usage.totalTokens === undefined && state.usage.inputTokens !== undefined && state.usage.outputTokens !== undefined) {
      state.usage.totalTokens = state.usage.inputTokens + state.usage.outputTokens
    }
  },
}
