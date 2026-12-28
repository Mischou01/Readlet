import { Minus, Plus } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { usePhoneLayout } from '../lib/platform'
import { IconButton } from './Button'
import styles from './dial.module.css'
import { Popover } from './Popover'

interface DialButtonProps {
  /** What it sets: "Speed". */
  label: string
  /** The setting now, in words: "1.25×". */
  display: string
  /** Where the slider is. */
  value: number
  min: number
  max: number
  step: number
  onChange: (value: number) => void
  presets: { label: string; checked: boolean; onSelect: () => void }[]
  className?: string
  children: ReactNode
}

/** A button that opens a setting: a slider with a step either way, and presets to pick from. */
export function DialButton(props: DialButtonProps) {
  const { label, display, value, min, max, step, onChange, presets, className, children } = props
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const phone = usePhoneLayout()
  const slider = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (anchor) slider.current?.focus()
  }, [anchor])
  // Steps land on multiples of `step`, without the odd digits floating point leaves.
  const move = (by: 1 | -1) => {
    const next = (Math.round(value / step) + by) * step
    onChange(Number(Math.min(max, Math.max(min, next)).toFixed(2)))
  }
  return (
    <>
      <button
        type="button"
        className={className}
        aria-haspopup="dialog"
        aria-expanded={anchor !== null}
        aria-label={`${label}: ${display}`}
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget.getBoundingClientRect())}
      >
        {children}
      </button>
      {anchor && (
        <Popover anchor={anchor} label={label} docked={phone} onClose={() => setAnchor(null)}>
          <div
            className={styles.dial}
            tabIndex={-1}
            // Keys here are the dial's: in the reader they'd turn pages or stop reading aloud.
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key !== 'Escape') return
              e.preventDefault()
              setAnchor(null)
            }}
          >
            <output className={styles.display}>{display}</output>
            <div className={styles.row}>
              <IconButton label="Less" disabled={value <= min} onClick={() => move(-1)}>
                <Minus size={18} aria-hidden="true" />
              </IconButton>
              <input
                ref={slider}
                type="range"
                min={min}
                max={max}
                step={step}
                value={value}
                aria-label={label}
                aria-valuetext={display}
                onChange={(e) => onChange(Number(e.target.value))}
              />
              <IconButton label="More" disabled={value >= max} onClick={() => move(1)}>
                <Plus size={18} aria-hidden="true" />
              </IconButton>
            </div>
            <div className={styles.presets}>
              {presets.map((p) => (
                <button key={p.label} type="button" aria-pressed={p.checked} onClick={p.onSelect}>
                  {p.label}
                </button>
              ))}
            </div>
          </div>
        </Popover>
      )}
    </>
  )
}
