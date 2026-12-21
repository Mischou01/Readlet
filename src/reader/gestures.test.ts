import { describe, expect, it } from 'vitest'
import { swipeOf, WheelTurns } from './gestures'

describe('swipes', () => {
  it('have a direction once they are long and straight enough', () => {
    expect(swipeOf(-80, 10)).toBe('left')
    expect(swipeOf(80, -10)).toBe('right')
    expect(swipeOf(5, -90)).toBe('up')
    expect(swipeOf(5, 90)).toBe('down')
    expect(swipeOf(-20, 3)).toBeNull()
    expect(swipeOf(70, 60)).toBeNull()
  })
})

describe('turning pages with the wheel', () => {
  const middle = { start: false, end: false }
  const end = { start: false, end: true }

  it('turns pages that do not scroll, one at a time', () => {
    const wheel = new WheelTurns()
    expect(wheel.push(100, 0, null)).toBe(1)
    expect(wheel.push(100, 100, null)).toBe(0)
    expect(wheel.push(100, 500, null)).toBe(1)
    expect(wheel.push(-100, 1000, null)).toBe(-1)
  })

  it('stops at the end of a chapter, and goes on with a new movement', () => {
    const wheel = new WheelTurns()
    expect(wheel.push(100, 0, middle)).toBe(0)
    expect(wheel.push(100, 50, end)).toBe(0)
    expect(wheel.push(100, 100, end)).toBe(0)
    expect(wheel.push(100, 400, end)).toBe(1)
  })

  it('does not run on into the chapter after the one it opened', () => {
    const wheel = new WheelTurns()
    const short = { start: true, end: true }
    expect(wheel.push(100, 0, short)).toBe(1)
    for (let at = 50; at < 1000; at += 50) expect(wheel.push(100, at, short)).toBe(0)
    expect(wheel.push(100, 1300, short)).toBe(1)
  })

  it('scrolls back up from the end without turning', () => {
    expect(new WheelTurns().push(-100, 0, end)).toBe(0)
  })
})
