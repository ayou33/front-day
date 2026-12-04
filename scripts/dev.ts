import { fork } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { watch } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { watchTerminalExit } from '../server/terminal-exit.ts'

const entry = fileURLToPath(new URL('../server/index.ts', import.meta.url))
let child: ChildProcess | undefined
let ready = false
let changed = false
let stopping = false
let debounce: NodeJS.Timeout | undefined

function start() {
  clearTimeout(debounce)
  changed = false
  ready = false
  const service = fork(entry, ['--dev', ...process.argv.slice(2)], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
  child = service
  service.on('error', error => { console.error(error.message) })
  service.on('message', message => {
    if (message === 'stopping') return stop()
    if (message !== 'ready') return
    ready = true
    if (changed) reload()
  })
  service.once('close', () => {
    child = undefined
    if (!stopping && changed) start()
  })
}

function reload() {
  if (stopping) return
  changed = true
  if (!child) return start()
  if (!ready || !child.connected) return
  ready = false
  child.send('reload', () => {})
}

const watchers = ['../server/', '../shared/'].map(directory =>
  watch(new URL(directory, import.meta.url), { recursive: true }, (_event, filename) => {
    if (!filename?.endsWith('.ts')) return
    clearTimeout(debounce)
    debounce = setTimeout(reload, 200)
  }),
)

function stop() {
  if (stopping) return
  stopping = true
  clearTimeout(debounce)
  for (const watcher of watchers) watcher.close()
  if (child?.connected) child.disconnect()
}

for (const watcher of watchers) {
  watcher.on('error', error => {
    console.error(`开发服务监听失败 · ${error.message}`)
    process.exitCode = 1
    stop()
  })
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
watchTerminalExit(key => {
  if (stopping) return
  if (child?.connected) child.send(key, () => {})
  else if (key === 'interrupt') stop()
})
start()
