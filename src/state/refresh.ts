// Refreshing because the reader asked: pulling a page down on a phone, R or Ctrl+R on a keyboard.
// Looks for new books in the folder and, when sync is on, for what other devices did.

import { create } from 'zustand'
import { api, toAppError } from '../lib/ipc'
import { useLibrary } from './library'
import { syncConnected, useSync } from './sync'
import { showError, useToasts } from './toasts'

export const useRefresh = create<{ refreshing: boolean }>(() => ({ refreshing: false }))

/** Long enough to be seen: a quick scan would only flash. */
const MIN_MS = 600
/** After this the spinner gives up; whatever is still running finishes in the background. */
const MAX_MS = 30_000

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Does a sync pass and resolves when it's over, with why it failed (or null). */
async function syncPass(signal: AbortSignal): Promise<string | null> {
  if (!syncConnected()) return null
  let started = useSync.getState().status?.syncing ?? false
  const over = new Promise<string | null>((resolve) => {
    const unsubscribe = useSync.subscribe(({ status }) => {
      if (status?.syncing) started = true
      else if (started) {
        unsubscribe()
        resolve(status?.error ?? null)
      }
    })
    signal.addEventListener('abort', unsubscribe)
  })
  try {
    // Its answer is from before the pass; `followSync` hears how it goes.
    await api.syncNow()
  } catch (e) {
    return toAppError(e).message
  }
  return over
}

/** Refreshes everything, unless that's happening already. Always tells the reader how it went. */
export async function refresh(): Promise<void> {
  if (useRefresh.getState().refreshing) return
  useRefresh.setState({ refreshing: true })
  const giveUp = new AbortController()
  const outcome = await Promise.race([
    Promise.all([
      useLibrary.getState().scanQuietly(),
      syncPass(giveUp.signal),
      wait(MIN_MS),
    ] as const),
    wait(MAX_MS).then(() => null),
  ])
  giveUp.abort()
  useRefresh.setState({ refreshing: false })
  if (!outcome) {
    useToasts.getState().show({ message: 'Still looking; this is taking a while' })
    return
  }
  const [told, syncError] = outcome
  if (syncError) showError(`Couldn’t sync: ${syncError}`)
  else if (!told) {
    useToasts.getState().show({ message: 'Everything is up to date', durationMs: 2500 })
  }
}
