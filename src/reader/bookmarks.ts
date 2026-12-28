// Which positions belong to the page on screen, and book order. Pure, covered by
// bookmarks.test.tsx.

import type { Annotation } from '../lib/types'
import { collapseCFI, compareCFI } from './foliate'

/**
 * Whether the position `cfi` is on the page whose visible text is `pageCfi` (a range CFI). A page
 * owns the positions from its start up to, but not including, its end: when a paragraph runs over
 * a page break, one page's end is exactly the next page's start, and a position there belongs to
 * the later page only. Fixed layouts (PDF, comics) give each page a single position, which the
 * positions on it equal.
 */
export function isOnPage(cfi: string, pageCfi: string | undefined): boolean {
  if (!pageCfi) return false
  try {
    const start = collapseCFI(pageCfi)
    const end = collapseCFI(pageCfi, true)
    const fromStart = compareCFI(cfi, start)
    if (compareCFI(start, end) === 0) return fromStart === 0
    return fromStart >= 0 && compareCFI(cfi, end) < 0
  } catch {
    return false
  }
}

/** Whether two pages, perhaps of different sizes, show some of the same text. */
export function pagesOverlap(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false
  try {
    return isOnPage(collapseCFI(a), b) || isOnPage(collapseCFI(b), a)
  } catch {
    return false
  }
}

/** The bookmarks on the page whose visible text is `pageCfi`; a bookmark marks a page's start. */
export function bookmarksOnPage(
  bookmarks: Annotation[],
  pageCfi: string | undefined,
): Annotation[] {
  return bookmarks.filter((b) => isOnPage(b.cfi, pageCfi))
}

/**
 * How far into a section's text `start` is, 0–1, and a range from there over the first words that
 * follow. Measured in text rather than pages, it's the same on every screen: a laptop's page ends
 * several of a phone's further on. The range reaches the words because a heading can start before
 * the anchor inside it that the table of contents points to.
 */
export function placeInText(
  doc: Document,
  start: Range | Element,
): { within: number; range: Range } {
  const range = doc.createRange()
  if ('startContainer' in start) range.setStart(start.startContainer, start.startOffset)
  else range.setStartBefore(start)
  range.collapse(true)

  const text = doc.createRange()
  text.selectNodeContents(doc.body)
  const total = text.toString().length
  text.setEnd(range.startContainer, range.startOffset)
  const within = total ? text.toString().length / total : 0

  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    if (!n.data.trim() || range.comparePoint(n, n.length) <= 0) continue
    range.setEnd(n, n.length)
    break
  }
  return { within, range }
}

/**
 * Bookmarks or highlights in the order they come in the book (they're stored in the order they
 * were made). Where a position can't be read, the fraction of the book stands in.
 */
export function inBookOrder(annotations: readonly Annotation[]): Annotation[] {
  return [...annotations].sort((a, b) => {
    try {
      const order = compareCFI(a.cfi, b.cfi)
      if (order) return order
    } catch {
      const order = (a.fraction ?? 0) - (b.fraction ?? 0)
      if (order) return order
    }
    return a.createdAt - b.createdAt
  })
}
