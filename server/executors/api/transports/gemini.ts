import { z } from 'zod'
import type { GoalImageContent } from '../../../../shared/goal-images.ts'
import { array, object, string } from '../../../rpc.ts'
import { usageFrom } from '../usage.ts'
import type { ApiTransport } from '../types.ts'

const geminiResponse = z.object({ candidates: z.array(z.object({
  finishReason: z.literal('STOP'), content: z.object({ parts: z.array(z.object({ text: z.string().optional(), thought: z.boolean().optional() })) }),
})).min(1) })

export const geminiTransport: ApiTransport = {
  request({ config, apiKey, input, instructions, maxOutputTokens, images, stream }) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.model.replace(/^models\//, ''))}:${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`
    return { url, headers: { 'x-goog-api-key': apiKey }, body: {
      systemInstruction: { parts: [{ text: instructions }] }, contents: [{ role: 'user', parts: [{ text: input },
        ...images.map(({ mimeType, data }: GoalImageContent) => ({ inlineData: { mimeType, data } }))] }],
      ...(maxOutputTokens !== undefined && { generationConfig: { maxOutputTokens } }),
    } }
  },
  text(payload) {
    return geminiResponse.safeParse(payload).data?.candidates[0].content.parts.filter(part => !part.thought).map(part => part.text).join('\n')
  },
  usage(payload) { return usageFrom(object(payload).usageMetadata) },
  consume(event, state) {
    const candidate = object(array(event.candidates)[0])
    for (const part of array(object(candidate.content).parts).map(object)) if (part.thought !== true) state.append(string(part.text))
    if (candidate.finishReason) state.completed = candidate.finishReason === 'STOP'
    state.usage = { ...state.usage, ...usageFrom(object(event.usageMetadata)) }
  },
}
