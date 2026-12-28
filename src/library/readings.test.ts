import { describe, expect, it } from 'vitest'
import type { Reading } from '../lib/types'
import { record } from '../test/fixtures'
import { describeReading, finishedInYear, lastFinishedAt, parseDay } from './readings'

const at = (year: number, month = 6, day = 15) => new Date(year, month - 1, day, 12).getTime()
const read = (overrides: Partial<Reading> = {}): Reading => ({
  id: 'r1',
  finished: true,
  finishedAt: at(2025),
  ...overrides,
})

describe('finishedInYear', () => {
  it('counts each time a book was finished, in its own year', () => {
    const books = [
      record('a', { readings: [read(), read({ id: 'r2', finishedAt: at(2026) })] }),
      record('b', {
        readings: [read({ finishedAt: at(2026, 1, 1) }), read({ id: 'r2', finishedAt: at(2026) })],
      }),
      record('c'),
    ]
    expect(finishedInYear(books, 2025)).toBe(1)
    expect(finishedInYear(books, 2026)).toBe(3)
  })

  it('leaves out deleted, undated and unfinished readings', () => {
    const readings = [
      read({ deleted: true }),
      read({ id: 'r2', finishedAt: null }),
      read({ id: 'r3', finished: false, finishedAt: null, startedAt: at(2025) }),
    ]
    expect(finishedInYear([record('a', { readings })], 2025)).toBe(0)
  })
})

describe('lastFinishedAt', () => {
  it('is the latest finish, or 0', () => {
    expect(lastFinishedAt([read(), read({ finishedAt: at(2024) })])).toBe(at(2025))
    expect(lastFinishedAt([read({ finished: false, finishedAt: null })])).toBe(0)
  })
})

describe('describeReading', () => {
  it('says what is known', () => {
    expect(describeReading(read({ finishedAt: null }))).toBe('Finished, no date')
    expect(describeReading(read())).toMatch(/^Finished .*2025/)
    expect(describeReading(read({ startedAt: at(2025, 5) }))).toMatch(/2025 – .*2025/)
    expect(describeReading(read({ startedAt: at(2025) }))).toMatch(/^Read .*2025/)
    expect(describeReading(read({ finished: false, finishedAt: null }))).toBe('Reading now')
    expect(
      describeReading(read({ finished: false, finishedAt: null, startedAt: Date.now() })),
    ).toBe('Started today')
  })
})

describe('parseDay', () => {
  it('reads a day, a blank and nonsense', () => {
    expect(parseDay('2024-03-09')).toBe(at(2024, 3, 9))
    expect(parseDay(' ')).toBeNull()
    expect(parseDay('2024-02-31')).toBeUndefined()
    expect(parseDay('last May')).toBeUndefined()
    expect(parseDay('0024-03-09')).toBeUndefined()
  })
})
