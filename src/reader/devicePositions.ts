// Where the reader's other devices are in the open book: when the book opens at a place another
// device left it, and when another device reads on while it's open. Each device's position is
// kept apart (`get_positions`), so these can name the device. The decisions are pure (tested in
// devicePositions.test.ts); the hook shows them as toasts.

import { useEffect, useRef } from 'react'
import { formatPercent } from '../lib/format'
import { api, events, subscribeAll, toAppError } from '../lib/ipc'
import type { DevicePosition, Progress } from '../lib/types'
import { syncConnected } from '../state/sync'
import { useToasts } from '../state/toasts'
import { pagesOverlap } from './bookmarks'

/** Positions closer than this (about a page in a long book) count as the same place. */
const SAME_PLACE = 0.003
const TOAST_MS = 12_000

/**
 * Whether two devices are at the same place. How far in a page is counts to its end, and a laptop's
 * page can end several of a phone's further on, so pages showing the same text match too.
 */
function samePlace(a: Place, b: Place): boolean {
  return Math.abs(a.fraction - b.fraction) < SAME_PLACE || pagesOverlap(a.cfi, b.cfi)
}

interface Place {
  cfi?: string
  fraction: number
}

/** The book opened where another device left it; `back` is where this one was, if it read it. */
export interface PickedUp {
  from: DevicePosition
  back: Progress | null
}

/** On opening: the newest position is another device's, somewhere else than this one's. */
export function pickedUpFrom(positions: DevicePosition[]): PickedUp | null {
  const [newest] = positions
  if (!newest || newest.own) return null
  const own = positions.find((p) => p.own)?.progress ?? null
  if (own && samePlace(own, newest.progress)) return null
  return { from: newest, back: own }
}

/** Where the reader is in the open book. */
export interface CurrentPlace extends Place {
  /** When they last moved here (0 if they haven't since opening the book). */
  movedAt: number
  /** When the book opened, and when the place it opened at had been saved. */
  openedAt: number
  savedAt: number
}

/**
 * While reading: another device read this book after this one last turned a page, or read it
 * before the book was opened here with the news only arriving now; and it's somewhere else.
 * `seen` holds the positions already told about.
 */
export function readOnElsewhere(
  positions: DevicePosition[],
  current: CurrentPlace,
  seen: ReadonlySet<string>,
): DevicePosition | null {
  const other = positions.find((p) => !p.own)
  if (!other) return null
  const { progress } = other
  const at = progress.updatedAt
  const late = at > current.savedAt && at <= current.openedAt
  const news = late || at > Math.max(current.movedAt, current.savedAt)
  return news && !seen.has(positionKey(other)) && !samePlace(progress, current) ? other : null
}

export function positionKey(position: DevicePosition): string {
  return `${position.device.id}:${position.progress.updatedAt}`
}

/** "Chapter 9 · 47%" */
export function placeOf(progress: Progress): string {
  const percent = formatPercent(progress.fraction)
  return progress.label ? `${progress.label} · ${percent}` : percent
}

/** "6% ahead", "2% behind" */
export function distance(from: number, to: number): string {
  return `${formatPercent(Math.abs(to - from))} ${to > from ? 'ahead' : 'behind'}`
}

interface DevicePositionsOptions {
  fingerprint: string
  /** The book is on screen at its first position. */
  shown: boolean
  /** Opened at a chosen place (a highlight, say) rather than where reading left off. */
  target?: string
  current: () => CurrentPlace
  goTo: (cfi: string) => void
}

/** Tells the reader where their other devices are in the book, as toasts with a way there. */
export function useDevicePositions({
  fingerprint,
  shown,
  target,
  current,
  goTo,
}: DevicePositionsOptions) {
  // Read as the book opens, before this device saves a position of its own over its last one.
  const atOpen = useRef<Promise<DevicePosition[]> | null>(null)
  const seen = useRef(new Set<string>())
  const latest = useRef({ current, goTo })
  useEffect(() => {
    latest.current = { current, goTo }
  })

  useEffect(() => {
    atOpen.current = api.getPositions(fingerprint).catch((e: unknown) => {
      console.warn('reading the devices’ positions failed', toAppError(e))
      return []
    })
    // Ask for the other devices' news now: the book may have been read on since the last pass.
    if (syncConnected()) void api.syncSoon().catch(() => {})
  }, [fingerprint])

  useEffect(() => {
    if (!shown || target) return
    let cancelled = false
    void atOpen.current?.then((positions) => {
      const picked = pickedUpFrom(positions)
      if (cancelled || !picked) return
      for (const p of positions) seen.current.add(positionKey(p))
      const { from, back } = picked
      useToasts.getState().show({
        message: `Picked up where ${from.device.name} left off`,
        durationMs: TOAST_MS,
        action: back
          ? {
              label: `Back to ${formatPercent(back.fraction)}`,
              run: () => latest.current.goTo(back.cfi),
            }
          : undefined,
      })
    })
    return () => {
      cancelled = true
    }
  }, [shown, target])

  useEffect(() => {
    if (!shown) return
    return subscribeAll([
      events.onStoreChanged((changes) => {
        if (!changes.books.includes(fingerprint)) return
        void api.getPositions(fingerprint).then(
          (positions) => {
            const now = latest.current.current()
            const other = readOnElsewhere(positions, now, seen.current)
            if (!other) return
            seen.current.add(positionKey(other))
            useToasts.getState().show({
              message: `${other.device.name} is at ${placeOf(other.progress)}, ${distance(now.fraction, other.progress.fraction)}`,
              durationMs: TOAST_MS,
              action: { label: 'Go there', run: () => latest.current.goTo(other.progress.cfi) },
            })
          },
          () => {},
        )
      }),
    ])
  }, [shown, fingerprint])
}
