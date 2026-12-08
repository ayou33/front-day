import { useEffect, useRef } from 'react'

const initialBodies = [
  { x: -1.05, y: -.22, vx: -.132, vy: -.033, color: '#4285F4' },
  { x: .72, y: -.71, vx: .36, vy: .767, color: '#EA4335' },
  { x: .33, y: .93, vx: -.228, vy: -.734, color: '#FBBC05' },
]

const step = 1 / 150
const softeningSquared = .11 ** 2
const dotRadius = 1.55
const dotSpacing = 2 * dotRadius + .7
type Point = { x: number; y: number }

function separateDots(points: Point[]) {
  // Resolve close approaches in screen space, leaving the simulated orbit intact.
  for (let pass = 0; pass < 8; pass++) {
    let moved = false
    for (let i = 0; i < points.length; i++) {
      for (let j = i + 1; j < points.length; j++) {
        const a = points[i]
        const b = points[j]
        const dx = b.x - a.x
        const dy = b.y - a.y
        const distance = Math.hypot(dx, dy)
        if (distance >= dotSpacing) continue
        const shift = (dotSpacing - distance) / 2
        const x = distance ? shift * dx / distance : shift
        const y = distance ? shift * dy / distance : 0
        a.x = Math.min(22, Math.max(2, a.x - x))
        a.y = Math.min(16, Math.max(2, a.y - y))
        b.x = Math.min(22, Math.max(2, b.x + x))
        b.y = Math.min(16, Math.max(2, b.y + y))
        moved = true
      }
    }
    if (!moved) break
  }
}

function advanceBodies(bodies: typeof initialBodies) {
  function kick() {
    for (let i = 0; i < bodies.length; i++) {
      const a = bodies[i]
      for (let j = i + 1; j < bodies.length; j++) {
        const b = bodies[j]
        const dx = b.x - a.x
        const dy = b.y - a.y
        const force = (step / 2) / (dx * dx + dy * dy + softeningSquared) ** 1.5
        a.vx += dx * force
        a.vy += dy * force
        b.vx -= dx * force
        b.vy -= dy * force
      }
    }
  }

  // Fixed-step leapfrog integration limits drift during close encounters.
  kick()
  for (const body of bodies) {
    body.x += body.vx * step
    body.y += body.vy * step
  }
  kick()
}

export function ThreeBodyIcon({ showTrails = false }: { showTrails?: boolean }) {
  const icon = useRef<SVGSVGElement>(null)

  useEffect(() => {
    const svg = icon.current
    if (!svg) return
    const dots = svg.querySelectorAll('circle')
    const paths = svg.querySelectorAll('polyline')
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const trails = showTrails ? initialBodies.map((): Point[] => []) : undefined
    let bodies = initialBodies.map(body => ({ ...body }))
    let scale = 7.5
    let lastTime: number | undefined
    let lastTrailTime = -Infinity
    let remaining = 0
    let frame = 0

    function draw(sampleTrail = false) {
      const fit = Math.min(7.5, ...bodies.map(({ x, y }) => Math.min(10 / Math.abs(x), 7 / Math.abs(y))))
      scale = Math.min(fit, scale + .08)
      const points = bodies.map(({ x, y }) => ({ x: 12 + x * scale, y: 9 + y * scale }))
      separateDots(points)
      points.forEach((point, index) => {
        dots[index].setAttribute('cx', String(point.x))
        dots[index].setAttribute('cy', String(point.y))
        const trail = trails?.[index]
        if (!trail) return
        if (sampleTrail) {
          trail.push(point)
          if (trail.length > 12) trail.shift()
        }
        paths[index].setAttribute('points', trail.map(point =>
          `${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(' '))
      })
    }

    function tick(time: number) {
      if (lastTime !== undefined) remaining += Math.min((time - lastTime) / 1000, .05) * 1.8
      lastTime = time
      while (remaining >= step) {
        advanceBodies(bodies)
        remaining -= step
      }
      // Re-seed when a body escapes, so a long-running icon stays readable.
      if (bodies.some(({ x, y }) => Math.hypot(x, y) > 4)) {
        bodies = initialBodies.map(body => ({ ...body }))
        trails?.forEach(trail => { trail.length = 0 })
      }
      const sampleTrail = showTrails && time - lastTrailTime >= 30
      if (sampleTrail) lastTrailTime = time
      draw(sampleTrail)
      frame = requestAnimationFrame(tick)
    }

    function updateMotion() {
      cancelAnimationFrame(frame)
      lastTime = undefined
      remaining = 0
      if (motion.matches) {
        bodies = initialBodies.map(body => ({ ...body }))
        trails?.forEach(trail => { trail.length = 0 })
        scale = 7.5
        draw()
      } else {
        frame = requestAnimationFrame(tick)
      }
    }

    updateMotion()
    motion.addEventListener('change', updateMotion)
    return () => {
      cancelAnimationFrame(frame)
      motion.removeEventListener('change', updateMotion)
    }
  }, [showTrails])

  return <svg ref={icon} className="three-body-icon" viewBox="0 0 24 18" width="24" height="18" aria-hidden="true">
    {showTrails && <g fill="none" strokeWidth=".65" strokeLinecap="round" strokeLinejoin="round" strokeOpacity=".4">
      {initialBodies.map(({ color }) => <polyline key={color} stroke={color} />)}
    </g>}
    {initialBodies.map(({ x, y, color }) => <circle key={color} r={dotRadius} fill={color} cx={12 + x * 7.5} cy={9 + y * 7.5} />)}
  </svg>
}
