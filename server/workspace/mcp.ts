import type { IncomingMessage, ServerResponse } from 'node:http'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { workspaceMcpInstruction } from '../../shared/workspaces.ts'
import type { Store } from '../storage/index.ts'
import { readWorkspaceElement, workspaceContext, workspaceOverview } from './context.ts'
import { listWorkspaceTasks, readWorkspaceTask } from './tasks.ts'

const readOnly = { readOnlyHint: true, idempotentHint: true, destructiveHint: false }
const workspace = z.string().min(1).max(1000).optional()
  .describe('当前 GUI 的绝对工作区目录。省略时使用连接已绑定的目录。')

export type WorkspaceToolCall =
  | { name: 'get_workspace_context'; arguments: { workspace?: string } }
  | { name: 'list_workspace_elements'; arguments: { workspace?: string; query?: string } }
  | { name: 'read_workspace_element'; arguments: { workspace?: string; id: string; page?: number } }
  | { name: 'list_workspace_tasks'; arguments: { workspace?: string; query?: string; limit?: number } }
  | { name: 'read_workspace_task'; arguments: { workspace?: string; id: string } }

export function workspaceMcp(call: (request: WorkspaceToolCall, signal: AbortSignal) => Promise<CallToolResult>) {
  const server = new McpServer({ name: 'front-day', version: '0.1.0' }, { instructions: workspaceMcpInstruction })
  server.registerTool('get_workspace_context', {
    description: '在每轮开发或验证任务开始时读取当前工作区的项目与迭代 Agent 指引、背景和要素索引。',
    inputSchema: { workspace }, annotations: readOnly,
  }, (args, { signal }) => call({ name: 'get_workspace_context', arguments: args }, signal))
  server.registerTool('list_workspace_elements', {
    description: '列出当前工作区项目与迭代的全部要素。可按名称、类别或要素类型筛选。',
    inputSchema: { workspace, query: z.string().max(150).optional() }, annotations: readOnly,
  }, (args, { signal }) => call({ name: 'list_workspace_elements', arguments: args }, signal))
  server.registerTool('read_workspace_element', {
    description: '按索引 ID 读取要素或背景条目。长网页可根据 sections 或 nextPage 指定 page。文件和受保护在线资料会返回引用。',
    inputSchema: { workspace, id: z.string().min(1).max(150), page: z.number().int().positive().optional() }, annotations: readOnly,
  }, (args, { signal }) => call({ name: 'read_workspace_element', arguments: args }, signal))
  server.registerTool('list_workspace_tasks', {
    description: '查找当前工作区和共享迭代内未归档的任务。query 使用任务标题的关键词，可匹配同一任务的任意轮次。每组返回最新一轮的 ID、执行状态和交付摘要，多个候选时请用户选择。',
    inputSchema: { workspace, query: z.string().max(150).optional(), limit: z.number().int().min(1).max(20).optional() },
    annotations: readOnly,
  }, (args, { signal }) => call({ name: 'list_workspace_tasks', arguments: args }, signal))
  server.registerTool('read_workspace_task', {
    description: '按任务查找返回的 ID 读取任务目标、验证记录、当前人工待验数量和工作台处理链接。仅用于查看和续做资料。',
    inputSchema: { workspace, id: z.string().min(1).max(150) }, annotations: readOnly,
  }, (args, { signal }) => call({ name: 'read_workspace_task', arguments: args }, signal))
  return server
}

export async function serveWorkspaceMcp(req: IncomingMessage, res: ServerResponse, store: Store, projectId: string, directory: string | undefined, body: unknown, origin: string, pinned = false) {
  const result = (value: object) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }], structuredContent: value as Record<string, unknown> })
  const server = workspaceMcp(async (request, signal) => {
    const context = await workspaceContext(store, projectId, pinned ? directory : request.arguments.workspace ?? directory)
    if (request.name === 'read_workspace_element') return result(await readWorkspaceElement(context, request.arguments.id, signal, request.arguments.page, store))
    if (request.name === 'list_workspace_tasks') return result(listWorkspaceTasks(store, context, request.arguments.query, request.arguments.limit ?? 10, origin))
    if (request.name === 'read_workspace_task') return result(readWorkspaceTask(store, context, request.arguments.id, origin))
    const overview = workspaceOverview(context)
    if (request.name === 'get_workspace_context') return result(overview)
    const { elements, iteration, revision } = overview
    const search = request.arguments.query?.trim().toLowerCase()
    return result({ iteration, revision, elements: search ? elements.filter(item => [item.name, item.category, item.kind]
      .some(value => value.toLowerCase().includes(search))) : elements })
  })
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  res.setHeader('Cache-Control', 'no-store')
  try {
    await server.connect(transport)
    await transport.handleRequest(req, res, body)
  } finally {
    await server.close()
  }
}
