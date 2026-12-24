// Getting a book from another device: which ones were asked for, and asking. The Rust core
// (src-tauri/src/sync/parcels.rs) has the other device send it through the sync folder.

import { create } from 'zustand'
import { formatList } from '../lib/format'
import { api, events, subscribeAll, toAppError } from '../lib/ipc'
import type { WantedBook } from '../lib/types'
import type { LibraryBook } from '../library/model'
import { syncConnected, useSync } from './sync'
import { showError, useToasts } from './toasts'

interface WantedState {
  wanted: Record<string, WantedBook>
  load: () => Promise<void>
  set: (books: WantedBook[]) => void
}

export const useWanted = create<WantedState>((set, get) => ({
  wanted: {},
  load: async () => {
    try {
      get().set(await api.listWantedBooks())
    } catch (e) {
      console.warn('listing the books asked for failed', toAppError(e))
    }
  },
  set: (books) => set({ wanted: Object.fromEntries(books.map((b) => [b.fingerprint, b])) }),
}))

/** Follows what the core is getting; returns the unsubscribe. */
export async function followWanted(): Promise<() => void> {
  void useWanted.getState().load()
  return subscribeAll([
    events.onWanted((books) => useWanted.getState().set(books)),
    events.onBookFailed(showError),
  ])
}

/** The largest book the core sends (MAX_BOOK_BYTES in parcels.rs). */
const MAX_BYTES = 500_000_000

/**
 * Whether a book only other devices have can be brought here:
 * - `noSync`: they can only send it through a sync service, and none is connected;
 * - `oldVersion`: Readlet there is from before it could send books;
 * - `available`, `waiting` (asked for) and `arriving` (downloading).
 */
export type Delivery = 'noSync' | 'oldVersion' | 'tooLarge' | 'available' | 'waiting' | 'arriving'

export function deliveryOf(
  book: Pick<LibraryBook, 'entry'>,
  wanted: WantedBook | undefined,
  connected: boolean,
): Delivery {
  if (!connected) return 'noSync'
  if (wanted) return wanted.arriving ? 'arriving' : 'waiting'
  if (book.entry.size === 0) return 'oldVersion'
  return book.entry.size > MAX_BYTES ? 'tooLarge' : 'available'
}

/** `deliveryOf` right now, for code outside components. */
export function currentDelivery(book: LibraryBook): Delivery {
  return deliveryOf(book, useWanted.getState().wanted[book.fingerprint], syncConnected())
}

/** How getting the book is going; `null` for a book this device has. */
export function useDelivery(book: LibraryBook): Delivery | null {
  const wanted = useWanted((s) => s.wanted[book.fingerprint])
  const connected = useSync((s) => s.status?.service != null)
  return book.elsewhere ? deliveryOf(book, wanted, connected) : null
}

/** "Pixel 8", or "one of Pixel 8 and Laptop": who can send it. */
function sender(devices: string[]): string {
  return devices.length > 1 ? `one of ${formatList(devices)}` : formatList(devices)
}

/** What the reader can do about a book that isn't here, or what it's waiting for. */
export function deliveryHint(delivery: Delivery, devices: string[]): string {
  const byHand = 'put the book’s file in this device’s books folder'
  switch (delivery) {
    case 'noSync':
      return `To read it here, connect kDrive in Settings on both devices, or ${byHand}.`
    case 'oldVersion':
      return `To get it here, update Readlet on ${sender(devices)} and open it there, or ${byHand}.`
    case 'tooLarge':
      return `It’s too large to send, so to read it here, ${byHand}.`
    case 'available':
      return 'Readlet can bring it here through your kDrive.'
    case 'waiting':
      return `Waiting for Readlet to be open on ${sender(devices)}. It can take a few minutes from then.`
    case 'arriving':
      return 'Downloading it now.'
  }
}

/** Asks the other devices for the book. */
export async function getBook(book: LibraryBook) {
  try {
    useWanted.getState().set(await api.getBookFromDevice(book.fingerprint))
    useToasts.getState().show({
      message: `“${book.title}” will come once Readlet is open on ${sender(book.elsewhere ?? [])}`,
    })
  } catch (e) {
    showError(`Couldn’t ask for “${book.title}”: ${toAppError(e).message}`)
  }
}

export async function stopGetting(book: LibraryBook) {
  try {
    useWanted.getState().set(await api.stopGettingBook(book.fingerprint))
  } catch (e) {
    showError(toAppError(e).message)
  }
}
