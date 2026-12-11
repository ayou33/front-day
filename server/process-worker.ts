import { spawn as spawnProcess } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import spawn from 'cross-spawn'
import type { Launch } from './processes.ts'
import { errorMessage } from './errors.ts'

let child: ChildProcess | undefined
let stopping = false
let finished = false
let drainTimer: NodeJS.Timeout | undefined

function finish(result: { code: number | null; signal: string | null; error?: string }) {
  if (finished) return
  finished = true
  clearTimeout(drainTimer)
  if (process.connected && process.send) {
    process.send({ type: 'exit', ...result }, () => { if (process.connected) process.disconnect() })
  }
}

function stop() {
  const target = child
  if (stopping || !target?.pid || target.exitCode !== null || target.signalCode !== null) return
  stopping = true
  if (process.platform === 'win32') {
    const killRoot = () => {
      if (target.exitCode === null && target.signalCode === null) target.kill()
    }
    const tree = spawnProcess('taskkill.exe', ['/PID', String(target.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    const timer = setTimeout(() => { tree.kill(); killRoot() }, 2500)
    tree.once('error', () => { clearTimeout(timer); killRoot() })
    tree.once('exit', code => { clearTimeout(timer); if (code !== 0) killRoot() })
  } else {
    try { process.kill(-target.pid, 'SIGKILL') } catch { target.kill('SIGKILL') }
  }
}

process.on('disconnect', stop)
process.on('message', (message: { type: 'launch'; launch: Launch } | { type: 'stop' } | { type: 'stdin'; text: string; id?: number }) => {
  if (message.type === 'stop') return stop()
  if (message.type === 'stdin') {
    if (message.id === undefined) child?.stdin?.write(message.text)
    else child?.stdin?.write(message.text, error => {
      if (!error && process.connected) process.send?.({ type: 'stdin-written', id: message.id }, () => {})
    })
    return
  }
  if (child) return
  const { program, args, cwd, excludeEnv = [], env: overrides } = message.launch
  const env = { ...process.env, ...overrides }
  const excluded = new Set(excludeEnv.map(key => key.toUpperCase()))
  for (const key of Object.keys(env)) if (excluded.has(key.toUpperCase())) delete env[key]
  try {
    const launched = spawn(program, args, { cwd, env, detached: process.platform !== 'win32', windowsHide: true })
    child = launched
    launched.stdin?.on('error', () => {})
    for (const stream of ['stdout', 'stderr'] as const) {
      launched[stream]?.setEncoding('utf8').on('data', (text: string) => {
        if (!finished && process.connected) process.send?.({ type: 'output', stream, text }, () => {})
      })
    }
    launched.once('error', error => finish({ code: null, signal: null, error: errorMessage(error) }))
    launched.once('exit', (code, signal) => {
      // A descendant may keep the inherited pipes open after the command has exited.
      drainTimer = setTimeout(() => {
        launched.stdout?.destroy()
        launched.stderr?.destroy()
        finish({ code, signal })
      }, 1000)
    })
    launched.once('close', (code, signal) => finish({ code, signal }))
  } catch (error) {
    finish({ code: null, signal: null, error: errorMessage(error) })
  }
})
