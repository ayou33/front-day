import type { PromptOptimizerProvider } from '../../../../shared/prompt-optimizer.ts'
import type { ApiTransport } from '../types.ts'
import { chatTransport } from './chat.ts'
import { geminiTransport } from './gemini.ts'
import { messagesTransport } from './messages.ts'
import { responsesTransport } from './responses.ts'

export const apiTransports: Record<PromptOptimizerProvider, ApiTransport> = {
  deepseek: chatTransport, openai: responsesTransport, anthropic: messagesTransport, gemini: geminiTransport,
  xai: responsesTransport, mistral: chatTransport, qwen: chatTransport, doubao: chatTransport,
  kimi: chatTransport, glm: chatTransport, minimax: chatTransport,
}
