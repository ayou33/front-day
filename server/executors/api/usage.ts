import { object } from '../../rpc.ts'
import type { ModelUsage } from './types.ts'

const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined

export function usageFrom(usage: unknown, anthropic = false): ModelUsage {
  const data = object(usage)
  const input = count(data.input_tokens ?? data.prompt_tokens ?? data.promptTokenCount)
  const inputTokens = anthropic && input !== undefined
    ? input + (count(data.cache_creation_input_tokens) ?? 0) + (count(data.cache_read_input_tokens) ?? 0) : input
  const outputTokens = count(data.output_tokens ?? data.completion_tokens ?? data.candidatesTokenCount)
  const totalTokens = count(data.total_tokens ?? data.totalTokenCount)
  return { ...(inputTokens !== undefined && { inputTokens }), ...(outputTokens !== undefined && { outputTokens }),
    ...(totalTokens !== undefined && { totalTokens }) }
}
