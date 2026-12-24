import { useLayoutEffect, type RefObject } from 'react'

/**
 * Keeps messages clear of a bar at the bottom of the page: while it's shown, `--bottom-bar` says
 * how far up it reaches, whatever its height (the selection bar takes two rows on a phone).
 */
export function useBottomBar(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const bar = ref.current
    if (!bar) return
    const root = document.documentElement
    // From its layout rather than its place on screen, which moves while it slides in.
    const measure = () => {
      const bottom = parseFloat(getComputedStyle(bar).bottom) || 0
      root.style.setProperty('--bottom-bar', `${bottom + bar.offsetHeight}px`)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(bar)
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
      root.style.removeProperty('--bottom-bar')
    }
  }, [ref])
}
