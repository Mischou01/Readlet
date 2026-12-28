// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_PREFERENCES, usePreferences } from '../state/preferences'
import { TextSettingsSheet } from './TextSettingsSheet'

vi.mock('../lib/ipc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/ipc')>()
  return { ...actual, api: { ...actual.api, setPreferences: async () => {} } }
})

beforeEach(() => usePreferences.setState({ prefs: DEFAULT_PREFERENCES }))
afterEach(cleanup)

it('gives the app the light or dark appearance of the theme picked', () => {
  render(<TextSettingsSheet onClose={() => {}} fixedLayout={false} pdf={false} />)
  const pick = (name: string) => {
    fireEvent.click(screen.getByRole('radio', { name: new RegExp(name) }))
    const { appearance, reader } = usePreferences.getState().prefs
    return [reader.theme, appearance]
  }
  expect(pick('Night')).toEqual(['night', 'dark'])
  expect(pick('Sepia')).toEqual(['sepia', 'light'])
  expect(pick('Dusk')).toEqual(['dusk', 'dark'])
  expect(pick('Paper')).toEqual(['paper', 'light'])
  // Not left on the last theme's appearance.
  pick('Night')
  expect(pick('Auto')).toEqual(['system', 'system'])
})
