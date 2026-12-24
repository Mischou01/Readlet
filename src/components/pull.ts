// The arithmetic of pulling a page down to refresh it. Pure, covered by pull.test.ts.

/** How far (px, as shown) the page has to be pulled to refresh. */
export const PULL_THRESHOLD = 64
const MAX_PULL = 110
/** A finger that moved less than this hasn't picked a direction yet. */
const SLOP = 6

/** Whether a finger's movement is a pull down, something else (a scroll, a swipe), or neither yet. */
export function isPull(dx: number, dy: number): boolean | null {
  if (Math.hypot(dx, dy) < SLOP) return null
  return dy > Math.abs(dx)
}

/** How far the indicator follows a finger that moved down by `dy`: less and less. */
export function pullDistance(dy: number): number {
  return dy <= 0 ? 0 : MAX_PULL * (1 - Math.exp(-dy / (MAX_PULL * 1.6)))
}
