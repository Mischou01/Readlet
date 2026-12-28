// What the top of the library offers: the book being read, or else suggestions of what to read,
// the best first. Pure, covered by suggest.test.ts.

import { formatAgo, formatSeries } from '../lib/format'
import type { Session } from '../lib/types'
import { lastActiveAt, pickCurrentBook, seriesKey, sortBooks, type LibraryBook } from './model'

const DAY = 86_400_000
/** Not read for this long, a book is one to get back to rather than the one being read. */
const CURRENT_MS = 30 * DAY
/** How long after finishing a book the next in its series comes first. */
const SERIES_MS = 60 * DAY
/** A book set aside, or turned down with "Not now", isn't suggested again for this long. */
export const REST_MS = 90 * DAY
const REREAD_MS = 180 * DAY
const SHOWN = 3

export interface Suggestion {
  book: LibraryBook
  kind: 'current' | 'series' | 'stale' | 'new' | 'setAside' | 'again'
  heading: string
  /** Why it's suggested. */
  why: string
}

export interface SuggestionOptions {
  /** Off, only the book being read is shown. */
  on: boolean
  /** When books were turned down, by fingerprint. */
  declined: Record<string, number>
}

export function suggestBooks(
  all: LibraryBook[],
  sessions: readonly Session[],
  { on, declined }: SuggestionOptions,
  now = Date.now(),
): Suggestion[] {
  const recent = all.filter((b) => now - lastActiveAt(b) < CURRENT_MS)
  const current = pickCurrentBook(recent, sessions)
  if (current) {
    return [{ book: current, kind: 'current', heading: 'Continue reading', why: '' }]
  }
  if (!on) return []

  const books = all.filter((b) => !b.entry.drm)
  const having = (status: LibraryBook['status']) => books.filter((b) => b.status === status)
  const unread = having('toRead')
  const finished = having('finished').sort((a, b) => b.finishedAt - a.finishedAt)
  const found: Suggestion[] = []
  const add = (book: LibraryBook, kind: Suggestion['kind'], heading: string, why: string) => {
    if (now - (declined[book.fingerprint] ?? 0) < REST_MS) return
    if (!found.some((s) => s.book === book)) found.push({ book, kind, heading, why })
  }

  for (const done of finished) {
    if (!done.entry.series || done.entry.seriesIndex == null) continue
    if (now - done.finishedAt > SERIES_MS) continue
    const { series, seriesIndex } = done.entry
    const next = sortBooks(unread, 'series').find(
      (b) =>
        seriesKey(b.entry.series) === seriesKey(series) && (b.entry.seriesIndex ?? 0) > seriesIndex,
    )
    if (next) {
      add(next, 'series', 'Next in the series', formatSeries(series, next.entry.seriesIndex))
    }
  }
  for (const b of having('reading').sort((a, b) => lastActiveAt(b) - lastActiveAt(a))) {
    add(b, 'stale', 'Jump back in?', `Last read ${formatAgo(lastActiveAt(b), now)}`)
  }
  for (const b of sortBooks(unread, 'added')) {
    add(b, 'new', 'Up next', `Added ${formatAgo(b.entry.addedAt, now)}`)
  }
  for (const b of having('setAside').sort((a, b) => a.statusAt - b.statusAt)) {
    if (now - b.statusAt < REST_MS) continue
    add(b, 'setAside', 'Give it another try?', `Set aside ${formatAgo(b.statusAt, now)}`)
  }
  for (const b of finished.reverse()) {
    if (!b.finishedAt || now - b.finishedAt < REREAD_MS) continue
    add(b, 'again', 'Read it again?', `Finished ${formatAgo(b.finishedAt, now)}`)
  }
  return found.slice(0, SHOWN)
}
