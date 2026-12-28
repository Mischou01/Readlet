import { motion } from 'motion/react'
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { useEscape, useLatest } from '../lib/hooks'
import styles from './floating.module.css'

interface PopoverProps {
  /** Viewport rect to attach to, e.g. a text selection. */
  anchor: DOMRect
  placement?: 'above' | 'below'
  onClose: () => void
  children: ReactNode
  label: string
  role?: 'dialog' | 'toolbar' | 'tooltip'
  className?: string
  style?: CSSProperties
  /** Keep it open when clicking outside (e.g. while the reader adjusts a selection). */
  persistent?: boolean
  /** Sit at the bottom of the screen instead of next to the anchor (phones). */
  docked?: boolean
}

const GAP = 10
const MARGIN = 12
const OFF_SCREEN = { left: -9999, top: -9999 }

/** Keeps the popover within the window, clear of the system bars (only CSS knows their size). */
function onScreen({
  left,
  top,
  width,
  height,
}: Record<'left' | 'top' | 'width' | 'height', number>) {
  const within = (at: number, size: number, start: string, end: string) =>
    `max(${MARGIN}px + var(--safe-${start}), min(${at}px, 100% - ${size + MARGIN}px - var(--safe-${end})))`
  return {
    left: within(left, width, 'left', 'right'),
    top: within(top, height, 'top', 'bottom'),
  }
}

/**
 * A floating glass panel next to a rect, flipped and clamped to stay on screen, also when its
 * content grows (a definition arriving) or the window changes size.
 */
export function Popover({
  anchor,
  placement = 'above',
  onClose,
  children,
  label,
  role = 'dialog',
  className,
  style,
  persistent,
  docked,
}: PopoverProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<{
    left: number
    top: number
    width: number
    height: number
  } | null>(null)
  const close = useLatest(onClose)
  useEscape(onClose)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el || docked) return
    const place = () => {
      const { offsetWidth: width, offsetHeight: height } = el
      const above = anchor.top - height - GAP
      const below = anchor.bottom + GAP
      const fits = {
        above: above >= MARGIN,
        below: below + height <= innerHeight - MARGIN,
      }
      const other = placement === 'above' ? 'below' : 'above'
      const roomier = anchor.top > innerHeight - anchor.bottom ? 'above' : 'below'
      const side = fits[placement] ? placement : fits[other] ? other : roomier
      const top = side === 'above' ? above : below
      const left = anchor.left + anchor.width / 2 - width / 2
      setPosition((p) =>
        p && p.left === left && p.top === top && p.width === width && p.height === height
          ? p
          : { left, top, width, height },
      )
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(el)
    window.addEventListener('resize', place)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
    }
  }, [anchor, placement, docked])

  useEffect(() => {
    if (persistent) return
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Element
      // The button that opened it closes it itself; closing it here too would open it again.
      if (ref.current?.contains(target) || target.closest('[aria-expanded="true"]')) return
      close.current()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [persistent, close])

  return createPortal(
    <motion.div
      ref={ref}
      role={role}
      aria-label={label}
      className={`${styles.popover} ${docked ? styles.docked : ''} ${className ?? ''}`}
      style={docked ? style : { ...(position ? onScreen(position) : OFF_SCREEN), ...style }}
      initial={{ opacity: 0, y: docked ? 12 : placement === 'above' ? 4 : -4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.14 }}
    >
      {children}
    </motion.div>,
    document.body,
  )
}
