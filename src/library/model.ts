// The library as the UI sees it: index entries joined with reading data, plus sorting and
// filtering. Pure functions, covered by model.test.ts.

import { formatList } from '../lib/format'
import { authorSortKey, bookAuthors, bookTitle, matchesQuery, titleSortKey } from '../lib/text'
import {
  READING_STATUSES,
  type Annotation,
  type BookEntry,
  type BookRecord,
  type ElsewhereBook,
  type Reading,
  type ReadingStatus,
  type Session,
  type Shelf,
} from '../lib/types'
import type { LibrarySort, LibraryTab } from '../state/preferences'
import { lastFinishedAt, liveReadings } from './readings'

export interface LibraryBook {
  entry: BookEntry
  record: BookRecord | null
  fingerprint: string
  title: string
  authors: string[]
  status: ReadingStatus
  /** 0–1 */
  fraction: number
  /** When it was last read on any device (0 if never). */
  lastReadAt: number
  /** When the status last changed. */
  statusAt: number
  /** Each time it was read, oldest first. */
  readings: Reading[]
  /** When it was last finished (0 if never, or if that isn't known). */
  finishedAt: number
  highlights: Annotation[]
  /** Only on other devices (named here): there's no file to open on this one. */
  elsewhere?: string[]
}

/** Books past this point count as read to the end. */
export const FINISHED_FRACTION = 0.995

export function statusOf(record: BookRecord | null): ReadingStatus {
  const explicit = READING_STATUSES.find((s) => s === record?.status?.value)
  if (explicit) return explicit
  return (record?.progress?.fraction ?? 0) > 0 ? 'reading' : 'toRead'
}

export function liveAnnotations(record: BookRecord | null, kind: string): Annotation[] {
  return record?.annotations.filter((a) => a.kind === kind && !a.deleted) ?? []
}

export function toLibraryBook(entry: BookEntry, record: BookRecord | null): LibraryBook {
  const readings = liveReadings(record)
  return {
    entry,
    record,
    fingerprint: entry.fingerprint,
    title: bookTitle(entry),
    authors: bookAuthors(entry),
    status: statusOf(record),
    fraction: record?.progress?.fraction ?? 0,
    lastReadAt: record?.progress?.updatedAt ?? 0,
    statusAt: record?.status?.updatedAt ?? 0,
    readings,
    finishedAt: lastFinishedAt(readings),
    highlights: liveAnnotations(record, 'highlight'),
  }
}

export function joinLibrary(
  books: Record<string, BookEntry>,
  records: Record<string, BookRecord>,
): LibraryBook[] {
  return Object.values(books).map((entry) =>
    toLibraryBook(entry, records[entry.fingerprint] ?? null),
  )
}

/** Where a book only other devices have is: "On Pixel 8", "On Pixel 8 and Laptop". */
export function elsewhereLabel(devices: string[]): string {
  return `On ${formatList(devices)}`
}

/** The books only other devices have (those that aren't in `local`), with their reading data. */
export function joinElsewhere(
  elsewhere: Record<string, ElsewhereBook>,
  local: Record<string, BookEntry>,
  records: Record<string, BookRecord>,
): LibraryBook[] {
  return Object.values(elsewhere)
    .filter((book) => !local[book.fingerprint])
    .map(({ devices, ...entry }) => ({
      ...toLibraryBook(entry, records[entry.fingerprint] ?? null),
      elsewhere: devices,
    }))
}

const byTitle = (a: LibraryBook, b: LibraryBook) =>
  titleSortKey(a.title).localeCompare(titleSortKey(b.title))

/** Series books sort by their position when the titles otherwise tie on author. */
const bySeries = (a: LibraryBook, b: LibraryBook) =>
  seriesKey(a.entry.series).localeCompare(seriesKey(b.entry.series)) ||
  (a.entry.seriesIndex ?? Infinity) - (b.entry.seriesIndex ?? Infinity)

/** Books name the same series with different spacing or capitals; this is what they share. */
export function seriesKey(series: string | null): string {
  return titleSortKey((series ?? '').replace(/\s+/g, ' ').trim()).toLocaleLowerCase()
}

/** When it was last read, or marked as being read, say. */
export function lastActiveAt(book: LibraryBook): number {
  return Math.max(book.lastReadAt, book.statusAt)
}

/** Finished books sink below the rest when sorting by recent reading: they're done with. */
const finishedLast = (a: LibraryBook, b: LibraryBook) =>
  Number(a.status === 'finished') - Number(b.status === 'finished')

export function sortBooks(books: LibraryBook[], sort: LibrarySort): LibraryBook[] {
  const sorted = [...books]
  switch (sort) {
    case 'recent':
      return sorted.sort(
        (a, b) =>
          finishedLast(a, b) ||
          lastActiveAt(b) - lastActiveAt(a) ||
          b.entry.addedAt - a.entry.addedAt ||
          byTitle(a, b),
      )
    case 'title':
      return sorted.sort(byTitle)
    case 'author':
      return sorted.sort(
        (a, b) =>
          authorSortKey(a.authors[0]).localeCompare(authorSortKey(b.authors[0])) ||
          bySeries(a, b) ||
          byTitle(a, b),
      )
    case 'series':
      return sorted.sort(
        (a, b) =>
          Number(!a.entry.series) - Number(!b.entry.series) || bySeries(a, b) || byTitle(a, b),
      )
    case 'added':
      return sorted.sort((a, b) => b.entry.addedAt - a.entry.addedAt || byTitle(a, b))
  }
}

export interface SeriesGroup {
  /** The series' name as the first of its books gives it; `null` for books in no series. */
  series: string | null
  /** For linking to the group (`seriesAnchor`). */
  key: string
  books: LibraryBook[]
}

/**
 * Books sorted by series (`sortBooks(…, 'series')`), grouped: one group per series in order, then
 * the books that aren't in one.
 */
export function groupBySeries(sorted: LibraryBook[]): SeriesGroup[] {
  const groups: SeriesGroup[] = []
  for (const book of sorted) {
    const series = book.entry.series?.replace(/\s+/g, ' ').trim() || null
    const key = series ? seriesKey(series) : ''
    const last = groups[groups.length - 1]
    if (last && last.key === key) last.books.push(book)
    else groups.push({ series, key, books: [book] })
  }
  return groups
}

/**
 * Where the other devices' books go in the library: with this device's where they belong together
 * (all of the shelf being shown, or in a series this device has books of when sorted by series),
 * and apart otherwise.
 */
export function placeElsewhere(
  books: LibraryBook[],
  elsewhere: LibraryBook[],
  { shelf, sort }: { shelf: Shelf | null; sort: LibrarySort },
): { among: LibraryBook[]; apart: LibraryBook[] } {
  if (shelf) {
    const onShelf = new Set(shelf.books)
    return { among: elsewhere.filter((b) => onShelf.has(b.fingerprint)), apart: [] }
  }
  if (sort !== 'series') return { among: [], apart: elsewhere }
  const local = new Set(books.map((b) => seriesKey(b.entry.series)))
  local.delete('')
  const among: LibraryBook[] = []
  const apart: LibraryBook[] = []
  for (const book of elsewhere) {
    ;(local.has(seriesKey(book.entry.series)) ? among : apart).push(book)
  }
  return { among, apart }
}

/** The element id of a series' group in the library, for scrolling to it. */
export function seriesAnchor(series: string | null): string {
  return `series-${encodeURIComponent(seriesKey(series)).replace(/%/g, '')}`
}

export interface LibraryFilter {
  tab: LibraryTab
  query: string
  shelf: Shelf | null
}

export function filterBooks(
  books: LibraryBook[],
  { tab, query, shelf }: LibraryFilter,
): LibraryBook[] {
  const onShelf = shelf ? new Set(shelf.books) : null
  return books.filter(
    (book) =>
      (tab === 'all' || book.status === tab) &&
      (!onShelf || onShelf.has(book.fingerprint)) &&
      matchesQuery([book.title, ...book.authors, book.entry.series ?? ''].join(' '), query),
  )
}

/** Read for less than this in all, a book was only looked into. */
const LOOKED_INTO_MS = 60_000

/**
 * The book for the "continue reading" hero: the most recently read unfinished book. One that was
 * only looked into doesn't take the place of one that's being read.
 */
export function pickCurrentBook(
  books: readonly LibraryBook[],
  sessions: readonly Session[],
): LibraryBook | null {
  const readMs = new Map<string, number>()
  for (const s of sessions) readMs.set(s.book, (readMs.get(s.book) ?? 0) + s.activeMs)
  const beingRead = (b: LibraryBook) => (readMs.get(b.fingerprint) ?? 0) >= LOOKED_INTO_MS
  const [current] = books
    .filter((b) => b.status === 'reading' && !b.entry.drm)
    .sort(
      (a, b) => Number(beingRead(b)) - Number(beingRead(a)) || lastActiveAt(b) - lastActiveAt(a),
    )
  return current ?? null
}
