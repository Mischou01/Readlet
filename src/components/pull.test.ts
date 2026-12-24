import { describe, expect, it } from 'vitest'
import { PULL_THRESHOLD, isPull, pullDistance } from './pull'

describe('isPull', () => {
  it('waits for a direction, then only takes movement that is mostly down', () => {
    expect(isPull(1, 3)).toBeNull()
    expect(isPull(3, 20)).toBe(true)
    expect(isPull(20, 12)).toBe(false)
    expect(isPull(0, -20)).toBe(false)
  })
})

describe('pullDistance', () => {
  it('follows the finger with growing resistance', () => {
    expect(pullDistance(-10)).toBe(0)
    expect(pullDistance(40)).toBeLessThan(40)
    expect(pullDistance(80)).toBeLessThan(PULL_THRESHOLD)
    expect(pullDistance(200)).toBeGreaterThan(PULL_THRESHOLD)
    expect(pullDistance(5000)).toBeLessThanOrEqual(110)
  })
})
