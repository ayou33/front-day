import type { GoalImageContent } from '../../../shared/goal-images.ts'
import type { ModelApiConfig } from '../../../shared/prompt-optimizer.ts'
import type { JsonObject } from '../../rpc.ts'

export type ModelUsage = { inputTokens?: number; outputTokens?: number; totalTokens?: number }
export type ModelTelemetry = ModelUsage & { elapsedMs: number }
export type ApiRequest = { url: string; headers: Record<string, string>; body: object }
export type StreamState = {
  text: string; completed: boolean; normalEnd?: boolean; usage: ModelUsage; append: (delta: string) => void
}
export type TransportInput = {
  config: ModelApiConfig; apiKey: string; input: string; instructions: string; maxOutputTokens?: number
  images: GoalImageContent[]; stream: boolean
}
export type ApiTransport = {
  request(input: TransportInput): ApiRequest
  text(payload: unknown): string | undefined
  usage(payload: unknown): ModelUsage
  consume(event: JsonObject, state: StreamState): void
  finish?(state: StreamState): void
}
