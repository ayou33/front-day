import { homedir } from 'node:os'
import type { Engine, EngineAvailability, EngineHealth } from '../../../shared/contracts.ts'
import { engineGuides, engineTransports } from '../../../shared/engines.ts'
import { errorMessage } from '../../errors.ts'
import { capture } from '../../processes.ts'
import { object, string } from '../../rpc.ts'
import { loginNote, probeAuth } from './auth.ts'
import { codexProfile, engineLaunch, findExecutable } from './discovery.ts'
import { acpAuthRequired } from './transports/acp.ts'
import { codexAuth } from './transports/codex.ts'
import { localTransports } from './transports/index.ts'

const probeTimeout = 8_000
const discoveryTtl = 30_000
const discoveries = new Map<string, { expiresAt: number; result: Promise<string | null> }>()
const discoveryKey = (engine: Engine) => JSON.stringify([engine.provider, engine.executable, process.env.PATH,
  process.env.APPDATA, process.env.LOCALAPPDATA, homedir()])

function discover(engine: Engine, refresh = false) {
  const key = discoveryKey(engine)
  const cached = discoveries.get(key)
  if (!refresh && cached && cached.expiresAt > Date.now()) return cached.result
  const entry = { expiresAt: Infinity, result: findExecutable(engine, refresh) }
  discoveries.set(key, entry)
  void entry.result.then(() => {
    entry.expiresAt = Date.now() + discoveryTtl
  }, () => {
    if (discoveries.get(key) === entry) discoveries.delete(key)
  })
  return entry.result
}

export async function checkEngine(engine: Engine, cwd: string, excludeEnv: string[] = [], includeVersion = true, projectId?: string,
  executableLookup?: Promise<string | null>, signal?: AbortSignal): Promise<EngineHealth> {
  const { provider } = engine
  const guide = engineGuides[provider]
  const transport = localTransports[engineTransports[provider]]
  const executable = await (executableLookup ?? findExecutable(engine, false, signal))
  signal?.throwIfAborted()
  const result: EngineHealth = { provider, executable, installed: !!executable, connected: false, auth: 'unknown',
    ...(projectId && { projectId, workingDirectory: cwd }) }
  if (!executable) return { ...result, message: `未找到 ${guide.commands.join(' / ')}，请安装 CLI 或指定可执行文件路径。` }
  const launch = engineLaunch(provider, executable, cwd, excludeEnv)
  result.codexHome = launch.env?.CODEX_HOME
  const version = includeVersion ? capture({ ...launch, args: ['--version'] }, probeTimeout).then(value =>
    value.code === 0 ? value.stdout.trim().split(/\r?\n/)[0].slice(0, 200) : undefined) : undefined
  const rpc = transport.connect(launch, guide.args,
    (_method, _params, id) => { if (id !== undefined) rpc.unsupported(id) }, () => {})
  const stop = () => { void rpc.close() }
  signal?.addEventListener('abort', stop, { once: true })
  try {
    const init = await transport.initialize(rpc, guide.name)
    result.connected = true
    if (transport.id === 'codex-app-server') {
      result.auth = codexAuth(await rpc.call('account/read', { refreshToken: false }, probeTimeout))
      if (projectId && result.auth !== 'required') {
        result.sessionReady = false
        await transport.open(rpc, engine, cwd, init, { probe: true })
        result.sessionReady = true
      }
    } else {
      Object.assign(result, await probeAuth(provider, launch, signal))
      signal?.throwIfAborted()
      if (projectId && (result.auth !== 'required' || provider === 'claude')) {
        result.sessionReady = false
        const session = await transport.open(rpc, engine, cwd, init, {})
        result.sessionReady = true
        if (provider === 'claude' && result.auth === 'required') result.auth = 'unknown'
        if (object(object(init.agentCapabilities).sessionCapabilities).close) {
          await rpc.call('session/close', { sessionId: session.id }, 2000).catch(() => {})
        }
      } else if (!projectId && (result.auth === 'unknown' || provider === 'claude' || provider === 'opencode')) {
        try {
          const session = await rpc.call('session/new', { cwd, mcpServers: [] }, probeTimeout)
          result.sessionReady = !!string(session.sessionId)
          // Claude's adapter may use its own bundled CLI. A different CLI's signed-out status is inconclusive.
          if (provider === 'claude' && result.auth === 'required') result.auth = 'unknown'
        } catch (error) {
          if (acpAuthRequired(error)) result.auth = 'required'
          else throw error
        }
      }
    }
    if (result.auth === 'required') result.message = loginNote(provider)
    else if (projectId && result.sessionReady) result.message = '已在所选项目建立会话并应用配置。首轮模型输出可通过任务验证。'
    if (result.auth === 'unknown') result.message = result.sessionReady
      ? result.message ?? '已建立会话。引擎未报告可确认的认证状态，实际可用性由所选模型决定。'
      : '协议已连接，暂时无法确认此 CLI 的认证状态。'
  } catch (error) {
    if (transport.id === 'acp' && acpAuthRequired(error)) {
      result.auth = 'required'
      result.message = loginNote(provider)
    } else {
      if (result.sessionReady !== false) result.auth = 'unknown'
      result.message = result.sessionReady === false ? `项目会话检查失败 · ${errorMessage(error)}`
        : result.connected ? `认证或会话检查未完成 · ${errorMessage(error)}` : `协议启动失败 · ${errorMessage(error)}`
    }
  } finally {
    signal?.removeEventListener('abort', stop)
    await rpc.close()
  }
  result.version = await version
  return result
}

const recent = new Map<string, { health: EngineHealth; checkedAt: number }>()
const checkKey = (engine: Engine) => JSON.stringify([engine.id, engine.provider, engine.executable, engine.model, engine.mode])

export async function inspectEngine(engine: Engine, cwd: string, excludeEnv: string[], projectId?: string) {
  const executable = discover(engine, true)
  const health = await checkEngine(engine, cwd, excludeEnv, true, projectId, executable)
  if (!projectId && discoveries.get(discoveryKey(engine))?.result === executable) {
    recent.set(checkKey(engine), { health, checkedAt: Date.now() })
  }
  return health
}

export async function localEngines(engines: Engine[], excludeEnv: string[]): Promise<EngineAvailability[]> {
  const keys = new Set(engines.map(checkKey))
  for (const key of recent.keys()) if (!keys.has(key)) recent.delete(key)
  const activeDiscoveries = new Set(engines.map(discoveryKey))
  for (const key of discoveries.keys()) if (!activeDiscoveries.has(key)) discoveries.delete(key)
  return Promise.all(engines.map(async engine => {
    const executable = await discover(engine)
    const codexHome = executable && engineTransports[engine.provider] === 'codex-app-server' ? codexProfile(excludeEnv) : undefined
    const check = recent.get(checkKey(engine))
    const health = check && Date.now() - check.checkedAt < 5 * 60_000 && check.health.executable === executable && check.health.codexHome === codexHome
      ? check.health : undefined
    return { id: engine.id, executable, health, codexHome }
  }))
}
