export function pollVisible(update: (signal: AbortSignal) => Promise<void>, initialDelay = 0, interval = 5000) {
  const controller = new AbortController()
  const { signal } = controller
  let timer: number | undefined
  let pending = false

  async function refresh() {
    if (signal.aborted || document.hidden || pending) return
    pending = true
    try {
      await update(signal)
    } finally {
      pending = false
      if (!signal.aborted && !document.hidden) {
        timer = window.setTimeout(() => void refresh(), interval)
      }
    }
  }

  function onVisibilityChange() {
    window.clearTimeout(timer)
    if (!document.hidden) void refresh()
  }

  document.addEventListener('visibilitychange', onVisibilityChange)
  if (initialDelay) timer = window.setTimeout(() => void refresh(), initialDelay)
  else void refresh()

  return () => {
    controller.abort()
    window.clearTimeout(timer)
    document.removeEventListener('visibilitychange', onVisibilityChange)
  }
}
