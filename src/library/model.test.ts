import { describe, expect, it } from 'vitest'
import { book, highlight, session } from '../test/fixtures'
import {
  filterBooks,
  groupBySeries,
  pickCurrentBook,
  placeElsewhere,
  sortBooks,
  statusOf,
} from './model'

const progress = (fraction: number, updatedAt: number) => ({ cfi: 'x', fraction, updatedAt })

describe('statusOf', () => {
  it('prefers the explicit status, then infers from progress', () => {
    expect(statusOf(null)).toBe('toRead')
    expect(
      statusOf({ fingerprint: 'a', progress: progress(0.3, 1), status: null, annotations: [] }),
    ).toBe('reading')
    expect(
      statusOf({
        fingerprint: 'a',
        progress: progress(0.3, 1),
        status: { value: 'finished', updatedAt: 2 },
        annotations: [],
      }),
    ).toBe('finished')
    // Unknown values written by a newer version fall back to inference.
    expect(
      statusOf({
        fingerprint: 'a',
        progress: null,
        status: { value: 'paused', updatedAt: 2 },
        annotations: [],
      }),
    ).toBe('toRead')
  })
})

describe('toLibraryBook', () => {
  it('keeps only live highlights', () => {
    const b = book(
      {},
      {
        annotations: [
          highlight({ id: 'a' }),
          highlight({ id: 'b', deleted: true }),
          { ...highlight({ id: 'c' }), kind: 'bookmark' },
        ],
      },
    )
    expect(b.highlights.map((h) => h.id)).toEqual(['a'])
  })
})

const waves = book(
  { fingerprint: 'w', title: 'The Waves', authors: ['Virginia Woolf'], addedAt: 3 },
  { progress: progress(0.5, 50) },
)
const dune = book(
  { fingerprint: 'd', title: 'Dune', authors: ['Frank Herbert'], addedAt: 2 },
  { progress: progress(0.2, 80) },
)
const emma = book({ fingerprint: 'e', title: 'Emma', authors: ['Jane Austen'], addedAt: 1 })
const locked = book(
  { fingerprint: 'l', title: 'Locked', drm: true },
  { progress: progress(0.1, 999) },
)

describe('sortBooks', () => {
  it('sorts by title ignoring articles, by author surname, by date added and by recent reading', () => {
    expect(sortBooks([waves, dune, emma], 'title').map((b) => b.title)).toEqual([
      'Dune',
      'Emma',
      'The Waves',
    ])
    expect(sortBooks([waves, dune, emma], 'author').map((b) => b.fingerprint)).toEqual([
      'e',
      'd',
      'w',
    ])
    expect(sortBooks([emma, dune, waves], 'added').map((b) => b.fingerprint)).toEqual([
      'w',
      'd',
      'e',
    ])
    expect(sortBooks([emma, waves, dune], 'recent').map((b) => b.fingerprint)).toEqual([
      'd',
      'w',
      'e',
    ])
  })

  it('puts finished books last when sorting by recent reading, most recent first', () => {
    const done = (fingerprint: string, at: number) =>
      book(
        { fingerprint, title: fingerprint },
        { progress: progress(1, at), status: { value: 'finished', updatedAt: at } },
      )
    const books = [done('old', 10), emma, done('new', 900), waves, dune]
    expect(sortBooks(books, 'recent').map((b) => b.fingerprint)).toEqual([
      'd',
      'w',
      'e',
      'new',
      'old',
    ])
    // Other sorts are the reader's explicit choice and stay as they are.
    expect(sortBooks(books, 'title').map((b) => b.fingerprint)).toEqual([
      'd',
      'e',
      'new',
      'old',
      'w',
    ])
  })
})

describe('filterBooks', () => {
  it('filters by tab, shelf and query', () => {
    const books = [waves, dune, emma]
    expect(filterBooks(books, { tab: 'reading', query: '', shelf: null })).toHaveLength(2)
    expect(filterBooks(books, { tab: 'toRead', query: '', shelf: null })).toEqual([emma])
    expect(filterBooks(books, { tab: 'all', query: 'woolf', shelf: null })).toEqual([waves])
    const shelf = { id: 's', name: 'Classics', books: ['e'], updatedAt: 0 }
    expect(filterBooks(books, { tab: 'all', query: '', shelf })).toEqual([emma])
  })
})

describe('pickCurrentBook', () => {
  it('picks the most recently read unfinished book that can be opened', () => {
    expect(pickCurrentBook([waves, dune, emma, locked], [])?.fingerprint).toBe('d')
    expect(pickCurrentBook([emma], [])).toBeNull()
  })

  it('keeps to the book being read when another was only looked into since', () => {
    const at = new Date(2026, 9, 26)
    const read = session(at, 6, { book: 'w' })
    const peek = session(at, 0.5, { book: 'd' })
    expect(pickCurrentBook([waves, dune], [read])?.fingerprint).toBe('w')
    expect(pickCurrentBook([waves, dune], [read, peek])?.fingerprint).toBe('w')
    // Short looks add up.
    expect(pickCurrentBook([waves, dune], [read, peek, peek])?.fingerprint).toBe('d')
  })
})

describe('series', () => {
  const inSeries = (fingerprint: string, series: string | null, seriesIndex: number | null) =>
    book({ fingerprint, title: `Book ${fingerprint}`, series, seriesIndex })

  it('sorts by series and position, with books in no series last', () => {
    const books = [
      inSeries('x', null, null),
      inSeries('b2', 'The Expanse', 2),
      inSeries('a1', 'Dune', 1),
      inSeries('b1', 'the  expanse', 1),
      inSeries('bq', 'The Expanse', null),
      inSeries('a3', 'Dune', 3),
    ]
    const sorted = sortBooks(books, 'series')
    expect(sorted.map((b) => b.fingerprint)).toEqual(['a1', 'a3', 'b1', 'b2', 'bq', 'x'])
    // Spelling differences in the same series still group together, under the first name seen.
    expect(groupBySeries(sorted).map((g) => [g.series, g.books.length])).toEqual([
      ['Dune', 2],
      ['the expanse', 3],
      [null, 1],
    ])
  })
})

describe('placeElsewhere', () => {
  const here = [book({ fingerprint: 'a1', series: 'The Expanse' }), book({ fingerprint: 'x' })]
  const there = [
    book({ fingerprint: 'a2', series: 'the  expanse' }),
    book({ fingerprint: 'w1', series: 'Silo' }),
    book({ fingerprint: 'y' }),
  ]
  const place = (shelf: string[] | null, sort: 'series' | 'title') => {
    const { among, apart } = placeElsewhere(here, there, {
      shelf: shelf && { id: 's', name: 'Shelf', books: shelf, updatedAt: 0 },
      sort,
    })
    return [among.map((b) => b.fingerprint), apart.map((b) => b.fingerprint)]
  }

  it('puts books in a series this device has with it, when sorted by series', () => {
    expect(place(null, 'series')).toEqual([['a2'], ['w1', 'y']])
    expect(place(null, 'title')).toEqual([[], ['a2', 'w1', 'y']])
  })

  it('puts the books on a shelf with the others on it, however they are sorted', () => {
    expect(place(['x', 'y'], 'title')).toEqual([['y'], []])
    expect(place(['x', 'y'], 'series')).toEqual([['y'], []])
  })
})
