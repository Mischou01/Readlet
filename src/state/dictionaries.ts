// The dictionaries on this device, and downloading more of them (src-tauri/src/dictionary).

import { create } from 'zustand'
import { formatLanguage } from '../lib/format'
import { api, events, toAppError } from '../lib/ipc'
import type { DictionaryInfo } from '../lib/types'
import { showError } from './toasts'

interface DictionariesState {
  dictionaries: DictionaryInfo[]
  /** Bytes so far of the ones being downloaded. */
  downloading: Record<string, number>
  load: () => Promise<void>
  /** Returns whether it's there now. */
  download: (dictionary: DictionaryInfo) => Promise<boolean>
  remove: (dictionary: DictionaryInfo) => Promise<void>
}

export const useDictionaries = create<DictionariesState>((set, get) => {
  const setProgress = (id: string, bytes: number | null) =>
    set(({ downloading: { [id]: _, ...others } }) => ({
      downloading: bytes === null ? others : { ...others, [id]: bytes },
    }))

  return {
    dictionaries: [],
    downloading: {},
    load: async () => {
      try {
        set({ dictionaries: await api.listDictionaries() })
      } catch (e) {
        console.warn('listing the dictionaries failed', toAppError(e))
      }
    },
    download: async ({ id, language }) => {
      if (id in get().downloading) return false
      setProgress(id, 0)
      let stop: (() => void) | undefined
      try {
        stop = await events.onDictionaryProgress(([of, bytes]) => {
          if (of === id) setProgress(id, bytes)
        })
        set({ dictionaries: await api.downloadDictionary(id) })
        return true
      } catch (e) {
        showError(
          `Couldn’t get the ${formatLanguage(language)} dictionary: ${toAppError(e).message}`,
        )
        return false
      } finally {
        stop?.()
        setProgress(id, null)
      }
    },
    remove: async ({ id }) => {
      try {
        set({ dictionaries: await api.removeDictionary(id) })
      } catch (e) {
        showError(`Couldn’t remove the dictionary: ${toAppError(e).message}`)
      }
    },
  }
})
