import { client, ndJsonStream, RequestError } from '@agentclientprotocol/sdk'
import type { ClientConnection, ClientRequestContext } from '@agentclientprotocol/sdk'
import type { TestResult } from '../shared/contracts.ts'
import { CommandProcess } from './processes.ts'
import type { Launch } from './processes.ts'
import { object, RpcError, RpcTimeoutError } from './rpc.ts'
import type { EngineRpc, JsonObject, Receiver, RpcId, RpcTiming } from './rpc.ts'

type InboundRequest = ReturnType<typeof Promise.withResolvers<JsonObject>> & { method: string }
const maxMessageBytes = 16_000_000

export class AcpRpc implements EngineRpc {
  private child: CommandProcess
  private connection: ClientConnection
  private pending = new Map<RpcId, InboundRequest>()
  private timedRequest?: { method: string; timing: RpcTiming }
  readonly done: Promise<TestResult>

  constructor(launch: Launch, receive: Receiver, log: (text: string) => void, cancelled: (id: RpcId) => void) {
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined
    const input = new ReadableStream<Uint8Array>({
      start: value => { controller = value },
      cancel: () => { controller = undefined },
    })
    const encoder = new TextEncoder()
    const decoder = new TextDecoder()
    this.child = new CommandProcess(launch, (stream, text) => {
      if (stream === 'stderr') log(text)
      else {
        const timing = this.timedRequest?.timing
        if (timing?.dispatchedMs !== undefined) timing.firstStdoutMs ??= Math.round(performance.now() - timing.startedAt)
        controller?.enqueue(encoder.encode(text))
      }
    })
    const output = new WritableStream<Uint8Array>({
      write: bytes => {
        const text = decoder.decode(bytes)
        const request = this.timedRequest
        if (!request || request.timing.dispatchedMs !== undefined || object(JSON.parse(text)).method !== request.method) {
          this.child.write(text)
          return
        }
        const { timing } = request
        timing.dispatchedMs = Math.round(performance.now() - timing.startedAt)
        this.child.write(text, () => { timing.stdinWrittenMs = Math.round(performance.now() - timing.startedAt) })
      },
    })
    this.connection = client({ name: 'front-day' })
      .onRequest('*', ctx => this.request(ctx, receive, cancelled))
      .onNotification('*', ({ method, params }) => { receive(method, object(params)) })
      .connect(ndJsonStream(output, input, { maxMessageBytes }))
    this.done = this.child.done.then(async result => {
      controller?.close()
      controller = undefined
      await this.connection.closed
      return result
    })
    void this.connection.closed.then(() => this.child.stop())
  }

  private async request({ method, requestId, params, signal }: ClientRequestContext<unknown>, receive: Receiver, cancelled: (id: RpcId) => void) {
    if (requestId === null) throw RequestError.invalidRequest()
    const pending = { ...Promise.withResolvers<JsonObject>(), method }
    const abort = () => {
      if (method === 'session/request_permission') pending.resolve({ outcome: { outcome: 'cancelled' } })
      else pending.reject(RequestError.requestCancelled())
      cancelled(requestId)
    }
    signal.addEventListener('abort', abort, { once: true })
    this.pending.set(requestId, pending)
    try {
      signal.throwIfAborted()
      try { receive(method, object(params), requestId) } catch (error) { pending.reject(error) }
      return await pending.promise
    } finally {
      signal.removeEventListener('abort', abort)
      this.pending.delete(requestId)
    }
  }

  async call(method: string, params: JsonObject = {}, deadline: number | AbortSignal = 15_000, timing?: RpcTiming) {
    const signal = typeof deadline === 'number' ? (deadline ? AbortSignal.timeout(deadline) : undefined) : deadline
    if (timing) this.timedRequest = { method, timing }
    try { return object(await this.connection.agent.request(method, params, { cancellationSignal: signal, stopWaitingOnCancel: true })) }
    catch (error) {
      if (signal?.aborted) throw new RpcTimeoutError(method)
      if (error instanceof RequestError) throw new RpcError(error.message, error.code)
      throw error
    } finally {
      if (timing && this.timedRequest?.timing === timing) this.timedRequest = undefined
    }
  }

  notify(method: string, params: JsonObject = {}) { return this.connection.agent.notify(method, params) }
  reply(id: RpcId, result: JsonObject) { this.pending.get(id)?.resolve(result) }
  unsupported(id: RpcId) {
    const request = this.pending.get(id)
    if (request) request.reject(RequestError.methodNotFound(request.method))
  }

  close() {
    this.connection.close()
    this.child.stop()
    return this.done
  }
}
