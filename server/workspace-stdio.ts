import { isAbsolute } from 'node:path'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { callLocalWorkspaceTool } from './local-workspace-mcp.ts'
import { workspaceMcp } from './workspace-mcp.ts'

const [file, directory] = process.argv.slice(2)
if (!file || !directory || !isAbsolute(file) || !isAbsolute(directory)) throw new Error('缺少 Front Day 本机连接或工作区')

const server = workspaceMcp(async (request, signal) => {
  try {
    return await callLocalWorkspaceTool(file, directory, request, AbortSignal.any([signal, AbortSignal.timeout(25_000)]))
  } catch {
    return { isError: true, content: [{ type: 'text', text: '无法连接 Front Day，请确认本机服务已启动且此工作区已启用共享。' }] }
  }
})

await server.connect(new StdioServerTransport())
