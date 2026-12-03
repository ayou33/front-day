import { execFile } from 'node:child_process'
import { access, stat } from 'node:fs/promises'
import { constants, statSync } from 'node:fs'
import { delimiter, extname, isAbsolute, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { promisify } from 'node:util'
import type { Engine } from '../../../shared/contracts.ts'
import { engineGuides } from '../../../shared/engines.ts'
import type { Launch } from '../../processes.ts'

const runWindowsPowerShell = promisify(execFile)
let codexDesktopCache: { expiresAt: number; result: Promise<string | null> } | undefined

export async function locateExecutable(names: string[], extraDirectories: string[] = [], signal?: AbortSignal) {
  const windows = process.platform === 'win32'
  const dirs = [...new Set([...(process.env.PATH ?? '').split(delimiter), ...extraDirectories]
    .map(dir => dir.replace(/^"|"$/g, '')).filter(isAbsolute))]
  for (const name of names) {
    if (!isAbsolute(name) && /[\\/]/.test(name)) continue
    const suffixes = !windows || extname(name) ? [''] : ['.exe', '.cmd', '.bat', '']
    const candidates = isAbsolute(name) ? [name] : dirs.flatMap(dir => suffixes.map(suffix => join(dir, name + suffix)))
    for (const candidate of candidates) {
      signal?.throwIfAborted()
      try {
        if (!(await stat(candidate)).isFile()) continue
        await access(candidate, constants.X_OK)
        return candidate
      } catch { /* try the next location */ }
    }
  }
  return null
}

async function queryWindowsCodexDesktop(signal?: AbortSignal) {
  const systemRoot = process.env.SystemRoot
  if (!systemRoot || !isAbsolute(systemRoot)) return null
  const powershell = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const command = "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction Stop"
    + " | Where-Object PackageFamilyName -eq 'OpenAI.Codex_2p2nqsd0c76g0'"
    + ' | Sort-Object { [version]$_.Version } -Descending | Select-Object -ExpandProperty InstallLocation'
  try {
    const { stdout } = await runWindowsPowerShell(powershell, ['-NoProfile', '-NonInteractive', '-Command', command],
      { encoding: 'utf8', windowsHide: true, timeout: 5_000, maxBuffer: 64_000, signal })
    const executables = stdout.split(/\r?\n/).map(location => location.trim()).filter(isAbsolute)
      .map(location => join(location, 'app', 'resources', 'codex.exe'))
    return locateExecutable(executables, [], signal)
  } catch { return null }
}

async function locateWindowsCodexDesktop(refresh: boolean, signal?: AbortSignal) {
  const cached = codexDesktopCache
  if (!refresh && cached && cached.expiresAt > Date.now()) {
    const executable = await cached.result
    if (!executable || await locateExecutable([executable], [], signal)) return executable
    if (codexDesktopCache && codexDesktopCache !== cached) return codexDesktopCache.result
  }

  if (signal) return queryWindowsCodexDesktop(signal)
  const result = queryWindowsCodexDesktop()
  codexDesktopCache = { result, expiresAt: Date.now() + 60_000 }
  return result
}

const vendorDirectories: Partial<Record<Engine['provider'], () => string[]>> = {
  cursor: () => process.env.LOCALAPPDATA ? [join(process.env.LOCALAPPDATA, 'cursor-agent')] : [],
  antigravity: () => process.env.LOCALAPPDATA ? [join(process.env.LOCALAPPDATA, 'agy', 'bin')] : [],
}
const vendorFallbacks: Partial<Record<Engine['provider'], (refresh: boolean, signal?: AbortSignal) => Promise<string | null>>> = {
  codex: locateWindowsCodexDesktop,
}

export async function findExecutable(engine: Engine, refreshDesktop = false, signal?: AbortSignal) {
  const home = homedir()
  const dirs = [join(home, '.local', 'bin'), join(home, '.opencode', 'bin')]
  if (process.env.APPDATA) dirs.push(join(process.env.APPDATA, 'npm'))
  if (process.env.LOCALAPPDATA) {
    dirs.push(join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'))
    dirs.push(...(vendorDirectories[engine.provider]?.() ?? []))
  }
  const executable = await locateExecutable(engine.executable ? [engine.executable] : engineGuides[engine.provider].commands, dirs, signal)
  if (executable || engine.executable || process.platform !== 'win32') return executable
  return vendorFallbacks[engine.provider]?.(refreshDesktop, signal) ?? executable
}

export function codexProfile(excludeEnv: string[]) {
  if (excludeEnv.some(key => key.toUpperCase() === 'CODEX_HOME')) return
  const configured = process.env.CODEX_HOME
  if (configured?.trim()) return resolve(configured)
  if (process.platform === 'win32') {
    const profile = join(homedir(), '.codex')
    try {
      // On Windows, Codex can resolve an empty/default profile differently from the user who started the workbench.
      if (statSync(profile, { throwIfNoEntry: false })?.isDirectory()) return profile
    } catch { /* allow Codex to resolve its own profile when this directory is inaccessible */ }
  }
}

export function engineLaunch(provider: Engine['provider'], program: string, cwd: string, excludeEnv: string[]): Omit<Launch, 'args'> {
  const profile = provider === 'codex' ? codexProfile(excludeEnv) : undefined
  return { program, cwd, excludeEnv, env: profile ? { CODEX_HOME: profile } : undefined }
}
