import { randomUUID } from 'node:crypto'
import type { Engine } from '../../../shared/contracts.ts'
import type { GoalImageContent } from '../../../shared/goal-images.ts'
import type { ApprovalMode } from '../../../shared/engines.ts'
import { engineGuides, engineTransports } from '../../../shared/engines.ts'
import { HttpError } from '../../errors.ts'
import { array, object, RpcTimeoutError, string } from '../../rpc.ts'
import type { EngineRpc, JsonObject, RpcId, RpcTiming } from '../../rpc.ts'
import { engineLaunch } from './discovery.ts'
import { interactionId, toInteraction } from './interactions.ts'
import type { Pending } from './interactions.ts'
import { acpAuthRequired } from './transports/acp.ts'
import { codexAuth } from './transports/codex.ts'
import { localTransports } from './transports/index.ts'
import type { EngineHooks, LocalTransport, Turn } from './types.ts'

export class EngineSession {
  private rpc: EngineRpc
  private transport: LocalTransport
  private acceptsImages = false
  private sentImages = false
  private waiting = new Map<string, Pending>()
  private active?: Turn
  private model = ''
  private turnNumber = 0
  private loadingHistory = false
  private replay?: { timing: RpcTiming; updates: number; firstUpdateMs?: number; lastUpdateMs?: number }
  private closed = false
  private config: Engine
  private cwd: string
  private hooks: EngineHooks
  private approvalMode: ApprovalMode
  private sessionWaitSeconds?: number
  private sessionWait?: { requestId: string; reset: () => boolean }
  sessionId = ''
  lastNativeTurnId?: string

  constructor(config: Engine, executable: string, cwd: string, excludeEnv: string[], hooks: EngineHooks, sessionWaitSeconds?: number) {
    this.config = config
    this.cwd = cwd
    this.hooks = hooks
    this.sessionWaitSeconds = sessionWaitSeconds
    this.approvalMode = config.approvalMode ?? 'manual'
    this.transport = localTransports[engineTransports[config.provider]]
    this.rpc = this.transport.connect(engineLaunch(config.provider, executable, cwd, excludeEnv), engineGuides[config.provider].args,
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
      const init = await this.transport.initialize(this.rpc, this.config.name)
      const seconds = this.sessionWaitSeconds
      const request = seconds === undefined ? undefined
        : (method: string, params: JsonObject) => this.requestSession(method, params, seconds, signal)
      if (this.transport.id === 'acp') {
        this.acceptsImages = this.transport.acceptsImages(init)
        if (forkTurnId) throw new Error('当前引擎尚未接入指定轮次的分支')
        this.loadingHistory = !!resumeId
        this.sessionId = (await this.transport.open(this.rpc, this.config, this.cwd, init, { resumeId, request })).id
        this.loadingHistory = false
      } else {
        const account = await this.rpc.call('account/read', { refreshToken: false })
        if (codexAuth(account) === 'required') throw new Error('当前 Codex CLI 会话尚未登录。请在「引擎」核对路径和登录方式。')
        const session = await this.transport.open(this.rpc, this.config, this.cwd, init, { resumeId, forkTurnId, request })
        this.sessionId = session.id
        this.model = session.model ?? ''
      }
      signal.throwIfAborted()
    } catch (error) {
      if (this.transport.id === 'acp' && acpAuthRequired(error)) throw this.authenticationError()
      throw error
    } finally { this.loadingHistory = false; signal.removeEventListener('abort', abort) }
  }

  private async requestSession(method: string, params: JsonObject, seconds: number, signal: AbortSignal) {
    const startedAt = performance.now()
    const replay: EngineSession['replay'] = method === 'session/load' ? { timing: { startedAt }, updates: 0 } : undefined
    this.replay = replay
    const meta = { provider: this.config.provider, method, timeoutMs: seconds * 1000 }
    const requestId = randomUUID()
    const timeout = new AbortController()
    let expiresAt: number
    let timer: NodeJS.Timeout | undefined
    const arm = () => {
      clearTimeout(timer)
      expiresAt = performance.now() + meta.timeoutMs
      const deadlineAt = Date.now() + meta.timeoutMs
      timer = setTimeout(() => timeout.abort(), meta.timeoutMs)
      this.hooks.sessionWait?.({ requestId, deadlineAt })
    }
    this.sessionWait = { requestId, reset: () => {
      if (signal.aborted || performance.now() >= expiresAt) return false
      arm()
      return true
    } }
    let outcome = '已响应'
    try {
      arm()
      this.hooks.emit('system', '等待 Agent 会话响应', { ...meta, text: `${this.config.provider} · ${method} · 上限 ${seconds} 秒` })
      return await this.rpc.call(method, params, timeout.signal, replay?.timing)
    } catch (error) {
      outcome = signal.aborted ? '已取消' : error instanceof RpcTimeoutError ? '超时' : '失败'
      throw error
    } finally {
      clearTimeout(timer)
      this.sessionWait = undefined
      this.replay = undefined
      this.hooks.sessionWait?.(null)
      const elapsedMs = Math.round(performance.now() - startedAt)
      const { dispatchedMs, stdinWrittenMs, firstStdoutMs } = replay?.timing ?? {}
      const firstUpdateMs = replay?.firstUpdateMs
      const lastUpdateMs = replay?.lastUpdateMs
      const replayNote = replay ? ` · 历史回放 ${replay.updates} 条更新${lastUpdateMs === undefined ? '' : ` · 最后一条在第 ${(lastUpdateMs / 1000).toFixed(2)} 秒`}` : ''
      this.hooks.emit('system', `Agent 会话请求${outcome}`, { ...meta, elapsedMs, dispatchedMs, stdinWrittenMs, firstStdoutMs,
        historyUpdates: replay?.updates, firstUpdateMs, lastUpdateMs,
        text: `${method} · ${(elapsedMs / 1000).toFixed(2)} 秒${replayNote}` })
    }
  }

  resetSessionWait(requestId: string) {
    const wait = this.sessionWait
    return wait?.requestId === requestId && wait.reset()
  }

  private authenticationError() {
    return new Error(`${this.config.name} 需要认证。请在「引擎」查看登录指引，完成后重试。`)
  }

  async prompt(text: string, images: GoalImageContent[] = []) {
    if (this.closed || this.active) throw new Error('Agent 会话当前无法启动对话')
    if (images.length && this.transport.id === 'acp' && !this.acceptsImages) throw new Error(`${this.config.name} 不支持图片输入，请选择支持图片的执行器`)
    if (images.length) this.sentImages = true
    const turn: Turn = { key: `turn-${++this.turnNumber}`, id: '', output: '', partial: '', final: false, done: Promise.withResolvers<string>() }
    this.active = turn
    this.lastNativeTurnId = undefined
    void turn.done.promise.catch(() => {})
    const input = [{ type: 'text', text }, ...images.map(({ data, mimeType }) => this.transport.id === 'acp'
      ? { type: 'image', data, mimeType } : { type: 'image', url: `data:${mimeType};base64,${data}` })]
    try {
      return await this.transport.submit(this.rpc, {
        provider: this.config.provider, name: this.config.name, sessionId: this.sessionId,
        model: this.model, mode: this.config.mode, turn, emit: this.hooks.emit,
      }, input)
    } catch (error) {
      if (this.transport.id === 'acp' && acpAuthRequired(error)) throw this.authenticationError()
      throw error
    } finally {
      if (this.transport.id !== 'acp') this.lastNativeTurnId = turn.id || undefined
      this.active = undefined
      this.clearRequests()
    }
  }

  get canSteer() { return this.transport.capabilities.steer && !!this.active?.id }
  async steer(text: string) {
    if (!this.canSteer) return false
    const turn = this.active!
    try {
      return await this.transport.steer(this.rpc, this.sessionId, turn, text)
    } catch (error) {
      if (this.active !== turn) return false
      throw error
    }
  }

  async interrupt() {
    if (this.closed) return
    for (const request of this.waiting.values()) this.rpc.reply(request.wireId, request.cancel)
    this.clearRequests()
    if (this.transport.id === 'acp') {
      await this.transport.interrupt(this.rpc, this.sessionId)
      return
    }
    const turn = this.active
    if (turn) await this.transport.interrupt(this.rpc, this.sessionId, turn, () => this.active === turn)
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
        replay.lastUpdateMs = Math.round(performance.now() - replay.timing.startedAt)
        if (++replay.updates === 1) {
          replay.firstUpdateMs = replay.lastUpdateMs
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
      const request = toInteraction(engineGuides[this.config.provider].name, method, params, id)
      if (!request) { this.rpc.unsupported(wireId); return }
      const pending = { ...request, wireId }
      this.waiting.set(id, pending)
      if (!this.autoRespond(pending)) this.hooks.request(request.interaction)
      return
    }
    if (method === 'serverRequest/resolved' && (typeof params.requestId === 'number' || typeof params.requestId === 'string')) {
      this.resolveRequest(interactionId(params.requestId))
    }
    this.transport.receive(this.active, this.sessionId, method, params, this.hooks.emit)
  }
}
