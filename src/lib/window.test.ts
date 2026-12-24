// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { isRefreshShortcut } from './window'

afterEach(() => document.body.replaceChildren())

/** Whether a key pressed on `target` asks for a refresh. */
function asks(init: KeyboardEventInit, target: Element = document.body): boolean {
  let result = false
  const listen = (e: KeyboardEvent) => (result = isRefreshShortcut(e))
  window.addEventListener('keydown', listen)
  target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }))
  window.removeEventListener('keydown', listen)
  return result
}

describe('isRefreshShortcut', () => {
  it('takes R and Ctrl+R', () => {
    expect(asks({ key: 'r' })).toBe(true)
    expect(asks({ key: 'R' })).toBe(true)
    expect(asks({ key: 'r', ctrlKey: true })).toBe(true)
    expect(asks({ key: 'r', altKey: true })).toBe(false)
    expect(asks({ key: 't' })).toBe(false)
  })

  it('leaves R to fields being typed in, but not Ctrl+R', () => {
    const input = document.body.appendChild(document.createElement('input'))
    expect(asks({ key: 'r' }, input)).toBe(false)
    expect(asks({ key: 'r', ctrlKey: true }, input)).toBe(true)
  })

  it('ignores R while a dialog is open', () => {
    const dialog = document.body.appendChild(document.createElement('div'))
    dialog.setAttribute('role', 'dialog')
    expect(asks({ key: 'r' })).toBe(false)
  })
})
