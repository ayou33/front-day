import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import type { EngineHealth, Provider } from '../../../shared/contracts.ts'
import { engineGuides } from '../../../shared/engines.ts'
import { capture } from '../../processes.ts'
import type { Launch } from '../../processes.ts'
import { object } from '../../rpc.ts'
import { locateExecutable } from './discovery.ts'

const probeTimeout = 8_000
type AuthProbe = (launch: Omit<Launch, 'args'>, signal?: AbortSignal) => Promise<Pick<EngineHealth, 'auth' | 'authExecutable'>>

function localCredential(excludeEnv: string[], names: string[]) {
  const excluded = new Set(excludeEnv.map(name => name.toUpperCase()))
  return names.some(name => !excluded.has(name) && !!process.env[name]?.trim())
}

const probes: Partial<Record<Provider, AuthProbe>> = {
  async cursor(launch, signal) {
    const status = await capture({ ...launch, args: ['status'] }, probeTimeout, signal)
    const lines = `${status.stdout}\n${status.stderr}`.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').split(/\r?\n/)
      .map(line => line.trim().replace(/^[✓✔✗✖✅❌●]\s*/u, ''))
    const ready = status.code === 0 && lines.some(line => /^(?:(?:you are(?: currently)? )?(?:logged in|authenticated)\b|login successful\b|(?:status|authentication):\s*(?:authenticated|logged in)\b)/i.test(line))
    const signedOut = lines.some(line => /^(?:(?:you are(?: currently)? )?not (?:logged in|authenticated)\b|(?:status:\s*)?unauthenticated\b|(?:log ?in|authentication) required\b)/i.test(line))
    const supplied = localCredential(launch.excludeEnv ?? [], ['CURSOR_API_KEY', 'CURSOR_AUTH_TOKEN'])
    return { auth: ready ? 'ready' : signedOut && !supplied ? 'required' : 'unknown' }
  },
  async claude(launch, signal) {
    const bundled = join(dirname(launch.program), process.platform === 'win32' ? 'claude.exe' : 'claude')
    const explicit = process.env.CLAUDE_CODE_EXECUTABLE
    const program = await locateExecutable(explicit ? [explicit] : [bundled, 'claude'], [join(homedir(), '.local', 'bin')], signal)
    if (!program) return { auth: 'unknown' }
    const status = await capture({ ...launch, program, args: ['auth', 'status'] }, probeTimeout, signal)
    try {
      const { loggedIn } = object(JSON.parse(status.stdout))
      if (loggedIn === true && status.code === 0) return { auth: 'ready', authExecutable: program }
      if (loggedIn === false && status.code === 1) return { auth: 'required', authExecutable: program }
    } catch { /* this release did not return JSON */ }
    return { auth: 'unknown', authExecutable: program }
  },
  async opencode(launch, signal) {
    const status = await capture({ ...launch, args: ['auth', 'list'] }, probeTimeout, signal)
    const log = status.stdout.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    if (status.code === 0 && /\b[1-9]\d*\s+credentials?\b/i.test(log)) return { auth: 'ready' }
    return { auth: 'unknown' }
  },
}

export const probeAuth = (provider: Provider, launch: Omit<Launch, 'args'>, signal?: AbortSignal) =>
  probes[provider]?.(launch, signal) ?? Promise.resolve({ auth: 'unknown' as const })

export function loginNote(provider: Provider) {
  return `当前 CLI 会话需要认证。请在启动工作台的同一系统账户下执行 ${engineGuides[provider].login}，完成后重新检查。`
}
