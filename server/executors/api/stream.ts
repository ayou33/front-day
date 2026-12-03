import { object } from '../../rpc.ts'
import type { ApiTransport, StreamState } from './types.ts'

const streamEventLimit = 1_000_000

async function* serverEvents(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      buffer += decoder.decode(value, { stream: !done })
      let separator: RegExpMatchArray | null
      while ((separator = /\r?\n\r?\n/.exec(buffer))) {
        const at = separator.index!
        if (at > streamEventLimit) throw new Error('API 流式响应事件过大')
        const event = buffer.slice(0, at)
        buffer = buffer.slice(at + separator[0].length)
        const data = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, '')).join('\n')
        if (data === '[DONE]') return
        if (data) yield object(JSON.parse(data))
      }
      if (buffer.length > streamEventLimit) throw new Error('API 流式响应事件过大')
      if (done) return
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
}

export async function readModelStream(transport: ApiTransport, body: ReadableStream<Uint8Array>, onText?: (delta: string) => void) {
  const state: StreamState = {
    text: '', completed: false, usage: {},
    append(delta) {
      if (!delta) return
      this.text += delta
      if (this.text.length > streamEventLimit) throw new Error('模型输出过大')
      onText?.(delta)
    },
  }
  for await (const event of serverEvents(body)) {
    if (event.error || event.type === 'response.failed' || event.type === 'response.incomplete') throw new Error('模型中止输出')
    transport.consume(event, state)
  }
  if (!state.completed || !state.text.trim()) throw new Error('模型未返回完整内容')
  transport.finish?.(state)
  return { text: state.text, usage: state.usage }
}
