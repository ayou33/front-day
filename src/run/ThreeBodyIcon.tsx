import { useEffect, useRef } from 'react'
import { createDotDisplay, dotRadius } from './three-body-display.ts'
import type { Point } from './three-body-display.ts'
import { advanceOrbit, createOrbit, initialBodies, isolatedPair, orbitStep } from './three-body-orbit.ts'
import type { Orbit } from './three-body-orbit.ts'

const fadeMs = 160
const pairTimeoutMs = 8_000

export function ThreeBodyIcon({ showTrails = false }: { showTrails?: boolean }) {
  const icon = useRef<SVGSVGElement>(null)

  useEffect(() => {
    const svg = icon.current
    if (!svg) return
    const { style } = svg
    const dots = svg.querySelectorAll('circle')
    const paths = svg.querySelectorAll('polyline')
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const trails = showTrails ? initialBodies.map((): Point[] => []) : undefined
    let orbit: Orbit = { bodies: initialBodies, gravity: 1 }
    let transition: { elapsed: number; switched: boolean } | undefined
    let closePair: number | undefined
    let closePairMs = 0
    let scale = 7.5
    let lastTime: number | undefined
    let lastTrailTime = -Infinity
    let remaining = 0
    let frame = 0
    let projectDots = createDotDisplay()

    function draw(elapsed: number, sampleTrail = false) {
      const { bodies } = orbit
      const fit = Math.min(7.5, ...bodies.map(({ x, y }) => Math.min(10 / Math.abs(x), 7 / Math.abs(y))))
      scale = Math.min(fit, scale + .08)
      const points = projectDots(bodies.map(({ x, y }) => ({ x: 12 + x * scale, y: 9 + y * scale })), elapsed)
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

    function startOrbit() {
      orbit = createOrbit()
      closePair = undefined
      closePairMs = 0
      scale = 7.5
      remaining = 0
      trails?.forEach(trail => { trail.length = 0 })
    }

    function tick(time: number) {
      const elapsed = lastTime === undefined ? 0 : Math.min(time - lastTime, 50)
      lastTime = time
      remaining += elapsed / 1000 * 1.8
      while (remaining >= orbitStep) {
        advanceOrbit(orbit)
        remaining -= orbitStep
      }
      if (transition) {
        transition.elapsed += elapsed
        if (!transition.switched && transition.elapsed >= fadeMs) {
          startOrbit()
          transition.elapsed = fadeMs
          transition.switched = true
        }
        style.opacity = String(Math.min(1, Math.abs(1 - transition.elapsed / fadeMs)))
        if (transition.elapsed >= 2 * fadeMs) transition = undefined
      } else {
        const pair = isolatedPair(orbit.bodies)
        closePairMs = pair !== undefined && pair === closePair ? closePairMs + elapsed : 0
        closePair = pair
        if (closePairMs >= pairTimeoutMs || orbit.bodies.some(({ x, y }) => Math.hypot(x, y) > 4)) {
          transition = { elapsed: 0, switched: false }
        }
      }
      const sampleTrail = showTrails && time - lastTrailTime >= 30
      if (sampleTrail) lastTrailTime = time
      draw(elapsed, sampleTrail)
      frame = requestAnimationFrame(tick)
    }

    function updateMotion() {
      cancelAnimationFrame(frame)
      lastTime = undefined
      transition = undefined
      projectDots = createDotDisplay()
      style.opacity = ''
      if (motion.matches) {
        orbit = { bodies: initialBodies, gravity: 1 }
        trails?.forEach(trail => { trail.length = 0 })
        scale = 7.5
        draw(0)
      } else {
        startOrbit()
        frame = requestAnimationFrame(tick)
      }
    }

    updateMotion()
    motion.addEventListener('change', updateMotion)
    return () => {
      cancelAnimationFrame(frame)
      motion.removeEventListener('change', updateMotion)
      style.opacity = ''
    }
  }, [showTrails])

  return <svg ref={icon} className="three-body-icon" viewBox="0 0 24 18" width="24" height="18" aria-hidden="true">
    {showTrails && <g fill="none" strokeWidth=".65" strokeLinecap="round" strokeLinejoin="round" strokeOpacity=".4">
      {initialBodies.map(({ color }) => <polyline key={color} stroke={color} />)}
    </g>}
    {initialBodies.map(({ x, y, color }) => <circle key={color} r={dotRadius} fill={color} cx={12 + x * 7.5} cy={9 + y * 7.5} />)}
  </svg>
}
