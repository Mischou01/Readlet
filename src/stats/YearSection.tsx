import { ChevronLeft, ChevronRight } from 'lucide-react'
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from 'react'
import { IconButton } from '../components/Button'
import { Cover } from '../components/Cover'
import { formatMinutes, formatPercent, formatTimeRange, pluralize } from '../lib/format'
import { useElementWidth } from '../lib/hooks'
import { usePhoneLayout, useTouchScreen } from '../lib/platform'
import type { Session } from '../lib/types'
import type { LibraryBook } from '../library/model'
import type { ColorScheme } from '../theme/aura'
import { PEBBLES, bookColor, bookName, hoursPhrase } from './shared'
import { dayBooks, type BookShare, type CalendarDay, type YearCalendar } from './stats'
import styles from './stats.module.css'

const MONTHS = Array.from({ length: 12 }, (_, m) =>
  new Intl.DateTimeFormat(undefined, { month: 'short' }).format(new Date(2026, m, 1)),
)
const weekdayShort = new Intl.DateTimeFormat(undefined, { weekday: 'short' })
const fullDay = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
})
/** The rows named at the side: Monday, Wednesday and Friday (5 January 2026 was a Monday). */
const NAMED_ROWS = [0, 2, 4].map((row) => ({
  row,
  name: weekdayShort.format(new Date(2026, 0, 5 + row)),
}))

/** Days shrink to fit the year on narrower windows, down to a size a pointer can still hit. */
const MAX_CELL = 24
const MIN_CELL = 14
/** For fingers they don't: the year scrolls sideways instead. */
const TOUCH_CELL = 28
const LABEL_WIDTH = 40
const LABEL_HEIGHT = 26

/** Pebbles grow with the minutes read, up to an hour and a half. */
function pebbleSize(minutes: number, cell: number): number {
  return Math.round((9 + 11 * Math.sqrt(Math.min(minutes, 90) / 90)) * (cell / MAX_CELL))
}

/** Less than a minute doesn't count, here as in the streak. */
function wasRead(day: CalendarDay): boolean {
  return day.minutes >= 1
}

function timeRead(day: CalendarDay): string {
  return wasRead(day) ? formatMinutes(day.minutes) : 'No reading'
}

interface YearSectionProps {
  year: number
  stats: { calendar: YearCalendar; days: number; minutes: number; shares: BookShare[] }
  sessions: Session[]
  /** The book whose days are coloured, or 'all'. */
  focus: string
  onFocus: (book: string) => void
  books: Map<string, LibraryBook>
  scheme: ColorScheme
}

/** Every day of the year as a pebble. Pointing at one names it; picking one shows what was read. */
export function YearSection({
  year,
  stats,
  sessions,
  focus,
  onFocus,
  books,
  scheme,
}: YearSectionProps) {
  const { calendar } = stats
  const named = stats.shares.filter((s): s is BookShare & { book: string } => s.book !== null)
  const legend = [
    { id: 'all', name: 'All books', color: 'var(--haze)' },
    ...named.map((s) => ({
      id: s.book,
      name: bookName(s.book, books),
      color: bookColor(books.get(s.book), scheme),
    })),
  ]
  const focusColor = legend.find((l) => l.id === focus)?.color ?? 'var(--haze)'

  const [measure, width] = useElementWidth<HTMLDivElement>()
  const touch = useTouchScreen()
  const phone = usePhoneLayout()
  const fit = Math.floor((width - LABEL_WIDTH) / calendar.weeks.length)
  const cell =
    touch || phone
      ? Math.max(TOUCH_CELL, fit)
      : width
        ? Math.max(MIN_CELL, Math.min(MAX_CELL, fit))
        : MAX_CELL

  const days = useMemo(
    () => calendar.weeks.flat().filter((d): d is CalendarDay => d !== null && !d.future),
    [calendar],
  )
  const [picked, setPicked] = useState<string | null>(null)
  // Until a day is picked, the last one with reading.
  const chosen = days.find((d) => d.key === picked) ?? days.findLast(wasRead) ?? null

  const box = useRef<HTMLDivElement>(null)
  const [tip, setTip] = useState<{ day: CalendarDay; x: number; y: number; at: number } | null>(
    null,
  )
  /** Names the day under the pointer (or the focus), or nothing. */
  const pointAt = useCallback(
    (target: EventTarget | null) => {
      const el = target instanceof Element ? target.closest<HTMLElement>('button[data-day]') : null
      const day = el && days.find((d) => d.key === el.dataset.day)
      if (!day || !box.current) {
        setTip(null)
        return
      }
      const rect = el.getBoundingClientRect()
      const around = box.current.getBoundingClientRect()
      const x = rect.left + rect.width / 2 - around.left
      setTip({ day, x, y: around.bottom - rect.top, at: x / around.width })
    },
    [days],
  )

  const step = (by: number) => {
    const next = chosen && days[days.indexOf(chosen) + by]
    if (!next) return
    setPicked(next.key)
    const el = box.current?.querySelector<HTMLElement>(`[data-day="${next.key}"]`)
    if (el) bringIntoView(el)
  }

  return (
    <section aria-labelledby="year-heading" className={styles.year}>
      <div className={styles.sectionHeader}>
        <h2 id="year-heading" className={styles.sectionTitle}>
          Every day you read
        </h2>
        {named.length > 0 && (
          <div role="radiogroup" aria-label="Show a book" className={styles.legend}>
            {legend.map((l) => (
              <button
                key={l.id}
                type="button"
                role="radio"
                aria-checked={l.id === focus}
                className={styles.legendItem}
                onClick={() => onFocus(l.id)}
              >
                <span className={styles.legendPebble} style={{ background: l.color }} />
                <span className={styles.legendName}>{l.name}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <p className={styles.sectionHint}>
        Each pebble is a day. Bigger pebbles mean more minutes. Pick a day to see what you read.
      </p>
      <div ref={box} className={styles.calendarBox}>
        <div
          ref={measure}
          className={styles.calendarScroll}
          onPointerOver={(e) => e.pointerType !== 'touch' && pointAt(e.target)}
          onPointerLeave={() => setTip(null)}
          onFocus={(e) => e.target.matches(':focus-visible') && pointAt(e.target)}
          onBlur={() => setTip(null)}
          // The tooltip stays with the focused day, and otherwise goes: another day is there now.
          onScroll={(e) => pointAt(e.currentTarget.querySelector('[data-day]:focus-visible'))}
        >
          <Calendar
            calendar={calendar}
            label={`Reading days in ${year}: ${pluralize(stats.days, 'day')}, ${hoursPhrase(stats.minutes)} in total`}
            cell={cell}
            focus={focus}
            focusColor={focusColor}
            books={books}
            chosen={chosen?.key ?? null}
            onPick={setPicked}
          />
        </div>
        {tip && (
          <div
            className={styles.dayTip}
            aria-hidden="true"
            // Slides from left- to right-aligned across the calendar, so it never sticks out.
            style={{
              left: tip.x,
              bottom: tip.y + 6,
              transform: `translateX(${-Math.min(1, Math.max(0, tip.at)) * 100}%)`,
            }}
          >
            <strong>{timeRead(tip.day)}</strong>
            <span>{fullDay.format(tip.day.date)}</span>
            {wasRead(tip.day) && tip.day.book && <span>{bookName(tip.day.book, books)}</span>}
          </div>
        )}
      </div>
      {chosen && (
        <DayPanel
          day={chosen}
          sessions={sessions}
          books={books}
          onPrevious={chosen === days[0] ? undefined : () => step(-1)}
          onNext={chosen === days[days.length - 1] ? undefined : () => step(1)}
        />
      )}
    </section>
  )
}

/** Scrolls the calendar sideways, and nothing else, until a day is in it. */
function bringIntoView(day: HTMLElement) {
  const scroller = day.closest(`.${styles.calendarScroll}`)
  if (!scroller) return
  const { left, right } = day.getBoundingClientRect()
  const around = scroller.getBoundingClientRect()
  const margin = 40
  if (left < around.left + margin) scroller.scrollLeft += left - around.left - margin
  else if (right > around.right - margin) scroller.scrollLeft += right - around.right + margin
}

const ARROWS: Record<string, number> = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 }

/** The pebbles themselves. Apart from the rest, so that hovering doesn't draw the year again. */
const Calendar = memo(function Calendar({
  calendar,
  label,
  cell,
  focus,
  focusColor,
  books,
  chosen,
  onPick,
}: {
  calendar: YearCalendar
  label: string
  cell: number
  focus: string
  focusColor: string
  books: Map<string, LibraryBook>
  chosen: string | null
  onPick: (key: string) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  // Where the year doesn't fit, it scrolls; start with today in view.
  useEffect(() => {
    const scroller = ref.current?.parentElement
    const today = ref.current?.querySelector<HTMLElement>('[data-today]')
    if (!scroller || !today) return
    scroller.scrollLeft = Math.max(0, today.offsetLeft - scroller.clientWidth + cell * 3)
  }, [cell])

  const onKeyDown = (e: KeyboardEvent) => {
    const by = ARROWS[e.key]
    if (!by || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
    const all = Array.from(ref.current?.querySelectorAll<HTMLElement>('button[data-day]') ?? [])
    const next = all[all.indexOf(e.target as HTMLElement) + by]
    e.preventDefault()
    if (!next) return
    bringIntoView(next)
    next.focus({ preventScroll: true })
  }

  // One stop for the Tab key, from where the arrows go to the other days.
  const last = calendar.weeks.flat().findLast((d) => d && !d.future)?.key
  const tabStop = chosen ?? last

  const pebble = (day: CalendarDay | null, index: number) => {
    if (!day) return <span key={index} className={styles.day} />
    const today = day.today ? '' : undefined
    if (day.future) {
      return (
        <span key={day.key} className={styles.day}>
          <span className={styles.dot} data-future="" />
        </span>
      )
    }
    const highlighted = focus === 'all' || day.book === focus
    const size = pebbleSize(day.minutes, cell)
    const book = wasRead(day) && day.book ? `, ${bookName(day.book, books)}` : ''
    return (
      <button
        key={day.key}
        type="button"
        className={styles.day}
        data-day={day.key}
        data-today={today}
        aria-label={`${fullDay.format(day.date)}: ${timeRead(day)}${book}`}
        aria-pressed={day.key === chosen}
        tabIndex={day.key === tabStop ? 0 : -1}
        onClick={() => onPick(day.key)}
      >
        {wasRead(day) ? (
          <span
            className={styles.dayPebble}
            data-muted={highlighted ? undefined : ''}
            style={{
              width: size,
              height: size,
              borderRadius: PEBBLES[day.date.getDate() % PEBBLES.length],
              background: highlighted ? focusColor : undefined,
            }}
          />
        ) : (
          <span className={styles.dot} data-today={today} />
        )}
      </button>
    )
  }

  return (
    <div
      ref={ref}
      role="group"
      aria-label={label}
      className={styles.calendar}
      style={{ '--cell': `${cell}px` } as CSSProperties}
      onKeyDown={onKeyDown}
    >
      {calendar.months.map((m) => (
        <span
          key={m.month}
          className={styles.month}
          style={{ left: LABEL_WIDTH + m.column * cell }}
          aria-hidden="true"
        >
          {MONTHS[m.month]}
        </span>
      ))}
      {NAMED_ROWS.map(({ row, name }) => (
        <span
          key={row}
          className={styles.weekday}
          style={{ top: LABEL_HEIGHT + row * cell, lineHeight: `${cell}px` }}
          aria-hidden="true"
        >
          {name}
        </span>
      ))}
      {calendar.weeks.map((week, w) => (
        <div key={w} className={styles.week}>
          {week.map(pebble)}
        </div>
      ))}
    </div>
  )
})

/** What was read on one day, with the days before and after a press away. */
function DayPanel({
  day,
  sessions,
  books,
  onPrevious,
  onNext,
}: {
  day: CalendarDay
  sessions: Session[]
  books: Map<string, LibraryBook>
  onPrevious?: () => void
  onNext?: () => void
}) {
  const read = useMemo(() => (wasRead(day) ? dayBooks(sessions, day.key) : []), [sessions, day])
  return (
    <div className={styles.dayPanel} role="group" aria-label="The chosen day">
      <div className={styles.dayHeader}>
        <IconButton label="Previous day" disabled={!onPrevious} onClick={onPrevious}>
          <ChevronLeft size={20} strokeWidth={1.8} aria-hidden="true" />
        </IconButton>
        <div aria-live="polite">
          <h3>{fullDay.format(day.date)}</h3>
          <p>{timeRead(day)}</p>
        </div>
        <IconButton label="Next day" disabled={!onNext} onClick={onNext}>
          <ChevronRight size={20} strokeWidth={1.8} aria-hidden="true" />
        </IconButton>
      </div>
      {read.length > 0 && (
        <ul className={styles.dayBooks}>
          {read.map((r) => {
            const book = books.get(r.book)
            const [from, to] = [formatPercent(r.from), formatPercent(r.to)]
            return (
              <li key={r.book} className={styles.dayBook}>
                {book ? (
                  <Cover entry={book.entry} title={book.title} authors={book.authors} width={32} />
                ) : (
                  <span className={styles.otherCover} aria-hidden="true" />
                )}
                <div className={styles.dayBookText}>
                  <div className={styles.dayBookName}>{bookName(r.book, books)}</div>
                  <div className={styles.dayBookHint}>
                    {r.times.map((t) => formatTimeRange(t.start, t.end)).join(', ')}
                    {r.to > r.from && from !== to && ` · ${from} to ${to}`}
                  </div>
                </div>
                <span className={styles.bookTime}>
                  {r.minutes < 1 ? 'Under 1 min' : formatMinutes(r.minutes)}
                </span>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
