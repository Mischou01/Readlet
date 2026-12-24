import { RefreshCw } from 'lucide-react'
import { useEffect, useState, type RefObject } from 'react'
import { refresh, useRefresh } from '../state/refresh'
import { PULL_THRESHOLD, isPull, pullDistance } from './pull'
import styles from './PullToRefresh.module.css'

/** The page under a finger, if it's scrolled to the top and pulling it can mean "refresh". */
function refreshableAt(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  if (target.closest('[role="dialog"], [role="toolbar"], input, textarea')) return false
  const page = target.closest('[data-refreshable]')
  if (!page) return false
  // Anything between the finger and the page that's scrolled down scrolls back up first.
  for (let el: Element | null = target; el; el = el === page ? null : el.parentElement) {
    if (el.scrollTop > 0) return false
  }
  return true
}

/**
 * Pulling a page (`data-refreshable`) down from its top refreshes. Also shows that a refresh is
 * under way, however it was asked for.
 */
export function PullToRefresh({ container }: { container: RefObject<HTMLElement | null> }) {
  const refreshing = useRefresh((s) => s.refreshing)
  const [pull, setPull] = useState(0)

  useEffect(() => {
    const el = container.current
    if (!el) return
    let start: { x: number; y: number } | null = null
    let pulling = false
    let distance = 0
    const stop = () => {
      start = null
      pulling = false
      distance = 0
      setPull(0)
    }
    const onStart = (e: TouchEvent) => {
      const touch = e.touches[0]
      stop()
      if (e.touches.length > 1 || !touch || useRefresh.getState().refreshing) return
      if (refreshableAt(e.target)) start = { x: touch.clientX, y: touch.clientY }
    }
    const onMove = (e: TouchEvent) => {
      const touch = e.touches[0]
      if (!start || !touch) return
      const dy = touch.clientY - start.y
      if (!pulling) {
        const pull = isPull(touch.clientX - start.x, dy)
        if (pull === null) return
        // Once the page is scrolling itself, the finger is no longer ours.
        if (!pull || !e.cancelable) {
          start = null
          return
        }
        pulling = true
      }
      if (e.cancelable) e.preventDefault()
      distance = pullDistance(dy)
      setPull(distance)
    }
    const onEnd = () => {
      const enough = pulling && distance >= PULL_THRESHOLD
      stop()
      if (enough) void refresh()
    }
    el.addEventListener('touchstart', onStart, { passive: true })
    // Not passive: a pull has to keep the browser from scrolling with the same finger.
    el.addEventListener('touchmove', onMove, { passive: false })
    el.addEventListener('touchend', onEnd)
    el.addEventListener('touchcancel', stop)
    return () => {
      el.removeEventListener('touchstart', onStart)
      el.removeEventListener('touchmove', onMove)
      el.removeEventListener('touchend', onEnd)
      el.removeEventListener('touchcancel', stop)
    }
  }, [container])

  const shown = refreshing ? PULL_THRESHOLD : pull
  return (
    <>
      <div
        className={styles.indicator}
        aria-hidden="true"
        data-pulling={pull > 0 || undefined}
        data-ready={pull >= PULL_THRESHOLD || undefined}
        data-refreshing={refreshing || undefined}
        style={{
          transform: `translate(-50%, ${shown ? `${shown}px` : 'calc(-100% - 8px)'})`,
          opacity: shown ? 1 : 0,
        }}
      >
        <RefreshCw
          size={20}
          strokeWidth={2}
          style={refreshing ? undefined : { transform: `rotate(${pull * 3}deg)` }}
        />
      </div>
      <span className="visually-hidden" role="status">
        {refreshing ? 'Refreshing' : ''}
      </span>
    </>
  )
}
