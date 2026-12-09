import { useEffect, useRef } from 'react'

const ribbonSamples = 32

export function RunBorderRibbon() {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const element = canvas.current
    const panel = element?.parentElement
    const context = element?.getContext('2d')
    if (!element || !panel || !context) return
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0
    let startedAt = performance.now()

    function resize() {
      if (!element || !panel || !context) return
      cancelAnimationFrame(frame)
      const area = element.getBoundingClientRect()
      const box = panel.getBoundingClientRect()
      const style = getComputedStyle(panel)
      const inset = parseFloat(style.borderLeftWidth) / 2
      const width = box.width - inset * 2
      const height = box.height - inset * 2
      if (width < 2 || height < 2) return
      const radius = Math.max(0, Math.min(width / 2, height / 2, parseFloat(style.borderTopLeftRadius) - inset))
      const path = new Path2D()
      path.roundRect(box.left - area.left + inset, box.top - area.top + inset, width, height, radius)
      const perimeter = 2 * (width + height) - (8 - 2 * Math.PI) * radius
      const length = Math.min(perimeter * 0.17, 240)
      const step = length / ribbonSamples
      const dash = step + 0.8
      const scale = Math.min(window.devicePixelRatio || 1, 2)
      const pixelWidth = Math.ceil(area.width * scale)
      const pixelHeight = Math.ceil(area.height * scale)
      element.width = pixelWidth
      element.height = pixelHeight
      context.setTransform(scale, 0, 0, scale, 0, 0)
      context.lineCap = 'round'
      context.setLineDash([dash, perimeter - dash])

      function draw(now: number) {
        if (!context) return
        const elapsed = motion.matches ? 0 : Math.max(0, now - startedAt)
        const start = motion.matches ? Math.max(0, (width - 2 * radius - length) / 2) : perimeter * (elapsed / 4_800 % 1)
        const hue = 183 + 360 * (elapsed / 16_000 % 1)
        context.clearRect(0, 0, pixelWidth / scale, pixelHeight / scale)
        // A full-perimeter dash pattern carries each colored segment across the closing seam.
        for (let index = 0; index < ribbonSamples; index++) {
          const progress = (index + 0.5) / ribbonSamples
          const center = Math.sin(Math.PI * progress)
          context.lineDashOffset = -(start + index * step) % perimeter
          context.lineWidth = 0.6 + 2.7 * center ** 1.15
          context.strokeStyle = `hsl(${hue + 87 * progress} 93% ${60 + 7 * center}% / ${center ** 0.65})`
          context.stroke(path)
        }
        if (!motion.matches) frame = requestAnimationFrame(draw)
      }
      draw(performance.now())
    }

    const observer = new ResizeObserver(resize)
    observer.observe(panel)
    const changeMotion = () => { startedAt = performance.now(); resize() }
    motion.addEventListener('change', changeMotion)
    resize()
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      motion.removeEventListener('change', changeMotion)
    }
  }, [])
  return <canvas className="run-border-ribbon" aria-hidden="true" ref={canvas} />
}
