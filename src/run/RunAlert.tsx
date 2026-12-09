import { useEffect, useRef, useState } from 'react'
import { CircleAlert, TriangleAlert } from 'lucide-react'
import type { RunAlert } from './run-alert.ts'

// 两份文字之间留出的间隔，需与 .run-exec-alert-copy 的 padding-inline-end 保持一致。
const copyGap = 48

// 文字超出可用宽度时循环滚动：复制一份实现无缝衔接，悬停暂停，尊重减少动效偏好。
function ScrollText({ text }: { text: string }) {
  const viewport = useRef<HTMLDivElement>(null)
  const label = useRef<HTMLSpanElement>(null)
  const [looping, setLooping] = useState(false)

  useEffect(() => {
    const element = viewport.current
    const content = label.current
    if (!element || !content) return
    const measure = () => {
      const width = content.scrollWidth
      const room = element.clientWidth
      const overflow = width > room + 4
      setLooping(overflow)
      if (!overflow) return
      // 约 40 像素/秒的阅读速度，过快或过长的文字仍限制在可接受范围内。
      element.style.setProperty('--alert-duration', `${Math.min(36, Math.max(8, Math.round((width + copyGap) / 40)))}s`)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    observer.observe(content)
    return () => observer.disconnect()
  }, [text])

  return <div className={`run-exec-alert-scroll${looping ? ' is-looping' : ''}`} ref={viewport}>
    <span className={`run-exec-alert-track${looping ? ' is-looping' : ''}`}>
      <span className="run-exec-alert-copy"><span className="run-exec-alert-label" ref={label}>{text}</span></span>
      {looping && <span className="run-exec-alert-copy" aria-hidden="true"><span className="run-exec-alert-label">{text}</span></span>}
    </span>
  </div>
}

const tones = { error: CircleAlert, warning: TriangleAlert }

export function RunAlertBanner({ alert }: { alert?: RunAlert }) {
  if (!alert || alert.kind === 'info') return null
  const Icon = tones[alert.kind]
  return <div className={`run-exec-alert run-exec-alert--${alert.kind}`} aria-label={alert.label} role={alert.kind === 'error' ? 'alert' : 'status'} title={alert.text}>
    <Icon size={14} aria-hidden="true" />
    <strong>{alert.label}</strong>
    <ScrollText text={alert.text} />
  </div>
}
