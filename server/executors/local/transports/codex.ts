import type { Engine, EngineHealth } from '../../../../shared/contracts.ts'
import { object, StdioRpc, string } from '../../../rpc.ts'
import type { EngineRpc, JsonObject } from '../../../rpc.ts'
import type { LocalTransport, OpenOptions } from '../types.ts'

const probeTimeout = 8_000
const sessionSetupTimeout = 20_000
const clientInfo = { name: 'front-day', title: 'Front Day', version: '0.1.0' }

export function codexAuth(account: JsonObject): EngineHealth['auth'] {
  if (string(object(account.account).type) || account.requiresOpenaiAuth === false) return 'ready'
  return account.account === null && account.requiresOpenaiAuth === true ? 'required' : 'unknown'
}

async function openCodexThread(rpc: EngineRpc, engine: Engine, cwd: string, options: OpenOptions) {
  const request = options.request ?? ((method, params) => rpc.call(method, params, sessionSetupTimeout))
  const session = await request(options.forkTurnId ? 'thread/fork' : options.resumeId ? 'thread/resume' : 'thread/start', {
    cwd, ...(engine.model && { model: engine.model }),
    sandbox: engine.mode === 'agent' ? 'workspace-write' : 'read-only',
    approvalPolicy: engine.mode !== 'agent' && engine.approvalMode === 'auto-deny' ? 'never' : 'on-request',
    ...(options.resumeId && { threadId: options.resumeId, excludeTurns: true }),
    ...(options.forkTurnId && { lastTurnId: options.forkTurnId }),
    ...(options.probe && { ephemeral: true }),
  })
  const id = string(object(session.thread).id)
  if (!id) throw new Error('Codex 未返回会话 ID')
  if (options.forkTurnId && id === options.resumeId) throw new Error('Codex 未返回新的分支 ID')
  if (options.resumeId && !options.forkTurnId && id !== options.resumeId) throw new Error('Codex 返回的会话 ID 与要续接的原会话不一致')
  return { id, model: string(session.model) || engine.model }
}

export const codexTransport: LocalTransport = {
  id: 'codex-app-server',
  capabilities: { steer: true },
  connect(launch, args, receive, log) {
    return new StdioRpc({ ...launch, args }, receive, log)
  },
  async initialize(rpc) {
    const result = await rpc.call('initialize', { clientInfo, capabilities: { experimentalApi: true } }, probeTimeout)
    await rpc.notify('initialized')
    return result
  },
  open(rpc, engine, cwd, _init, options) {
    return openCodexThread(rpc, engine, cwd, options)
  },
  acceptsImages() { return true },
  async submit(rpc, context, input) {
    context.turn.started = rpc.call('turn/start', {
      threadId: context.sessionId, input,
      ...(context.mode === 'plan' && context.model ? { collaborationMode: { mode: 'plan', settings: {
        model: context.model, reasoning_effort: null, developer_instructions: null,
      } } } : {}),
    })
    const result = await context.turn.started
    context.turn.id ||= string(object(result.turn).id)
    return await context.turn.done.promise
  },
  receive(turn, sessionId, method, params, emit) {
    if (params.threadId && params.threadId !== sessionId) return
    if (turn && (method === 'turn/started' || method === 'turn/completed')) {
      const data = object(params.turn)
      const id = string(data.id)
      if (turn.id && id !== turn.id) return
      turn.id ||= id
      if (method === 'turn/completed') {
        if (data.status === 'completed') turn.done.resolve((turn.output || turn.partial).trim())
        else turn.done.reject(new Error(string(object(data.error).message) || `Codex 停止 · ${string(data.status)}`))
      }
    }
    if (method === 'item/agentMessage/delta' && turn) {
      const text = string(params.delta)
      turn.partial += text
      emit('agent_text', method, { id: params.itemId ?? turn.key, text })
    }
    if (method === 'item/completed' || method === 'item/started') {
      const item = object(params.item)
      if (item.type === 'agentMessage' && method === 'item/completed') {
        if (turn && (!turn.final || item.phase === 'final_answer')) {
          turn.output = string(item.text)
          turn.final = item.phase === 'final_answer'
        }
        emit('agent_text', method, { id: item.id, text: item.text, replace: true })
      } else if (item.type !== 'agentMessage' && item.type !== 'userMessage') {
        emit('agent_item', method, item)
      }
    }
    if (['item/commandExecution/outputDelta', 'item/fileChange/outputDelta', 'turn/diff/updated', 'turn/plan/updated', 'error'].includes(method)) {
      emit('agent_item', method, params)
    }
  },
  async interrupt(rpc, sessionId, turn, active = () => true) {
    if (!turn) return
    const turnId = turn.id || string(object((await turn.started)?.turn).id)
    if (active() && turnId) await rpc.call('turn/interrupt', { threadId: sessionId, turnId }, 2000)
  },
  async steer(rpc, sessionId, turn, text) {
    const result = await rpc.call('turn/steer', { threadId: sessionId, expectedTurnId: turn.id, input: [{ type: 'text', text }] })
    return result.turnId === turn.id
  },
}
