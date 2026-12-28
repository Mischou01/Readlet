import { describe, expect, it } from 'vitest'
import type { BookEntry, ReadingStatus, Session } from '../lib/types'
import { book, session } from '../test/fixtures'
import type { LibraryBook } from './model'
import { suggestBooks, type SuggestionOptions } from './suggest'

const DAY = 86_400_000
const NOW = new Date(2026, 11, 28, 12).getTime()
const ago = (days: number) => NOW - days * DAY
const ON = { on: true, declined: {} }

function a(fp: string, status: ReadingStatus | null, days: number, entry: Partial<BookEntry> = {}) {
  const at = ago(days)
  return book(
    { fingerprint: fp, title: fp, addedAt: ago(400), ...entry },
    {
      status: status && { value: status, updatedAt: at },
      progress:
        status === 'reading' || status === 'setAside'
          ? { cfi: 'epubcfi(/6/2)', fraction: 0.3, updatedAt: at }
          : null,
      readings: status === 'finished' ? [{ id: 'first', finished: true, finishedAt: at }] : [],
    },
  )
}
const inSeries = (seriesIndex: number) => ({ series: 'Earthsea', seriesIndex })
const kinds = (
  books: LibraryBook[],
  options: SuggestionOptions,
  now: number,
  sessions: Session[] = [],
) => suggestBooks(books, sessions, options, now).map((s) => `${s.kind}:${s.book.fingerprint}`)

describe('suggestBooks', () => {
  it('shows only the book being read', () => {
    const books = [a('now', 'reading', 2), a('old', 'reading', 200), a('new', null, 0)]
    expect(kinds(books, ON, NOW)).toEqual(['current:now'])
    expect(kinds(books, { ...ON, on: false }, NOW)).toEqual(['current:now'])
  })

  it('shows a book just looked into when the one read before it is from long ago', () => {
    const books = [a('old', 'reading', 200), a('new', 'reading', 0)]
    const sessions = [session(new Date(ago(200)), 30, { book: 'old' })]
    expect(kinds(books, ON, NOW, sessions)).toEqual(['current:new'])
  })

  it('orders the rest: the series, one to get back to, then the newest', () => {
    const books = [
      a('new', null, 0, { addedAt: ago(1) }),
      a('stale', 'reading', 200),
      a('e4', null, 0, inSeries(4)),
      a('e3', null, 0, inSeries(3)),
      a('e2', 'finished', 4, inSeries(2)),
    ]
    expect(kinds(books, ON, NOW)).toEqual(['series:e3', 'stale:stale', 'new:new'])
  })

  it('forgets about a series finished long ago', () => {
    const books = [a('e3', null, 0, inSeries(3)), a('e2', 'finished', 90, inSeries(2))]
    expect(kinds(books, ON, NOW)).toEqual(['new:e3'])
  })

  it('leaves a book alone for a while once it was turned down or set aside', () => {
    const books = [a('one', null, 0), a('two', 'setAside', 10), a('three', 'setAside', 120)]
    expect(kinds(books, ON, NOW)).toEqual(['new:one', 'setAside:three'])
    expect(kinds(books, { on: true, declined: { one: ago(5) } }, NOW)).toEqual(['setAside:three'])
    expect(kinds(books, { on: true, declined: { one: ago(100) } }, NOW)).toContain('new:one')
  })

  it('offers books finished long ago again, the longest ago first', () => {
    const books = [a('x', 'finished', 200), a('y', 'finished', 400), a('z', 'finished', 30)]
    expect(kinds(books, ON, NOW)).toEqual(['again:y', 'again:x'])
  })

  it('suggests nothing when it is off, and never a locked book', () => {
    expect(kinds([a('stale', 'reading', 200)], { ...ON, on: false }, NOW)).toEqual([])
    expect(kinds([a('drm', null, 0, { drm: true })], ON, NOW)).toEqual([])
  })
})
