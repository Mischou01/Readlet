// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FoundBook } from '../lib/types'
import { entry } from '../test/fixtures'
import { detailsForm } from './details'
import { FindDetails } from './FindDetails'

// A stand-in for Open Library: each search waits until the test answers it.
const searches = vi.hoisted(
  () => [] as { query: string; resolve: (found: unknown[]) => void; reject: (e: Error) => void }[],
)

vi.mock('../lib/ipc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/ipc')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      searchBookDetails: (query: string) =>
        new Promise((resolve, reject) => searches.push({ query, resolve, reject })),
    },
  }
})

const found = (title: string): FoundBook => ({
  work: `OL-${title}`,
  edition: null,
  title,
  authors: [],
  year: null,
  publisher: null,
  cover: null,
})

beforeEach(() => void (searches.length = 0))
afterEach(cleanup)

function open(form = detailsForm(entry())) {
  render(<FindDetails entry={entry()} form={form} hasCover={false} onUse={() => {}} />)
}

function searchFor(query: string) {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: query } })
  fireEvent.click(screen.getByRole('button', { name: 'Search' }))
}

it('searches for the title and author as they are in the form', () => {
  open({ ...detailsForm(entry()), title: 'Emma' })
  expect(searches.map((s) => s.query)).toEqual(['Emma Jane Austen'])
})

it('takes a new search while one is running, and shows only its answer', async () => {
  open()
  searchFor('Dune')
  expect(searches.map((s) => s.query)).toEqual(['Pride and Prejudice Jane Austen', 'Dune'])
  await act(async () => searches[1]?.resolve([found('Dune')]))
  await act(async () => searches[0]?.resolve([found('Pride and Prejudice')]))
  expect(screen.queryByText('Dune')).not.toBeNull()
  expect(screen.queryByText('Pride and Prejudice')).toBeNull()
})

it('clears the last results when a search fails', async () => {
  open()
  await act(async () => searches[0]?.resolve([found('Pride and Prejudice')]))
  expect(screen.queryByText('Pride and Prejudice')).not.toBeNull()
  searchFor('Dune')
  await act(async () => searches[1]?.reject(new Error('offline')))
  expect(screen.queryByRole('alert')).not.toBeNull()
  expect(screen.queryByText('Pride and Prejudice')).toBeNull()
})
