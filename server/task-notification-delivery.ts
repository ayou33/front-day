import type { TaskNotification } from '../shared/task-notifications.ts'

type Client = {
  send: (event: 'notices' | 'delivery', data: TaskNotification[] | TaskNotification) => boolean
  activeUntil: number
  focusedAt: number
  revision: number
}

export class TaskNotificationDelivery {
  private clients = new Map<string, Client>()
  private pending = new Map<number, { timer: NodeJS.Timeout; target?: string }>()
  private notices: TaskNotification[] = []
  private desktop: (notice: TaskNotification) => void

  constructor(desktop: (notice: TaskNotification) => void) { this.desktop = desktop }

  connect(id: string, send: Client['send']) {
    const client = { send, activeUntil: 0, focusedAt: 0, revision: 0 }
    this.clients.set(id, client)
    send('notices', this.notices)
    return () => {
      if (this.clients.get(id) === client) this.clients.delete(id)
    }
  }

  report(id: string, revision: number, active: boolean, delivered?: number) {
    const client = this.clients.get(id)
    if (client && revision > client.revision) {
      const now = Date.now()
      if (active && client.activeUntil <= now) client.focusedAt = now
      client.activeUntil = active ? now + 15_000 : 0
      client.revision = revision
    }
    if (delivered === undefined) return false
    const job = this.pending.get(delivered)
    if (job?.target !== id || !client || !active || client.activeUntil <= Date.now()) return false
    clearTimeout(job.timer)
    this.pending.delete(delivered)
    return true
  }

  publish(notices: TaskNotification[], created: TaskNotification[] = []) {
    this.notices = notices
    const available = new Set(notices.map(notice => notice.id))
    for (const [id, job] of this.pending) {
      if (available.has(id)) continue
      clearTimeout(job.timer)
      this.pending.delete(id)
    }
    for (const client of this.clients.values()) client.send('notices', notices)
    for (const notice of created) {
      if (!this.pending.has(notice.id)) this.pending.set(notice.id, { timer: setTimeout(() => this.deliver(notice), 250) })
    }
  }

  private deliver(notice: TaskNotification) {
    const active = [...this.clients.entries()].filter(([, client]) => client.activeUntil > Date.now())
      .sort(([, a], [, b]) => b.focusedAt - a.focusedAt)
    const foreground = active[0]
    const sendDesktop = () => { this.pending.delete(notice.id); this.desktop(notice) }
    if (!foreground?.[1].send('delivery', notice)) return sendDesktop()
    this.pending.set(notice.id, { target: foreground[0], timer: setTimeout(sendDesktop, 1800) })
  }

  reset(notices: TaskNotification[] = []) {
    for (const { timer } of this.pending.values()) clearTimeout(timer)
    this.pending.clear()
    this.clients.clear()
    this.notices = notices
  }
}
