export type TerminalExitKey = 'interrupt' | 'confirm-exit' | 'cancel-exit'

export function watchTerminalExit(onKey: (key: TerminalExitKey) => void) {
  const input = process.stdin
  if (!input.isTTY) return

  // Read Ctrl+C as input so the terminal does not interrupt Yarn or task subprocesses.
  const wasRaw = input.isRaw
  try { input.setRawMode(true) }
  catch { return }
  function restore() {
    if (input.isRaw === wasRaw) return
    try { input.setRawMode(wasRaw) }
    catch { /* The console may already be unavailable during process exit. */ }
  }
  if (process.platform === 'win32') {
    // Once cleanup has drained, exit without waiting for another console read.
    process.once('beforeExit', () => {
      restore()
      process.exit()
    })
  }
  process.once('exit', restore)
  input.on('data', (chunk: Buffer) => {
    switch (chunk.toString().toLowerCase()) {
      case '\x03': onKey('interrupt'); break
      case 'y': onKey('confirm-exit'); break
      case 'n': onKey('cancel-exit'); break
    }
  })
  input.unref()
}

export function terminalExitConfirmation(hasWork: () => boolean, exit: () => void) {
  let timer: NodeJS.Timeout | undefined

  function clear() {
    clearTimeout(timer)
    timer = undefined
  }

  function cancel() {
    clear()
    console.error('已取消退出，Front Day 继续运行。')
  }

  function handle(key: TerminalExitKey) {
    if (key === 'interrupt') {
      if (!hasWork()) return exit()
      if (timer) return
      console.error('仍有任务正在执行、等待处理或排队。按 Y 中断任务并退出，按 N 或等待 10 秒取消。')
      timer = setTimeout(cancel, 10_000).unref()
    } else if (timer) {
      if (key === 'cancel-exit') return cancel()
      clear()
      exit()
    }
  }

  return { handle, clear, get pending() { return timer !== undefined } }
}
