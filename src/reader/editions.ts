// Bringing highlights over from another copy of a book, such as the edition a file replaced. A
// highlight's CFI only fits the file it was made in, so its text is looked for in this one. Pure,
// covered by editions.test.ts.

import type { LibraryBook } from '../library/model'
import { liveAnnotations } from '../library/model'
import { normalizeForSearch } from '../lib/text'
import type { Annotation, BookRecord } from '../lib/types'

/** Shorter passages turn up all over a book, so a match says little. */
const MIN_LENGTH = 4
/** A passage that was corrected in the middle is still found by this much of each end. */
const END_LENGTH = 32

/** Titles and names compared by their letters and digits, up to a subtitle. */
function nameKey(name: string): string {
  const main = name.split(/[:(]/)[0]?.trim() || name
  return normalizeForSearch(main).replace(/[^\p{L}\p{N}]/gu, '')
}

export function isSameBook(
  a: Pick<LibraryBook, 'title' | 'authors'>,
  b: Pick<LibraryBook, 'title' | 'authors'>,
): boolean {
  const title = nameKey(a.title)
  if (!title || title !== nameKey(b.title)) return false
  // "Le Guin, Ursula K." and "Ursula K. Le Guin" are the same person.
  const people = (book: Pick<LibraryBook, 'authors'>) =>
    book.authors.map((name) =>
      normalizeForSearch(name)
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean)
        .sort()
        .join(' '),
    )
  const others = new Set(people(b))
  return people(a).some((name) => others.has(name))
}

/** Highlights and bookmarks that can be looked for by their text. */
export function movableAnnotations(record: BookRecord | null): Annotation[] {
  return ['highlight', 'bookmark']
    .flatMap((kind) => liveAnnotations(record, kind))
    .filter((a) => squeeze(a.text).length >= MIN_LENGTH)
}

/**
 * The other copy of `book` with the most to bring over. None once this copy has annotations of
 * its own, deleted ones included: then it's been read in its own right.
 */
export function otherCopy(book: LibraryBook, others: readonly LibraryBook[]): LibraryBook | null {
  if (book.record?.annotations.length) return null
  let best: LibraryBook | null = null
  let most = 0
  for (const other of others) {
    if (other.fingerprint === book.fingerprint || !isSameBook(book, other)) continue
    const count = movableAnnotations(other.record).length
    if (count > most) [best, most] = [other, count]
  }
  return best
}

/** What editions typeset differently: spaces, soft hyphens, quotes and dashes. */
function squeezed(char: string): string {
  if (/[\s\u00AD\u200B-\u200D\u2060\uFEFF]/.test(char)) return ''
  if (/[‘’‚‛′`]/.test(char)) return "'"
  if (/[“”„‟″«»]/.test(char)) return '"'
  if (/[‐‑‒–—―−]/.test(char)) return '-'
  return char === '…' ? '...' : char
}

const squeeze = (text: string) => Array.from(text, squeezed).join('')

/** A section's text, squeezed, with where each character came from. */
interface SectionText {
  text: string
  nodes: Text[]
  /** For each character of `text`: its node, and its offset there. */
  node: number[]
  offset: number[]
}

function sectionText(doc: Document): SectionText {
  const result: SectionText = { text: '', nodes: [], node: [], offset: [] }
  if (!doc.body) return result
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT)
  const parts: string[] = []
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n as Text
    if (text.parentElement?.closest('script, style')) continue
    const index = result.nodes.push(text) - 1
    for (let i = 0; i < text.data.length; i++) {
      for (const char of squeezed(text.data.charAt(i))) {
        parts.push(char)
        result.node.push(index)
        result.offset.push(i)
      }
    }
  }
  result.text = parts.join('')
  return result
}

/** Every place `wanted` is in `text`, as start and end offsets. */
function findAll(text: string, wanted: string): [number, number][] {
  const found: [number, number][] = []
  for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + 1)) {
    found.push([at, at + wanted.length])
  }
  if (found.length || wanted.length < END_LENGTH * 2) return found
  const [head, tail] = [wanted.slice(0, END_LENGTH), wanted.slice(-END_LENGTH)]
  for (let at = text.indexOf(head); at >= 0; at = text.indexOf(head, at + 1)) {
    const end = text.indexOf(tail, at + END_LENGTH)
    const length = end + END_LENGTH - at
    if (end >= 0 && length > wanted.length * 0.8 && length < wanted.length * 1.25)
      found.push([at, at + length])
  }
  return found
}

export interface FoundPassage {
  index: number
  range: Range
  /** Where it is in the book, 0–1. */
  fraction: number
}

/**
 * Finds passages in a book's sections. One that's there more than once is taken to be the one
 * nearest to where it was in the other copy. Passages that aren't there are left out.
 */
export async function findPassages(
  wanted: readonly Pick<Annotation, 'id' | 'text' | 'fraction'>[],
  sections: readonly { createDocument?(): Promise<Document> }[],
  /** Where each section starts in the book, 0–1. */
  starts: readonly number[],
): Promise<Map<string, FoundPassage>> {
  const found = new Map<string, FoundPassage>()
  const passages = wanted.map((w) => ({ ...w, squeezed: squeeze(w.text) }))
  for (const [index, section] of sections.entries()) {
    const doc = await section.createDocument?.().catch(() => null)
    if (!doc) continue
    const { text, nodes, node, offset } = sectionText(doc)
    const start = starts[index] ?? 0
    const length = (starts[index + 1] ?? 1) - start
    for (const passage of passages) {
      if (passage.squeezed.length < MIN_LENGTH) continue
      for (const [from, to] of findAll(text, passage.squeezed)) {
        const fraction = Math.min(1, Math.max(0, start + (from / text.length) * length))
        const away = (at: number) => Math.abs(at - (passage.fraction ?? 0))
        const best = found.get(passage.id)
        if (best && away(best.fraction) <= away(fraction)) continue
        const range = doc.createRange()
        range.setStart(nodes[node[from]!]!, offset[from]!)
        range.setEnd(nodes[node[to - 1]!]!, offset[to - 1]! + 1)
        found.set(passage.id, { index, range, fraction })
      }
    }
  }
  return found
}
