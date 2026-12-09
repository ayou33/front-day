import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Check, Copy } from 'lucide-react'

export function CopyButton({ text, label, children, className = 'button', title, disabled, pendingLabel,
  iconSize = 15, iconAfter, onStart, onError }: {
  text: string | (() => Promise<string>)
  label: string
  children?: ReactNode
  className?: string
  title?: string
  disabled?: boolean
  pendingLabel?: string
  iconSize?: number
  iconAfter?: boolean
  onStart?: () => void
  onError: (error: unknown, text?: string) => void
}) {
  const [pending, setPending] = useState(false)
  const [copiedText, setCopiedText] = useState<string | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const mounted = useRef(true)
  const copied = copiedText !== null && (typeof text !== 'string' || text === copiedText)
  const Icon = copied ? Check : Copy
  const content = (pending && pendingLabel) || children || label

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      window.clearTimeout(timer.current)
    }
  }, [])

  async function copy() {
    setPending(true)
    onStart?.()
    let value: string | undefined
    try {
      value = typeof text === 'string' ? text : await text()
      if (!mounted.current) return
      await navigator.clipboard.writeText(value)
      if (!mounted.current) return
      window.clearTimeout(timer.current)
      setCopiedText(value)
      timer.current = window.setTimeout(() => setCopiedText(null), 3000)
    } catch (error) {
      if (!mounted.current) return
      window.clearTimeout(timer.current)
      setCopiedText(null)
      onError(error, value)
    } finally {
      if (mounted.current) setPending(false)
    }
  }

  return <>
    <button type="button" className={className} title={title} aria-label={label} aria-busy={pending}
      disabled={disabled || pending} onClick={() => void copy()}>
      {iconAfter && content}<Icon size={iconSize} aria-hidden="true" />{!iconAfter && content}
    </button>
    <span className="copy-feedback" role="status">{copied ? '已复制' : ''}</span>
  </>
}
