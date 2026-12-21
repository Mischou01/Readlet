import { beforeEach, expect, it, vi } from 'vitest'
import type { BookEntry } from '../lib/types'

const { api, loadBook } = vi.hoisted(() => ({
  api: {
    booksNeedingMetadata: vi.fn(),
    setBookCover: vi.fn(),
    setBookMetadata: vi.fn(),
    shareBooks: vi.fn(() => Promise.resolve()),
  },
  loadBook: vi.fn(),
}))
vi.mock('../lib/ipc', () => ({ api, toAppError: (e: unknown) => e }))
vi.mock('../reader/foliate', () => ({
  fetchBookFile: vi.fn(),
  loadBook,
  extractMetadata: vi.fn(),
  extractCover: vi.fn(() => Promise.resolve(null)),
}))

import { useLibrary } from '../state/library'
import { indexPendingBooks, useIndexer } from './indexer'

const book = { fingerprint: 'a', path: 'a.epub', metadataReady: false } as BookEntry

beforeEach(() => {
  api.booksNeedingMetadata.mockResolvedValue(['a'])
  api.setBookMetadata.mockResolvedValue({ ...book, metadataReady: true })
  useLibrary.setState({ books: { a: book } })
})

it('leaves a book alone while it is already being indexed', async () => {
  let opened = (_book: object) => {}
  loadBook.mockReturnValue(new Promise((resolve) => (opened = resolve)))
  await indexPendingBooks()
  await indexPendingBooks()
  opened({})
  await vi.waitFor(() => expect(useIndexer.getState().running).toBe(false))
  expect(loadBook).toHaveBeenCalledTimes(1)
  expect(api.setBookCover).toHaveBeenCalledTimes(1)
  expect(api.shareBooks).toHaveBeenCalledTimes(1)
})
