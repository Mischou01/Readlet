import { describe, expect, it } from 'vitest'
import { SessionTracker, updatedReadingSpeed } from './sessionTracker'

/** Reads `pages` pages of 200 words, 30 seconds each; `settles`: a tap reports the page first. */
function read(pages: number, settles: boolean) {
  const tracker = new SessionTracker('fp-1', () => 's1')
  let at = 0
  tracker.relocated(at, 0.1, 200, false)
  for (let page = 1; page <= pages; page++) {
    for (let i = 0; i < 6; i++) tracker.tick((at += 5_000), true)
    if (settles) tracker.relocated(at, 0.1 + (page - 1) / 100, 200, false)
    tracker.relocated(at + 300, 0.1 + page / 100, 200, true)
  }
  return tracker.finish()
}

describe('SessionTracker', () => {
  it('counts the words of pages that were up long enough', () => {
    expect(read(10, false)).toMatchObject({ activeMs: 300_000, words: 2000 })
  })

  it('counts them too when a tap has the page settle before it turns', () => {
    expect(read(10, true)?.words).toBe(2000)
  })

  it('doesn’t count pages flipped past', () => {
    const tracker = new SessionTracker('fp-1', () => 's1')
    tracker.relocated(0, 0.1, 200, false)
    tracker.relocated(1_000, 0.2, 200, true)
    for (let at = 5_000; at <= 30_000; at += 5_000) tracker.tick(at, true)
    expect(tracker.finish()?.words).toBe(0)
  })
})

describe('updatedReadingSpeed', () => {
  it('moves towards the pace of a long enough session', () => {
    expect(updatedReadingSpeed(1600, { activeMs: 10 * 60_000 }, 20_000)).toBe(1720)
    expect(updatedReadingSpeed(1600, { activeMs: 4 * 60_000 }, 20_000)).toBe(1600)
  })

  it('stays when nothing was read page by page', () => {
    expect(updatedReadingSpeed(1600, { activeMs: 10 * 60_000 }, 0)).toBe(1600)
  })
})
