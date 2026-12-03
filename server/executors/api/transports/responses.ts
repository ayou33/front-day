import { z } from 'zod'
import type { GoalImageContent } from '../../../../shared/goal-images.ts'
import { object, string } from '../../../rpc.ts'
import { usageFrom } from '../usage.ts'
import type { ApiTransport } from '../types.ts'

const textBlock = z.object({ type: z.string(), text: z.string().optional() })
const responsesResult = z.object({ status: z.literal('completed'), output: z.array(z.object({
  type: z.string(), content: z.array(textBlock).optional(),
})) })
const imageUrl = ({ mimeType, data }: GoalImageContent) => `data:${mimeType};base64,${data}`

export const responsesTransport: ApiTransport = {
  request({ config, apiKey, input, instructions, maxOutputTokens, images, stream }) {
    const userMessage = { role: 'user', content: input }
    const responsesUser = images.length ? { role: 'user', content: [{ type: 'input_text', text: input },
      ...images.map(image => ({ type: 'input_image', image_url: imageUrl(image) }))] } : userMessage
    const body = config.provider === 'openai'
      ? { model: config.model, instructions, input: images.length ? [responsesUser] : input, store: false,
        max_output_tokens: maxOutputTokens, ...(stream && { stream: true }) }
      : { model: config.model, input: [{ role: 'system', content: instructions }, responsesUser], store: false,
        max_output_tokens: maxOutputTokens, ...(stream && { stream: true }) }
    return { url: config.provider === 'openai' ? 'https://api.openai.com/v1/responses' : 'https://api.x.ai/v1/responses',
      headers: { Authorization: `Bearer ${apiKey}` }, body }
  },
  text(payload) {
    return responsesResult.safeParse(payload).data?.output.filter(item => item.type === 'message').flatMap(item =>
      item.content?.filter(part => part.type === 'output_text').map(part => part.text) ?? []).join('\n')
  },
  usage(payload) { return usageFrom(object(payload).usage) },
  consume(event, state) {
    state.usage = { ...state.usage, ...usageFrom(object(event.usage)) }
    if (event.type === 'response.output_text.delta') state.append(string(event.delta))
    if (event.type === 'response.completed') {
      state.completed = true
      state.usage = usageFrom(object(event.response).usage)
    }
  },
}
