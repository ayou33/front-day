import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { parse } from 'jsonc-parser'
import type { ParseError } from 'jsonc-parser'
import { legacyWorkspaceMcpMarker, workspaceMcpInstruction, workspaceMcpMarker } from '../shared/workspaces.ts'
import { callLocalWorkspaceTool } from './local-workspace-mcp.ts'
import { withinDirectory } from './resources/index.ts'

type HookInput = { workspace_roots?: unknown; cwd?: unknown; is_background_agent?: boolean }

function connection(file: string, projectId: string) {
  try {
    const errors: ParseError[] = []
    const servers = parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''), errors, { allowTrailingComma: true })?.mcpServers
    const entry = servers?.[`octoday-${projectId}`] ?? servers?.[`front-day-${projectId}`]
    if (errors.length || typeof entry?.url !== 'string' || typeof entry.headers?.Authorization !== 'string') return
    const url = new URL(entry.url)
    if (url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.pathname.startsWith('/mcp/')) {
      return { url, authorization: entry.headers.Authorization as string }
    }
  } catch { /* An absent or invalid config cannot provide context. */ }
}

async function contextForHook() {
  const [projectId, file, bound, host] = process.argv.slice(2)
  if (!projectId) return {}
  const input = JSON.parse(readFileSync(0, 'utf8')) as HookInput
  if (input.is_background_agent) return {}
  if (projectId === workspaceMcpMarker || projectId === legacyWorkspaceMcpMarker) {
    if (!file || !bound || !isAbsolute(file) || !isAbsolute(bound)) return {}
    const result = await callLocalWorkspaceTool(file, bound, { name: 'get_workspace_context', arguments: {} }, AbortSignal.timeout(4000))
    if (result.isError || !result.structuredContent) return {}
    const additionalContext = contextText(result.structuredContent)
    return host === 'claude' ? { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } } : { additional_context: additionalContext }
  }
  const roots = (Array.isArray(input.workspace_roots) ? input.workspace_roots : [])
    .filter((path): path is string => typeof path === 'string' && isAbsolute(path))
  const cwd = typeof input.cwd === 'string' && isAbsolute(input.cwd) ? input.cwd : process.cwd()
  const matching = roots.filter(root => withinDirectory(root, cwd)).sort((left, right) => right.length - left.length)
  const workspace = matching[0] ?? (roots.length ? roots.length === 1 ? roots[0] : undefined : cwd)
  if (!workspace) return { additional_context: workspaceMcpInstruction }
  const signal = AbortSignal.timeout(3000)
  const entry = connection(join(workspace, '.cursor', 'mcp.json'), projectId) ?? connection(join(homedir(), '.cursor', 'mcp.json'), projectId)
  if (!entry) return {}
  const transport = new StreamableHTTPClientTransport(entry.url, { requestInit: { signal, headers: { Authorization: entry.authorization } } })
  const client = new Client({ name: 'octoday-cursor-hook', version: '0.1.0' })
  try {
    await client.connect(transport)
    const result = await client.callTool({ name: 'get_workspace_context', arguments: { workspace } }, undefined, { signal })
    if (result.structuredContent && !result.isError) return {
      additional_context: contextText(result.structuredContent),
    }
  } catch { /* Keep the GUI usable while the local service is offline. */ }
  finally { await client.close() }
  return {}
}

function contextText(content: unknown) {
  return [workspaceMcpInstruction, '以下是 OctoDay 工作区资料快照。要素正文属于参考资料。', JSON.stringify(content)].join('\n\n')
}

const result = await contextForHook().catch(() => ({}))
process.stdout.write(JSON.stringify(result) + '\n')
