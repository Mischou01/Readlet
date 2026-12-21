// Offers the highlights, notes and bookmarks made in another copy of the open book: the edition
// its file replaced, or a different file of it on another device (editions.ts finds them here).

import { useEffect, useRef, type RefObject } from 'react'
import { pluralize } from '../lib/format'
import { newId } from '../lib/ids'
import { api, toAppError } from '../lib/ipc'
import type { Annotation, BookRecord } from '../lib/types'
import { joinLibrary, toLibraryBook, type LibraryBook } from '../library/model'
import { useLibrary } from '../state/library'
import { showError, useToasts } from '../state/toasts'
import type { BookViewHandle } from './BookView'
import { movableAnnotations, otherCopy } from './editions'
import type { TocItem } from './foliate'
import { chapterLabel } from './toc'

const TOAST_MS = 15_000
/** The offer can be missed or ignored; after this many it isn't made again. */
const MAX_OFFERS = 3
const offersKey = (fingerprint: string) => `readlet:other-copy-offers:${fingerprint}`

/** "12 highlights", "12 highlights and bookmarks" */
function countOf(annotations: readonly Annotation[]): string {
  return annotations.some((a) => a.kind === 'bookmark')
    ? pluralize(annotations.length, 'bookmark', 'highlights and bookmarks')
    : pluralize(annotations.length, 'highlight')
}

/** Every other book there's reading data for: here, on other devices, and gone since. */
async function knownBooks(): Promise<LibraryBook[]> {
  const { books, elsewhere, records } = useLibrary.getState()
  const former = await api.listFormerBooks()
  return [
    ...joinLibrary(books, records),
    ...Object.values(elsewhere).map((b) => toLibraryBook(b, records[b.fingerprint] ?? null)),
    ...former.map((b) => toLibraryBook(b, records[b.fingerprint] ?? null)),
  ]
}

interface OtherCopyOptions {
  fingerprint: string
  ready: boolean
  handle: RefObject<BookViewHandle | null>
  tocRef: RefObject<TocItem[]>
  putRecord: (record: BookRecord) => void
  /** Goes to how far the other copy was read, when this one hasn't been. */
  onPlace: (fraction: number) => void
}

export function useOtherCopy(options: OtherCopyOptions) {
  const { fingerprint, ready } = options
  const latest = useRef(options)
  useEffect(() => {
    latest.current = options
  })

  useEffect(() => {
    if (!ready) return
    let cancelled = false
    const bringOver = async (other: LibraryBook) => {
      const { handle, tocRef, putRecord, onPlace } = latest.current
      const wanted = movableAnnotations(other.record)
      useToasts.getState().show({ message: 'Finding your highlights in this copy…' })
      const located = (await handle.current?.locate(wanted)) ?? []
      if (cancelled) return
      localStorage.setItem(offersKey(fingerprint), String(MAX_OFFERS))
      const unread = !useLibrary.getState().records[fingerprint]?.progress
      for (const { annotation: a, cfi, fraction, item } of located) {
        const record = await api.putAnnotation(fingerprint, {
          id: newId(),
          kind: a.kind === 'bookmark' ? 'bookmark' : 'highlight',
          cfi,
          text: a.text,
          color: a.color,
          note: a.note,
          fromNote: a.fromNote || undefined,
          name: a.name,
          chapter: chapterLabel(tocRef.current, item),
          fraction,
          createdAt: a.createdAt,
        })
        putRecord(record)
      }
      const missing = wanted.length - located.length
      const some = `Brought over ${located.length} of ${wanted.length}. The rest aren’t in this copy’s text.`
      useToasts.getState().show({
        message: !missing
          ? `Brought over ${countOf(wanted)}`
          : located.length
            ? some
            : 'This copy’s text doesn’t have any of them',
        durationMs: TOAST_MS,
      })
      if (unread && other.fraction > 0 && !cancelled) onPlace(other.fraction)
    }
    void (async () => {
      const entry = useLibrary.getState().books[fingerprint]
      if (!entry) return
      const book = toLibraryBook(entry, useLibrary.getState().records[fingerprint] ?? null)
      if (book.record?.annotations.length) return
      const offers = Number(localStorage.getItem(offersKey(fingerprint)) ?? 0)
      if (offers >= MAX_OFFERS) return
      const other = otherCopy(book, await knownBooks())
      if (!other || cancelled) return
      localStorage.setItem(offersKey(fingerprint), String(offers + 1))
      useToasts.getState().show({
        message: `You have ${countOf(movableAnnotations(other.record))} in another copy of this book`,
        durationMs: TOAST_MS,
        action: {
          label: 'Bring over',
          run: () => void bringOver(other).catch((e) => showError(toAppError(e).message)),
        },
      })
    })().catch((e) => console.warn('looking for another copy failed', toAppError(e)))
    return () => {
      cancelled = true
    }
  }, [fingerprint, ready])
}
