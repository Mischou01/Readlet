// Titles, authors and sorting.

import type { BookEntry } from './types'

const ARTICLES = /^(the|a|an)\s+/i

const NAME_WORD =
  /^(\p{Lu}[\p{L}.'’-]*|van|von|der|den|ter|ten|de|du|da|di|del|della|la|le|bin|ibn|al|el)$/u
const NOT_IN_NAMES = /^(the|a|an|of|in|on|to|for|and|with|from)$/i

/** Whether it could be one or more people: "Rick van Hattem", "Leonard Susskind, Art Friedman". */
function looksLikeNames(text: string): boolean {
  const words = text.split(/[\s,;&]+/).filter(Boolean)
  return words.length > 1 && words.every((w) => NAME_WORD.test(w) && !NOT_IN_NAMES.test(w))
}

/**
 * "Ursula K. Le Guin - The Dispossessed.epub" → title and author guessed from the file name. The
 * author is taken to come first, unless only the second part looks like a name.
 */
export function guessFromFileName(path: string): { title: string; author: string | null } {
  const name = path.split('/').pop() ?? path
  const stem = name.replace(/\.fb2\.zip$/i, '').replace(/\.[^.]+$/, '')
  const cleaned = stem.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim()
  const parts = cleaned.split(/\s+[-–—]\s+/)
  const [first, second] = parts
  if (parts.length === 2 && first && second) {
    // Download sites add a number at the end: "Python for Data Analysis - Wes McKinney_1121".
    const name = second.replace(/ \d+$/, '')
    if (looksLikeNames(name) && !looksLikeNames(first)) return { author: name, title: first }
    return { author: first, title: second }
  }
  return { title: cleaned || name, author: null }
}

export function bookTitle(book: Pick<BookEntry, 'title' | 'path'>): string {
  return book.title?.trim() || guessFromFileName(book.path).title
}

export function bookAuthors(book: Pick<BookEntry, 'authors' | 'path' | 'title'>): string[] {
  if (book.authors.length > 0) return book.authors
  if (book.title) return []
  const guess = guessFromFileName(book.path).author
  return guess ? [guess] : []
}

/** Sort key that ignores leading articles and case: "The Waves" sorts under W. */
export function titleSortKey(title: string): string {
  return title.replace(ARTICLES, '').toLocaleLowerCase()
}

/** "Ursula K. Le Guin" sorts under L: the last word that isn't a suffix or particle-only. */
export function authorSortKey(author: string | undefined): string {
  if (!author) return '￿'
  const words = author.trim().split(/\s+/)
  const last = words[words.length - 1] ?? ''
  const suffix = /^(jr\.?|sr\.?|ii|iii|iv)$/i.test(last)
  const surname = suffix && words.length > 1 ? (words[words.length - 2] ?? '') : last
  return `${surname} ${author}`.toLocaleLowerCase()
}

/** Accent- and case-insensitive substring search. */
export function normalizeForSearch(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLocaleLowerCase()
}

export function matchesQuery(haystack: string, query: string): boolean {
  const q = normalizeForSearch(query.trim())
  return q === '' || normalizeForSearch(haystack).includes(q)
}

/** Strips tags from publisher HTML (book descriptions) without running or loading anything. */
export function htmlToText(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  return (doc.body.textContent ?? '').replace(/\s+/g, ' ').trim()
}

/**
 * A description (HTML or plain text) as paragraphs: breaks and block elements in HTML end one,
 * as do blank lines in plain text.
 */
export function htmlToParagraphs(html: string): string[] {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  for (const br of Array.from(doc.body.querySelectorAll('br'))) br.replaceWith('\n\n')
  for (const block of Array.from(
    doc.body.querySelectorAll('p, div, li, blockquote, h1, h2, h3, h4, h5, h6'),
  )) {
    block.append('\n\n')
  }
  return (doc.body.textContent ?? '')
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter((p) => p.length > 0)
}

export function countWords(text: string): number {
  return text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)?.length ?? 0
}
