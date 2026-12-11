import { useEffect, useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'

function positionDropdown(trigger: HTMLButtonElement, dropdown: HTMLDivElement) {
  const bounds = trigger.getBoundingClientRect()
  const gap = 6
  const viewportInset = 8
  const viewport = document.documentElement
  const below = viewport.clientHeight - bounds.bottom - gap - viewportInset
  const above = bounds.top - gap - viewportInset
  const placeAbove = below < 200 && above > below
  dropdown.style.top = placeAbove ? 'auto' : `${Math.max(viewportInset, bounds.bottom + gap)}px`
  dropdown.style.bottom = placeAbove ? `${viewport.clientHeight - bounds.top + gap}px` : 'auto'
  dropdown.style.setProperty('--run-actions-anchor', `${bounds.right}px`)
  dropdown.style.maxHeight = `${Math.max(0, placeAbove ? above : below)}px`
}

export function RunMoreActions({ children }: { children: ReactNode }) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const dropdown = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open || !trigger.current || !dropdown.current) return
    const button = trigger.current
    const panel = dropdown.current
    const update = () => positionDropdown(button, panel)
    const observer = new ResizeObserver(update)
    observer.observe(button.closest('.panel-header') ?? button)
    if (button.parentElement) observer.observe(button.parentElement)
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [open])

  return <>
    <button ref={trigger} type="button" className="button compact run-more-actions-trigger" popoverTarget={id} aria-expanded={open}>
      更多操作<ChevronDown size={14} aria-hidden="true" />
    </button>
    <div ref={dropdown} id={id} className="run-more-actions" popover="auto" role="group" aria-label="更多操作"
      onBeforeToggle={event => {
        if (event.newState === 'open' && trigger.current) positionDropdown(trigger.current, event.currentTarget)
      }} onToggle={event => setOpen(event.newState === 'open')}>
      {children}
    </div>
  </>
}
