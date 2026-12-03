import { useEffect, useRef } from 'react'
import type { RefObject } from 'react'

const ribbonSamples = 32

function ribbonOutline(length: number) {
  const points = Array.from({ length: ribbonSamples + 1 }, (_, index) => {
    const progress = index / ribbonSamples
    return { x: progress * length, halfWidth: (0.6 + 2.7 * Math.sin(Math.PI * progress) ** 1.15) / 2 }
  })
  const outline = new Path2D()
  outline.moveTo(0, -points[0].halfWidth)
  for (const { x, halfWidth } of points) outline.lineTo(x, -halfWidth)
  for (const { x, halfWidth } of points.reverse()) outline.lineTo(x, halfWidth)
  outline.closePath()
  return outline
}

function pigment(progress: number, [start, middle, end]: [number, number, number]) {
  const center = Math.sin(Math.PI * progress)
  const hue = progress < 0.5 ? start + (middle - start) * progress * 2 : middle + (end - middle) * (progress * 2 - 1)
  return `hsl(${hue} 93% ${60 + 7 * center}% / ${center ** 0.65})`
}

function drawRibbon(context: CanvasRenderingContext2D, outline: Path2D, start: number, length: number, phase: number) {
  const rotation = phase * 360
  const angle = phase * Math.PI * 2
  const hues: [number, number, number] = [183 + rotation, 225 + rotation + Math.sin(angle) * 7, 270 + rotation + Math.sin(angle * 2) * 5]
  context.save()
  context.translate(start, 0)
  const brush = context.createLinearGradient(0, 0, length, 0)
  for (let index = 0; index <= ribbonSamples; index++) {
    const progress = index / ribbonSamples
    brush.addColorStop(progress, pigment(progress, hues))
  }
  context.fillStyle = brush
  context.fill(outline)
  context.restore()
}

export function RunBorderRibbon({ panelRef }: { panelRef: RefObject<HTMLElement | null> }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const element = canvas.current
    const panel = panelRef.current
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
      const radius = Math.max(1, Math.min(width / 2, height / 2, parseFloat(style.borderBottomLeftRadius) - inset))
      const edgeWidth = width - radius * 2
      if (edgeWidth < 2) return
      const perimeter = 2 * (width + height) - (8 - 2 * Math.PI) * radius
      const length = Math.min(perimeter * 0.16, edgeWidth * 0.75, 400)
      const outline = ribbonOutline(length)
      const x = box.left - area.left + inset + radius
      const y = box.bottom - area.top - inset
      const scale = Math.min(window.devicePixelRatio || 1, 2)
      element.width = Math.ceil(area.width * scale)
      element.height = Math.ceil(area.height * scale)
      context.setTransform(scale, 0, 0, scale, x * scale, y * scale)
      context.beginPath()
      context.rect(0, -y, edgeWidth, area.height)
      context.clip()
      const fade = Math.min(52, edgeWidth * 0.12) / edgeWidth
      const edgeFade = context.createLinearGradient(0, 0, edgeWidth, 0)
      edgeFade.addColorStop(0, 'transparent')
      edgeFade.addColorStop(fade * 0.25, '#0002')
      edgeFade.addColorStop(fade * 0.75, '#000d')
      edgeFade.addColorStop(fade, '#000')
      edgeFade.addColorStop(1 - fade, '#000')
      edgeFade.addColorStop(1 - fade * 0.75, '#000d')
      edgeFade.addColorStop(1 - fade * 0.25, '#0002')
      edgeFade.addColorStop(1, 'transparent')
      function draw(now: number) {
        if (!context) return
        const elapsed = motion.matches ? 0 : now - startedAt
        const progress = elapsed / 3_000 % 1
        const start = motion.matches ? (edgeWidth - length) / 2 : edgeWidth * progress
        const phase = elapsed / 16_000 % 1
        context.clearRect(-x, -y, area.width, area.height)
        drawRibbon(context, outline, start, length, phase)
        if (start + length > edgeWidth) drawRibbon(context, outline, start - edgeWidth, length, phase)
        context.save()
        context.globalCompositeOperation = 'destination-in'
        context.fillStyle = edgeFade
        context.fillRect(0, -y, edgeWidth, area.height)
        context.restore()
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
  }, [panelRef])
  return <canvas className="run-border-ribbon" aria-hidden="true" ref={canvas} />
}
