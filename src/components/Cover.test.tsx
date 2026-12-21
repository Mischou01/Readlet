// @vitest-environment jsdom
import { fireEvent, render } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { BookEntry } from '../lib/types'
import { Cover } from './Cover'

it('tries a new version of a cover that failed to load', () => {
  const cover = (coverVersion: number) => (
    <Cover
      entry={{ fingerprint: 'a', coverVersion } as BookEntry}
      title="Emma"
      authors={[]}
      width={100}
    />
  )
  const { container, rerender } = render(cover(1))
  fireEvent.error(container.querySelector('img')!)
  expect(container.querySelector('img')).toBeNull()
  rerender(cover(2))
  expect(container.querySelector('img')).not.toBeNull()
})
