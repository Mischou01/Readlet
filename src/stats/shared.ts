// What the parts of the stats page have in common.

import { pluralize } from '../lib/format'
import type { LibraryBook } from '../library/model'
import { accentColor, type ColorScheme } from '../theme/aura'

/** Organic pebble outlines, picked per day so the calendar doesn't look like a grid of dots. */
export const PEBBLES = [
  '46% 54% 50% 50% / 52% 48% 52% 48%',
  '52% 48% 46% 54% / 48% 54% 46% 52%',
  '50% 50% 54% 46% / 46% 52% 48% 54%',
  '48% 52% 52% 48% / 54% 46% 50% 50%',
]

export function hoursPhrase(minutes: number): string {
  if (minutes < 120) return pluralize(Math.round(minutes), 'minute')
  return pluralize(Math.round(minutes / 60), 'hour')
}

export function bookColor(book: LibraryBook | undefined, scheme: ColorScheme): string {
  return book?.entry.palette ? accentColor(book.entry.palette, scheme) : 'var(--haze)'
}

export function bookName(fingerprint: string | null, books: Map<string, LibraryBook>): string {
  if (fingerprint === null) return 'Other books'
  return books.get(fingerprint)?.title ?? 'A book no longer in your library'
}
