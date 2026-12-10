import { useEffect, useRef, useState } from 'react'
import { Bell, CircleAlert, CircleCheck, Clock, X } from 'lucide-react'
import { taskNotificationPath } from '../../shared/task-notifications.ts'
import type { TaskNotification } from '../../shared/task-notifications.ts'
import { dateTime } from '../components/ui.tsx'

const icons = { action: Clock, failed: CircleAlert, completed: CircleCheck }
const foreground = () => document.visibilityState === 'visible' && document.hasFocus()

function NoticeLink({ notice, open, showTime = false }: { notice: TaskNotification; open: () => void; showTime?: boolean }) {
  const Icon = icons[notice.kind]
  return <a href={taskNotificationPath(notice).slice(1)} className={`task-notice task-notice--${notice.kind}`} onClick={open}>
    <Icon size={17} aria-hidden="true" />
    <span><strong>{notice.label}</strong><span>{notice.title}</span>
      {(notice.stage || notice.detail) && <small>{[notice.stage, notice.detail].filter(Boolean).join(' · ')}</small>}
    </span>
    {showTime && <time dateTime={notice.at}>{dateTime(notice.at)}</time>}
  </a>
}

export function TaskNotifications({ dataDirectory }: { dataDirectory: string }) {
  const readKey = `front-day-task-notices-read:${dataDirectory}`
  const [readThrough, setReadThrough] = useState(() => {
    try { return Number(localStorage.getItem(readKey)) || 0 } catch { return 0 }
  })
  const [notices, setNotices] = useState<TaskNotification[]>([])
  const [toasts, setToasts] = useState<TaskNotification[]>([])
  const details = useRef<HTMLDetailsElement>(null)

  useEffect(() => {
    const closeOnOutsideClick = (event: MouseEvent) => {
      const panel = details.current
      if (panel?.open && !event.composedPath().includes(panel)) panel.open = false
    }
    document.addEventListener('click', closeOnOutsideClick, true)
    return () => document.removeEventListener('click', closeOnOutsideClick, true)
  }, [])

  useEffect(() => {
    const id = crypto.randomUUID()
    const url = `/api/task-notifications/${id}`
    const stream = new EventSource(`/api/task-notifications/events?client=${id}`)
    let disposed = false
    let revision = 0
    let available = new Set<number>()
    const report = (active: boolean, delivered?: number) => fetch(url, { method: 'POST', keepalive: true,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision: ++revision, active, delivered }) })
    const presence = () => { if (stream.readyState === EventSource.OPEN) void report(foreground()).catch(() => {}) }
    const leave = () => navigator.sendBeacon(url, new Blob([JSON.stringify({ revision: ++revision, active: false })], { type: 'application/json' }))
    stream.addEventListener('open', presence)
    stream.addEventListener('notices', event => {
      const next = JSON.parse(event.data) as TaskNotification[]
      available = new Set(next.map(item => item.id))
      setNotices(next)
      setToasts(current => current.filter(item => available.has(item.id)))
    })
    stream.addEventListener('delivery', event => {
      if (!foreground()) return
      const notice = JSON.parse(event.data) as TaskNotification
      void report(true, notice.id).then(response => response.ok && response.json()).then(result => {
        if (disposed || !result?.accepted || !available.has(notice.id)) return
        setToasts(current => [notice, ...current.filter(item => item.id !== notice.id)].slice(0, 3))
      }).catch(() => {})
    })
    const timer = window.setInterval(() => { if (foreground()) presence() }, 5000)
    window.addEventListener('focus', presence)
    window.addEventListener('blur', presence)
    window.addEventListener('pageshow', presence)
    window.addEventListener('pagehide', leave)
    document.addEventListener('visibilitychange', presence)
    return () => {
      disposed = true
      stream.close()
      window.clearInterval(timer)
      window.removeEventListener('focus', presence)
      window.removeEventListener('blur', presence)
      window.removeEventListener('pageshow', presence)
      window.removeEventListener('pagehide', leave)
      document.removeEventListener('visibilitychange', presence)
    }
  }, [])

  useEffect(() => {
    const sync = (event: StorageEvent) => { if (event.key === readKey) setReadThrough(Number(event.newValue) || 0) }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [readKey])

  useEffect(() => {
    if (!toasts.length) return
    const timer = window.setTimeout(() => setToasts([]), 8000)
    return () => window.clearTimeout(timer)
  }, [toasts])

  function markRead() {
    const next = notices[0]?.id ?? 0
    if (next <= readThrough) return
    setReadThrough(next)
    try { localStorage.setItem(readKey, String(next)) } catch { /* local storage unavailable */ }
  }

  const actionNotices = notices.filter(item => item.kind === 'action')
  const recentNotices = notices.filter(item => item.kind !== 'action')
  const count = actionNotices.length + recentNotices.filter(item => item.id > readThrough).length
  const countOverflow = count > 99
  return <div className="task-notifications">
    <details ref={details} onToggle={event => { if (event.currentTarget.open) markRead() }} onKeyDown={event => {
      if (event.key === 'Escape') { event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus() }
    }}>
      <summary aria-label={count ? `任务通知，${count} 条待处理或未读` : '任务通知'} title="任务通知">
        <Bell size={18} aria-hidden="true" />
        {count > 0 && <span className={`task-notice-badge${countOverflow ? ' task-notice-badge--overflow' : ''}`} aria-hidden="true">
          {countOverflow ? '99+' : count}
        </span>}
      </summary>
      <div className="task-notice-list">
        <h2>任务通知</h2>
        {!notices.length && <p className="caption">暂无任务通知</p>}
        {[...actionNotices, ...recentNotices].map(notice => <NoticeLink key={notice.id} notice={notice} showTime
          open={() => { markRead(); if (details.current) details.current.open = false }} />)}
      </div>
    </details>
    <div className="task-notice-toasts" aria-live="polite">
      {toasts.map(notice => <div className="task-notice-toast" key={notice.id}>
        <NoticeLink notice={notice} open={() => { markRead(); setToasts(current => current.filter(item => item.id !== notice.id)) }} />
        <button type="button" aria-label="收起任务提醒" onClick={() => setToasts(current => current.filter(item => item.id !== notice.id))}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>)}
    </div>
  </div>
}
