export type Point = { x: number; y: number }

export const dotRadius = 1.55
const dotSpacing = 2 * dotRadius + .7
const approachDistance = dotSpacing + 1.5
const turnPerMs = Math.PI / 200
const radialSpeed = .035
const screenSpeed = .036
const minimumSpacing = 2 * dotRadius + .35
const pairs = [[0, 1], [0, 2], [1, 2]] as const
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

function separateDots(points: Point[]) {
  for (let pass = 0; pass < 8; pass++) {
    let moved = false
    for (const [i, j] of pairs) {
      const a = points[i]
      const b = points[j]
      const dx = b.x - a.x
      const dy = b.y - a.y
      const distance = Math.hypot(dx, dy)
      if (distance >= dotSpacing - .001) continue
      const shift = (dotSpacing - distance) / 2
      const x = distance ? shift * dx / distance : shift
      const y = distance ? shift * dy / distance : 0
      a.x = clamp(a.x - x, 2, 22)
      a.y = clamp(a.y - y, 2, 16)
      b.x = clamp(b.x + x, 2, 22)
      b.y = clamp(b.y + y, 2, 16)
      moved = true
    }
    if (!moved) break
  }
}

function moveDots(previous: Point[], target: Point[], elapsed: number) {
  // Apply the movement limit after all pair and viewport corrections.
  const deltas = target.map(({ x, y }, index) => ({ x: x - previous[index].x, y: y - previous[index].y }))
  const longest = Math.max(...deltas.map(({ x, y }) => Math.hypot(x, y)))
  let progress = longest ? Math.min(1, screenSpeed * elapsed / longest) : 1

  // Stop at the first contact along the step, including between rendered positions.
  for (const [i, j] of pairs) {
    const x = previous[j].x - previous[i].x
    const y = previous[j].y - previous[i].y
    const dx = deltas[j].x - deltas[i].x
    const dy = deltas[j].y - deltas[i].y
    const closing = -(x * dx + y * dy)
    if (closing <= 0) continue
    const lengthSquared = dx * dx + dy * dy
    const nearest = Math.min(progress, closing / lengthSquared)
    if (Math.hypot(x + nearest * dx, y + nearest * dy) >= minimumSpacing) continue
    const clearance = Math.max(0, x * x + y * y - minimumSpacing ** 2)
    const discriminant = Math.max(0, closing ** 2 - lengthSquared * clearance)
    progress = Math.min(progress, clearance / (closing + Math.sqrt(discriminant)))
  }

  return previous.map(({ x, y }, index) => ({
    x: x + deltas[index].x * progress,
    y: y + deltas[index].y * progress,
  }))
}

export function createDotDisplay() {
  let previous: Point[] | undefined
  const activePairs = new Set<typeof pairs[number]>()

  return (points: Point[], elapsed: number) => {
    // A dropped frame gets no extra catch-up distance in the icon.
    const stepMs = Math.min(elapsed, 20)
    if (previous) {
      for (const pair of pairs) {
        const [i, j] = pair
        const a = points[i]
        const b = points[j]
        const dx = b.x - a.x
        const dy = b.y - a.y
        const distance = Math.hypot(dx, dy)
        if (distance >= approachDistance && !activePairs.has(pair)) continue
        // Continue from the displayed angle so a raw position swap visibly rotates through the gap.
        const oldX = previous[j].x - previous[i].x
        const oldY = previous[j].y - previous[i].y
        const angle = Math.atan2(oldY, oldX)
        const targetAngle = distance > .1 ? Math.atan2(dy, dx) : angle
        const delta = targetAngle - angle
        const turn = Math.atan2(Math.sin(delta), Math.cos(delta))
        const maxTurn = turnPerMs * stepMs
        const currentAngle = angle + clamp(turn, -maxTurn, maxTurn)
        const oldDistance = Math.hypot(oldX, oldY)
        const maxTravel = radialSpeed * stepMs
        const span = Math.max(dotSpacing, clamp(distance, oldDistance - maxTravel, oldDistance + maxTravel))
        const cos = Math.cos(currentAngle)
        const sin = Math.sin(currentAngle)
        const halfSpan = Math.min(span / 2, 10 / Math.abs(cos), 7 / Math.abs(sin))
        const offsetX = cos * halfSpan
        const offsetY = sin * halfSpan
        const centerX = clamp((a.x + b.x) / 2, 2 + Math.abs(offsetX), 22 - Math.abs(offsetX))
        const centerY = clamp((a.y + b.y) / 2, 2 + Math.abs(offsetY), 16 - Math.abs(offsetY))
        points[i] = { x: centerX - offsetX, y: centerY - offsetY }
        points[j] = { x: centerX + offsetX, y: centerY + offsetY }
        if (distance >= approachDistance && Math.abs(turn) <= maxTurn && Math.abs(span - distance) < .001) activePairs.delete(pair)
        else activePairs.add(pair)
      }
    }

    // Keep all three dots apart when a third body moves into the same region.
    separateDots(points)
    previous = previous ? moveDots(previous, points, stepMs) : points
    return previous
  }
}
