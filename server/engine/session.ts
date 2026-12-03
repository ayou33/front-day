import type { Engine, EventKind, Interaction } from '../../shared/contracts.ts'
import type { GoalImageContent } from '../../shared/goal-images.ts'
import type { ApprovalMode } from '../../shared/engines.ts'
import { acpAuthRequired, codexAuth, connectEngine, initializeEngine } from './connections.ts'
import { engineLaunch } from './launch.ts'
import { interactionId, toInteraction } from './interactions.ts'
import type { Pending } from './interactions.ts'
import { isCursorExecutionError } from './output.ts'
import { openAcpSession, openCodexThread } from './session-setup.ts'
import { HttpError } from '../errors.ts'
import { array, object, RpcTimeoutError, string } from '../rpc.ts'
import type { EngineRpc, JsonObject, RpcId } from '../rpc.ts'

export type EngineHooks = {
  emit: (kind: EventKind, name: string, data: unknown) => void
  request: (interaction: Interaction) => void
  resolved: (id: string) => void
}
type ActiveTurn = {
  key: string; id: string; output: string; partial: string; final: boolean
  started?: Promise<JsonObject>
  done: ReturnType<typeof Promise.withResolvers<string>>
}

export class EngineSession {
  private rpc: EngineRpc
  private acp: boolean
  private acceptsImages = false
  private sentImages = false
  private waiting = new Map<string, Pending>()
  private active?: ActiveTurn
  private model = ''
  private turnNumber = 0
  private loadingHistory = false
  private replay?: { startedAt: number; updates: number; lastUpdateMs?: number }
  private closed = false
  private config: Engine
  private cwd: string
  private hooks: EngineHooks
  private approvalMode: ApprovalMode
  private sessionWaitSeconds?: number
  sessionId = ''
  lastNativeTurnId?: string

  constructor(config: Engine, executable: string, cwd: string, excludeEnv: string[], hooks: EngineHooks, sessionWaitSeconds?: number) {
    this.config = config
    this.cwd = cwd
    this.hooks = hooks
    this.sessionWaitSeconds = sessionWaitSeconds
    this.approvalMode = config.approvalMode ?? 'manual'
    this.acp = config.provider !== 'codex'
    this.rpc = connectEngine(config.provider, engineLaunch(config.provider, executable, cwd, excludeEnv),
      (method, params, id) => this.receive(method, params, id), text => hooks.emit('native', 'stderr', { text }),
      id => this.resolveRequest(interactionId(id)))
    void this.rpc.done.then(result => {
      this.closed = true
      this.clearRequests()
      this.active?.done.reject(new Error(result.error ?? `Agent 连接已结束（${result.code ?? result.signal ?? '未知状态'}）`))
    })
  }

  async start(signal: AbortSignal, resumeId?: string, forkTurnId?: string) {
    const abort = () => { void this.close() }
    signal.addEventListener('abort', abort, { once: true })
    try {
      signal.throwIfAborted()
      const init = await initializeEngine(this.rpc, this.config.provider)
      const seconds = this.sessionWaitSeconds
      const requestSession = seconds === undefined ? undefined
        : (method: string, params: JsonObject) => this.requestSession(method, params, seconds, signal)
      if (this.acp) {
        this.acceptsImages = object(object(init.agentCapabilities).promptCapabilities).image === true
        if (forkTurnId) throw new Error('当前引擎尚未接入指定轮次的分支')
        this.loadingHistory = !!resumeId
        this.sessionId = await openAcpSession(this.rpc, this.config, this.cwd, init, resumeId, requestSession)
        this.loadingHistory = false
      } else {
        const account = await this.rpc.call('account/read', { refreshToken: false })
        if (codexAuth(account) === 'required') throw new Error('当前 Codex CLI 会话尚未登录。请在「引擎」核对路径和登录方式。')
        const session = await openCodexThread(this.rpc, this.config, this.cwd, resumeId, false, forkTurnId, requestSession)
        this.sessionId = session.id
        this.model = session.model
      }
      signal.throwIfAborted()
    } catch (error) {
      if (this.acp && acpAuthRequired(error)) throw this.authenticationError()
      throw error
    } finally { this.loadingHistory = false; signal.removeEventListener('abort', abort) }
  }

  private async requestSession(method: string, params: JsonObject, seconds: number, signal: AbortSignal) {
    const startedAt = performance.now()
    const replay: EngineSession['replay'] = method === 'session/load' ? { startedAt, updates: 0 } : undefined
    this.replay = replay
    const meta = { provider: this.config.provider, method, timeoutMs: seconds * 1000 }
    this.hooks.emit('system', '等待 Agent 会话响应', { ...meta, text: `${this.config.provider} · ${method} · 上限 ${seconds} 秒` })
    let outcome = '已响应'
    try {
      return await this.rpc.call(method, params, meta.timeoutMs)
    } catch (error) {
      outcome = signal.aborted ? '已取消' : error instanceof RpcTimeoutError ? '超时' : '失败'
      throw error
    } finally {
      this.replay = undefined
      const elapsedMs = Math.round(performance.now() - startedAt)
      const replayNote = replay ? ` · 历史回放 ${replay.updates} 条更新${replay.lastUpdateMs === undefined ? '' : ` · 最后一条在第 ${(replay.lastUpdateMs / 1000).toFixed(2)} 秒`}` : ''
      this.hooks.emit('system', `Agent 会话请求${outcome}`, { ...meta, elapsedMs, historyUpdates: replay?.updates, lastUpdateMs: replay?.lastUpdateMs,
        text: `${method} · ${(elapsedMs / 1000).toFixed(2)} 秒${replayNote}` })
    }
  }

  private authenticationError() {
    return new Error(`${this.config.name} 需要认证。请在「引擎」查看登录指引，完成后重试。`)
  }

  async prompt(text: string, images: GoalImageContent[] = []) {
    if (this.closed || this.active) throw new Error('Agent 会话当前无法启动对话')
    if (images.length && this.acp && !this.acceptsImages) throw new Error(`${this.config.name} 不支持图片输入，请选择支持图片的执行器`)
    if (images.length) this.sentImages = true
    const turn: ActiveTurn = { key: `turn-${++this.turnNumber}`, id: '', output: '', partial: '', final: false, done: Promise.withResolvers<string>() }
    this.active = turn
    this.lastNativeTurnId = undefined
    void turn.done.promise.catch(() => {})
    const input = [{ type: 'text', text }, ...images.map(({ data, mimeType }) => this.acp
      ? { type: 'image', data, mimeType } : { type: 'image', url: `data:${mimeType};base64,${data}` })]
    try {
      if (this.acp) {
        const result = await this.rpc.call('session/prompt', { sessionId: this.sessionId, prompt: input }, 0)
        this.hooks.emit('native', 'session/prompt:result', result)
        if (result.stopReason !== 'end_turn') throw new Error(`${this.config.name} 停止 · ${string(result.stopReason) || '未知原因'}`)
        const output = (turn.partial || turn.output).trim()
        if (this.config.provider === 'cursor' && isCursorExecutionError(output)) {
          throw new Error(output)
        }
        return output
      }
      turn.started = this.rpc.call('turn/start', {
        threadId: this.sessionId, input,
        ...(this.config.mode === 'plan' && this.model ? { collaborationMode: { mode: 'plan', settings: {
          model: this.model, reasoning_effort: null, developer_instructions: null,
        } } } : {}),
      })
      const result = await turn.started
      turn.id ||= string(object(result.turn).id)
      return await turn.done.promise
    } catch (error) {
      if (this.acp && acpAuthRequired(error)) throw this.authenticationError()
      throw error
    } finally {
      if (!this.acp) this.lastNativeTurnId = turn.id || undefined
      this.active = undefined
      this.clearRequests()
    }
  }

  get canSteer() { return !this.acp && !!this.active?.id }
  async steer(text: string) {
    if (!this.canSteer) return false
    const turn = this.active!
    try {
      const result = await this.rpc.call('turn/steer', { threadId: this.sessionId, expectedTurnId: turn.id, input: [{ type: 'text', text }] })
      return result.turnId === turn.id
    } catch (error) {
      if (this.active !== turn) return false
      throw error
    }
  }

  async interrupt() {
    if (this.closed) return
    for (const request of this.waiting.values()) this.rpc.reply(request.wireId, request.cancel)
    this.clearRequests()
    if (this.acp) {
      await this.rpc.notify('session/cancel', { sessionId: this.sessionId })
      return
    }
    const turn = this.active
    if (!turn) return
    const turnId = turn.id || string(object((await turn.started)?.turn).id)
    if (this.active === turn && turnId) await this.rpc.call('turn/interrupt', { threadId: this.sessionId, turnId }, 2000)
  }

  close() { return this.rpc.close() }

  answer(id: string, data: JsonObject) {
    const request = this.waiting.get(id)
    if (!request) throw new HttpError(409, '这个请求已处理或已过期')
    const answer = request.answer(data)
    this.rpc.reply(request.wireId, answer)
    this.resolveRequest(id)
  }

  setApprovalMode(mode: ApprovalMode) {
    this.approvalMode = mode
    if (this.closed) return
    for (const request of this.waiting.values()) this.autoRespond(request)
  }

  private autoRespond(request: Pending) {
    if (!request.auto || this.approvalMode === 'manual') return false
    const allow = this.approvalMode === 'auto-approve'
    const choice = allow ? request.auto.approve : request.auto.deny
    if (allow && !choice) return false
    const reply = choice ? request.answer({ choice }) : request.cancel
    this.rpc.reply(request.wireId, reply)
    this.hooks.emit('system', allow ? '自动允许授权' : '自动拒绝授权', { text: request.interaction.title })
    this.resolveRequest(request.interaction.id)
    return true
  }

  private clearRequests() {
    for (const id of this.waiting.keys()) this.resolveRequest(id)
  }

  private resolveRequest(id: string) {
    if (this.waiting.delete(id)) this.hooks.resolved(id)
  }

  private receive(method: string, params: JsonObject, wireId?: RpcId) {
    if (this.loadingHistory && wireId === undefined) {
      const replay = this.replay
      if (replay && method === 'session/update') {
        replay.lastUpdateMs = Math.round(performance.now() - replay.startedAt)
        if (++replay.updates === 1) {
          this.hooks.emit('system', '收到 Agent 历史回放', { method: 'session/load', elapsedMs: replay.lastUpdateMs,
            text: `首条更新在第 ${(replay.lastUpdateMs / 1000).toFixed(2)} 秒到达` })
        }
      }
      return
    }
    // Engines can echo the full input in turn and item events. Keep image bytes out of the transcript.
    if (this.sentImages) {
      const trimInput = (item: JsonObject) => {
        if (item.type === 'userMessage' && Array.isArray(item.content)) {
          item.content = item.content.map(part => object(part).type === 'image' ? { type: 'image' } : part)
        }
      }
      trimInput(object(params.item))
      for (const item of array(object(params.turn).items)) trimInput(object(item))
      const update = object(params.update)
      if (update.sessionUpdate === 'user_message_chunk' && object(update.content).type === 'image') {
        update.content = { type: 'image', mimeType: object(update.content).mimeType }
      }
    }
    this.hooks.emit('native', method, params)
    if (wireId !== undefined) {
      const id = interactionId(wireId)
      const request = toInteraction(this.config.provider, method, params, id)
      if (!request) { this.rpc.unsupported(wireId); return }
      const pending = { ...request, wireId }
      this.waiting.set(id, pending)
      if (!this.autoRespond(pending)) this.hooks.request(request.interaction)
      return
    }
    if (method === 'serverRequest/resolved' && (typeof params.requestId === 'number' || typeof params.requestId === 'string')) {
      this.resolveRequest(interactionId(params.requestId))
    }
    if (this.acp) this.receiveAcp(method, params)
    else this.receiveCodex(method, params)
  }

  private receiveAcp(method: string, params: JsonObject) {
    const turn = this.active
    if (method === 'session/update') {
      const update = object(params.update)
      const type = string(update.sessionUpdate)
      if (type === 'agent_message_chunk' && turn) {
        const text = string(object(update.content).text)
        turn.partial += text
        if (text) this.hooks.emit('agent_text', type, { id: turn.key, text })
      } else {
        if (type === 'tool_call' && turn?.partial.trim()) { turn.output = turn.partial; turn.partial = '' }
        this.hooks.emit('agent_item', type || method, update)
      }
    } else if (['cursor/update_todos', 'cursor/task', 'cursor/generate_image'].includes(method)) {
      this.hooks.emit('agent_item', method, params)
    }
  }

  private receiveCodex(method: string, params: JsonObject) {
    const turn = this.active
    if (params.threadId && params.threadId !== this.sessionId) return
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
      this.hooks.emit('agent_text', method, { id: params.itemId ?? turn.key, text })
    }
    if (method === 'item/completed' || method === 'item/started') {
      const item = object(params.item)
      if (item.type === 'agentMessage' && method === 'item/completed') {
        if (turn && (!turn.final || item.phase === 'final_answer')) {
          turn.output = string(item.text)
          turn.final = item.phase === 'final_answer'
        }
        this.hooks.emit('agent_text', method, { id: item.id, text: item.text, replace: true })
      } else if (item.type !== 'agentMessage' && item.type !== 'userMessage') {
        this.hooks.emit('agent_item', method, item)
      }
    }
    if (['item/commandExecution/outputDelta', 'item/fileChange/outputDelta', 'turn/diff/updated', 'turn/plan/updated', 'error'].includes(method)) {
      this.hooks.emit('agent_item', method, params)
    }
  }
}
