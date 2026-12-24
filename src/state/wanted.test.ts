import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BookEntry, WantedBook } from '../lib/types'

const api = vi.hoisted(() => ({ getBookFromDevice: vi.fn(), stopGettingBook: vi.fn() }))
vi.mock('../lib/ipc', async (original) => ({ ...(await original<object>()), api }))

const { deliveryHint, deliveryOf, getBook, stopGetting, useWanted } = await import('./wanted')
const { toLibraryBook } = await import('../library/model')
const { useToasts } = await import('./toasts')

const book = (size: number) => ({
  ...toLibraryBook(
    { fingerprint: 'dune', title: 'Dune', authors: [], path: '', size } as unknown as BookEntry,
    null,
  ),
  elsewhere: ['Pixel 8'],
})
const asked = (arriving = false): WantedBook => ({ fingerprint: 'dune', askedAt: 1, arriving })

beforeEach(() => {
  useWanted.setState({ wanted: {} })
  useToasts.setState({ toasts: [] })
  api.getBookFromDevice.mockReset()
  api.stopGettingBook.mockReset()
})

describe('getting a book from another device', () => {
  it('knows when it can be had', () => {
    expect(deliveryOf(book(700), undefined, true)).toBe('available')
    expect(deliveryOf(book(700), undefined, false)).toBe('noSync')
    expect(deliveryOf(book(0), undefined, true)).toBe('oldVersion')
    expect(deliveryOf(book(600_000_000), undefined, true)).toBe('tooLarge')
    expect(deliveryOf(book(700), asked(), true)).toBe('waiting')
    expect(deliveryOf(book(700), asked(true), true)).toBe('arriving')
  })

  it('says which device it is waiting for', () => {
    expect(deliveryHint('waiting', ['Pixel 8'])).toContain('open on Pixel 8.')
    expect(deliveryHint('waiting', ['Pixel 8', 'Laptop'])).toContain('one of Pixel 8 and Laptop')
  })

  it('asks, and can stop asking', async () => {
    api.getBookFromDevice.mockResolvedValue([asked()])
    await getBook(book(700))
    expect(api.getBookFromDevice).toHaveBeenCalledWith('dune')
    expect(useWanted.getState().wanted['dune']).toEqual(asked())
    expect(useToasts.getState().toasts[0]?.message).toContain('“Dune” will come')

    api.stopGettingBook.mockResolvedValue([])
    await stopGetting(book(700))
    expect(useWanted.getState().wanted).toEqual({})
  })

  it('says why it could not ask', async () => {
    api.getBookFromDevice.mockRejectedValue({ kind: 'invalidInput', message: 'Turn sync on.' })
    await getBook(book(700))
    expect(useToasts.getState().toasts[0]).toMatchObject({ tone: 'error' })
    expect(useWanted.getState().wanted).toEqual({})
  })
})
