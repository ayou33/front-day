export const initialBodies = [
  { x: -1.05, y: -.22, vx: -.132, vy: -.033, color: '#4285F4' },
  { x: .72, y: -.71, vx: .36, vy: .767, color: '#EA4335' },
  { x: .33, y: .93, vx: -.228, vy: -.734, color: '#FBBC05' },
]

export type Orbit = { bodies: typeof initialBodies; gravity: number }
export const orbitStep = 1 / 150
const softeningSquared = .11 ** 2

export function advanceOrbit({ bodies, gravity }: Orbit) {
  function kick() {
    for (let i = 0; i < bodies.length; i++) {
      const a = bodies[i]
      for (let j = i + 1; j < bodies.length; j++) {
        const b = bodies[j]
        const dx = b.x - a.x
        const dy = b.y - a.y
        const force = (gravity * orbitStep / 2) / (dx * dx + dy * dy + softeningSquared) ** 1.5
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
    body.x += body.vx * orbitStep
    body.y += body.vy * orbitStep
  }
  kick()
}

function pairDistances([a, b, c]: Orbit['bodies']) {
  return [Math.hypot(a.x - b.x, a.y - b.y), Math.hypot(a.x - c.x, a.y - c.y), Math.hypot(b.x - c.x, b.y - c.y)]
}

export function isolatedPair(bodies: Orbit['bodies']) {
  const distances = pairDistances(bodies)
  const shortest = Math.min(...distances)
  const pair = distances.indexOf(shortest)
  return distances.every((distance, index) => index === pair || shortest * 2 < distance) ? pair : undefined
}

function livelyOpening(orbit: Orbit) {
  const preview = { ...orbit, bodies: orbit.bodies.map(body => ({ ...body })) }
  const nearestPairs = new Set<number>()
  // Sample six simulation seconds, roughly the first three seconds on screen.
  for (let sample = 0; sample < 60; sample++) {
    for (let i = 0; i < 15; i++) advanceOrbit(preview)
    if (preview.bodies.some(({ x, y }) => Math.hypot(x, y) > 2.45)) return false
    const distances = pairDistances(preview.bodies)
    nearestPairs.add(distances.indexOf(Math.min(...distances)))
  }
  return nearestPairs.size >= 2
}

export function createOrbit(random = Math.random): Orbit {
  for (let attempt = 0; attempt < 8; attempt++) {
    const gravity = .9 + random() * .2
    const bodies = initialBodies.map(body => ({ ...body,
      vx: body.vx + (random() - .5) * .3,
      vy: body.vy + (random() - .5) * .3,
    }))
    const meanX = bodies.reduce((sum, body) => sum + body.vx, 0) / bodies.length
    const meanY = bodies.reduce((sum, body) => sum + body.vy, 0) / bodies.length
    for (const body of bodies) {
      body.vx -= meanX
      body.vy -= meanY
    }
    const orbit = { bodies, gravity }
    if (livelyOpening(orbit)) return orbit
  }

  return { bodies: initialBodies.map(body => ({ ...body })), gravity: 1 }
}
