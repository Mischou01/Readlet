import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SyncStatus } from '../lib/types'

const api = vi.hoisted(() => ({ rescanLibrary: vi.fn(), syncNow: vi.fn(), listBooks: vi.fn() }))
vi.mock('../lib/ipc', async (original) => ({ ...(await original<object>()), api }))

const { useLibrary } = await import('./library')
const { refresh, useRefresh } = await import('./refresh')
const { useSync } = await import('./sync')
const { useToasts } = await import('./toasts')

const synced: SyncStatus = {
  service: 'kDrive',
  folder: null,
  syncing: false,
  lastSyncedAt: null,
  error: null,
  needsReconnect: false,
}
const report = { added: 0, updated: 0, removed: 0, total: 0 }
const toast = () => useToasts.getState().toasts[0]?.message
const status = (change: Partial<SyncStatus>) => useSync.getState().set({ ...synced, ...change })

beforeEach(() => {
  vi.useFakeTimers()
  useToasts.setState({ toasts: [] })
  useSync.setState({ status: null })
  api.rescanLibrary.mockReset().mockResolvedValue(undefined)
  api.syncNow.mockReset().mockResolvedValue(synced)
  api.listBooks.mockReset().mockResolvedValue([])
  return () => vi.useRealTimers()
})

describe('refresh', () => {
  it('scans once however often it is asked, and says when there was nothing new', async () => {
    const done = refresh()
    void refresh()
    expect(useRefresh.getState().refreshing).toBe(true)
    await useLibrary.getState().scanFinished(report)
    await vi.advanceTimersByTimeAsync(1000)
    await done
    expect(api.rescanLibrary).toHaveBeenCalledTimes(1)
    expect(api.syncNow).not.toHaveBeenCalled()
    expect(useRefresh.getState().refreshing).toBe(false)
    expect(toast()).toBe('Everything is up to date')
  })

  it('waits for the sync pass and reports why it failed', async () => {
    status({})
    const done = refresh()
    await useLibrary.getState().scanFinished(report)
    status({ syncing: true })
    await vi.advanceTimersByTimeAsync(1000)
    expect(useRefresh.getState().refreshing).toBe(true)
    status({ error: 'No connection' })
    await done
    expect(toast()).toBe('Couldn’t sync: No connection')
  })

  it('keeps the message of a scan that failed', async () => {
    api.rescanLibrary.mockRejectedValue({ kind: 'io', message: 'gone' })
    const done = refresh()
    await vi.advanceTimersByTimeAsync(1000)
    await done
    expect(toast()).toBe('Couldn’t look for new books: gone')
  })

  it('gives up waiting rather than spinning forever', async () => {
    const done = refresh()
    await vi.advanceTimersByTimeAsync(30_000)
    await done
    expect(useRefresh.getState().refreshing).toBe(false)
  })
})
