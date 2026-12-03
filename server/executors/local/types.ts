import type { Engine, EventKind, Interaction, SessionWait } from '../../../shared/contracts.ts'
import type { Launch } from '../../processes.ts'
import type { EngineRpc, JsonObject, Receiver, RpcId } from '../../rpc.ts'

export type EngineHooks = {
  emit: (kind: EventKind, name: string, data: unknown) => void
  request: (interaction: Interaction) => void
  resolved: (id: string) => void
  sessionWait?: (wait: SessionWait | null) => void
}
export type Turn = {
  key: string; id: string; output: string; partial: string; final: boolean
  started?: Promise<JsonObject>
  done: ReturnType<typeof Promise.withResolvers<string>>
}
export type SessionRequest = (method: string, params: JsonObject) => Promise<JsonObject>
export type OpenOptions = { resumeId?: string; forkTurnId?: string; probe?: boolean; request?: SessionRequest }
export type PromptContext = {
  provider: Engine['provider']; name: string; sessionId: string; model: string; mode: Engine['mode']
  turn: Turn; emit: EngineHooks['emit']
}
export type LocalTransport = {
  id: 'acp' | 'codex-app-server'
  capabilities: { steer: boolean }
  connect(launch: Omit<Launch, 'args'>, args: string[], receive: Receiver, log: (text: string) => void, cancelled?: (id: RpcId) => void): EngineRpc
  initialize(rpc: EngineRpc, name: string): Promise<JsonObject>
  open(rpc: EngineRpc, engine: Engine, cwd: string, init: JsonObject, options: OpenOptions): Promise<{ id: string; model?: string }>
  acceptsImages(init: JsonObject): boolean
  submit(rpc: EngineRpc, context: PromptContext, input: JsonObject[]): Promise<string>
  receive(turn: Turn | undefined, sessionId: string, method: string, params: JsonObject, emit: EngineHooks['emit']): void
  interrupt(rpc: EngineRpc, sessionId: string, turn?: Turn, active?: () => boolean): Promise<void>
  steer(rpc: EngineRpc, sessionId: string, turn: Turn, text: string): Promise<boolean>
}
