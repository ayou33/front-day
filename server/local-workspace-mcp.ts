import { createHmac, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { WorkspaceToolCall } from './workspace/mcp.ts'

export type LocalMcpConnection = { origin: string; secret: string }

function authorization(secret: string, workspace: string) {
  return createHmac('sha256', secret).update(workspace).digest('base64url')
}

export function localMcpAuthorized(secret: string, workspace: string, header: string | undefined) {
  if (!header || !/^Bearer [A-Za-z0-9_-]{43}$/.test(header)) return false
  return timingSafeEqual(Buffer.from(header.slice(7)), Buffer.from(authorization(secret, workspace)))
}

export async function callLocalWorkspaceTool(file: string, directory: string, request: WorkspaceToolCall, signal: AbortSignal) {
  const connection = JSON.parse(await readFile(file, 'utf8')) as LocalMcpConnection
  const url = new URL(connection.origin)
  if (url.origin !== connection.origin || url.protocol !== 'http:' || url.hostname !== '127.0.0.1'
    || typeof connection.secret !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(connection.secret)) throw new Error('Front Day 本机连接配置无效')
  url.pathname = '/mcp/workspace'
  url.searchParams.set('workspace', directory)
  const [{ Client }, { StreamableHTTPClientTransport }, { CallToolResultSchema }] = await Promise.all([
    import('@modelcontextprotocol/sdk/client/index.js'),
    import('@modelcontextprotocol/sdk/client/streamableHttp.js'),
    import('@modelcontextprotocol/sdk/types.js'),
  ])
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { signal, headers: { Authorization: `Bearer ${authorization(connection.secret, directory)}` } },
  })
  const client = new Client({ name: 'front-day-local', version: '0.1.0' })
  try {
    await client.connect(transport)
    return CallToolResultSchema.parse(await client.callTool(request, CallToolResultSchema, { signal }))
  } finally {
    await client.close()
  }
}
