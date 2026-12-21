// When a swipe or the mouse wheel turns the page. Pure, covered by gestures.test.ts.

export type Swipe = 'left' | 'right' | 'up' | 'down'

const SWIPE_PX = 48
/** How much longer than wide (or the reverse) a finger's path must be to have a direction. */
const STRAIGHTNESS = 1.5

/** The direction of a finger's path across the screen; null for a tap or a diagonal. */
export function swipeOf(dx: number, dy: number): Swipe | null {
  const [x, y] = [Math.abs(dx), Math.abs(dy)]
  if (x >= SWIPE_PX && x > y * STRAIGHTNESS) return dx < 0 ? 'left' : 'right'
  if (y >= SWIPE_PX && y > x * STRAIGHTNESS) return dy < 0 ? 'up' : 'down'
  return null
}

/** Whether the content is scrolled all the way to its start and its end. */
export interface Edges {
  start: boolean
  end: boolean
}

/** Wheel distance that turns a page, and the pause before the next turn. */
const WHEEL_THRESHOLD = 60
const WHEEL_COOLDOWN_MS = 450
/** Wheel events further apart than this are separate movements. */
const WHEEL_GAP_MS = 150

/**
 * Turns wheel movement into page turns. Content that scrolls has to be at its edge when the
 * movement starts, so scrolling fast (or a touchpad's momentum) stops at the end of a chapter
 * rather than running into the next.
 */
export class WheelTurns {
  private delta = 0
  private lastAt = -Infinity
  private lockedUntil = -Infinity
  private from: Edges = { start: true, end: true }

  /** `edges` is null for content that doesn't scroll. Returns the turn: forward, back or none. */
  push(delta: number, at: number, edges: Edges | null): 1 | -1 | 0 {
    if (!edges) this.from = { start: true, end: true }
    else if (at - this.lastAt > WHEEL_GAP_MS) this.from = edges
    this.lastAt = at
    if (at < this.lockedUntil) return 0
    if (!(delta > 0 ? this.from.end : this.from.start)) {
      this.delta = 0
      return 0
    }
    this.delta += delta
    if (Math.abs(this.delta) < WHEEL_THRESHOLD) return 0
    const turn = this.delta > 0 ? 1 : -1
    this.delta = 0
    this.lockedUntil = at + WHEEL_COOLDOWN_MS
    this.from = { start: false, end: false }
    return turn
  }
}
