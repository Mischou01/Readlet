// The window's own controls. Readlet draws its title bar itself (no system decorations), so it
// provides minimise, maximise, full screen and close.

import { getCurrentWindow } from '@tauri-apps/api/window'

export async function toggleFullscreen() {
  const window = getCurrentWindow()
  await window.setFullscreen(!(await window.isFullscreen()))
}

/** Whether a key press belongs to a field, dialog or menu rather than to the view behind it. */
export function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  return !!el?.closest?.(
    'input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"]',
  )
}

/**
 * Handles window-wide shortcuts (F11 for full screen). Returns true if it handled the key. Book
 * pages are separate documents, so the reader passes their key presses here too.
 */
export function handleWindowShortcut(e: KeyboardEvent): boolean {
  if (e.defaultPrevented || e.key !== 'F11' || e.ctrlKey || e.altKey || e.metaKey) return false
  e.preventDefault()
  toggleFullscreen().catch((err) => console.warn('toggling full screen failed', err))
  return true
}

/**
 * R or Ctrl+R (Cmd+R): look for news. Plain R is a letter while typing, and isn't for the view
 * while something is open on top of it.
 */
export function isRefreshShortcut(e: KeyboardEvent): boolean {
  if (e.defaultPrevented || e.altKey || e.key.toLowerCase() !== 'r') return false
  if (e.ctrlKey || e.metaKey) return true
  return !isTypingTarget(e.target) && !document.querySelector('[role="dialog"], [role="menu"]')
}
