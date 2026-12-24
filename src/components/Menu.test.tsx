// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MenuButton } from './Menu'

afterEach(cleanup)

/** A press as the browser reports it: down, then the click. */
function press(el: Element) {
  fireEvent.pointerDown(el)
  fireEvent.click(el)
}

describe('MenuButton', () => {
  const menu = () => screen.queryByRole('menu')

  it('closes its menu when pressed again, and opens it once more after that', () => {
    render(
      <MenuButton label="Shelves" items={[{ id: 'a', label: 'All books', onSelect: vi.fn() }]}>
        Shelves
      </MenuButton>,
    )
    const button = screen.getByRole('button', { name: 'Shelves' })
    press(button)
    expect(menu()).not.toBeNull()
    expect(button.getAttribute('aria-expanded')).toBe('true')
    press(button)
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(button)
    press(button)
    expect(menu()).not.toBeNull()
  })

  it('closes when anything else is pressed', () => {
    render(
      <MenuButton label="Shelves" items={[{ id: 'a', label: 'All books', onSelect: vi.fn() }]}>
        Shelves
      </MenuButton>,
    )
    press(screen.getByRole('button', { name: 'Shelves' }))
    fireEvent.pointerDown(document.body)
    expect(menu()).toBeNull()
  })
})
