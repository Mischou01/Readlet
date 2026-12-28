import { ChevronDown, SlidersVertical } from 'lucide-react'
import { useMemo, useState } from 'react'
import { AppHeader } from '../components/AppHeader'
import { AuraField } from '../components/AuraField'
import { IconButton } from '../components/Button'
import { Cover } from '../components/Cover'
import { MenuButton } from '../components/Menu'
import { dayKey, formatMinutes, pluralize } from '../lib/format'
import { useToday } from '../lib/hooks'
import type { Session, YearlyGoal } from '../lib/types'
import type { LibraryBook } from '../library/model'
import { finishedInYear } from '../library/readings'
import { useApp } from '../state/app'
import { useAllBooks, useLibrary } from '../state/library'
import { useDailyGoal, useStats, useYearlyGoal } from '../state/stats'
import { useAuraFor, useColorScheme, type ColorScheme } from '../theme/aura'
import { GoalDialog } from './GoalDialog'
import { PEBBLES, bookColor, bookName, hoursPhrase } from './shared'
import {
  averageMinutesPerReadingDay,
  currentStreak,
  dayTotals,
  favouriteTimeOfDay,
  inYear,
  longestStreak,
  STREAK_MINUTES,
  readingDays,
  topBooks,
  totalMinutes,
  weekDays,
  wordsPerMinute,
  yearCalendar,
  yearsRead,
  type BookShare,
  type DayTotal,
} from './stats'
import styles from './stats.module.css'
import { YearSection } from './YearSection'

const weekdayShort = new Intl.DateTimeFormat(undefined, { weekday: 'short' })
/** Books named in the legend and the per-book list; the rest are grouped. */
const NAMED_BOOKS = 4

/** `pastYear` is null for the current year, here and below. */
function headline(
  minutes: number,
  goal: YearlyGoal,
  finished: number,
  pastYear: number | null,
): string {
  if (minutes < 1 && finished === 0) return 'Your reading year starts with the next page.'
  const time = pastYear
    ? `You read for ${hoursPhrase(minutes)} in ${pastYear}`
    : `You’ve read for ${hoursPhrase(minutes)} this year`
  if (goal.unit === 'books') {
    return `${time} and finished ${finished} of the ${pluralize(goal.target, 'book')} you set out to read.`
  }
  const share = Math.round((minutes / goal.target) * 100)
  return `${time}, ${share}% of the ${hoursPhrase(goal.target)} you set out to read.`
}

export function StatsView() {
  const sessions = useStats((s) => s.sessions)
  const loaded = useStats((s) => s.loaded)
  const dailyGoal = useDailyGoal()
  const books = useAllBooks()
  const scheme = useColorScheme()
  const setSettingsOpen = useApp((s) => s.setSettingsOpen)
  const today = useToday()
  const [pastYear, setPastYear] = useState<number | null>(null)
  const year = pastYear ?? today.getFullYear()
  const yearlyGoal = useYearlyGoal(pastYear ?? undefined)
  const [goalOpen, setGoalOpen] = useState(false)

  const byFingerprint = useMemo(
    () => new Map(books.map((b) => [b.fingerprint, b] as const)),
    [books],
  )
  const stats = useMemo(() => {
    const thisYear = inYear(sessions, year)
    const lastYear = inYear(sessions, year - 1)
    const totals = dayTotals(sessions)
    return {
      totals,
      years: yearsRead(totals, today),
      minutes: totalMinutes(thisYear),
      streak: currentStreak(totals, today),
      longest: longestStreak(totals, year, today),
      wpm: wordsPerMinute(thisYear),
      wpmLastYear: wordsPerMinute(lastYear),
      average: averageMinutesPerReadingDay(totals, year),
      days: readingDays(totals, year),
      favourite: favouriteTimeOfDay(thisYear),
      shares: topBooks(thisYear, NAMED_BOOKS),
      latestBook: thisYear.reduce<Session | null>((a, b) => (a && a.end >= b.end ? a : b), null)
        ?.book,
      calendar: yearCalendar(totals, year, today),
    }
  }, [sessions, year, today])
  // From the reading data rather than the books: one deleted since was read all the same.
  const records = useLibrary((s) => s.records)
  const finished = useMemo(() => finishedInYear(Object.values(records), year), [records, year])

  /** The book the calendar highlights; defaults to the one read most recently. */
  const [picked, setPicked] = useState<string | 'all' | null>(null)
  const recent = stats.shares.find((s) => s.book === stats.latestBook)?.book ?? 'all'
  const focus = picked ?? recent
  const focusBook = focus === 'all' ? null : (byFingerprint.get(focus) ?? null)
  useAuraFor(focusBook?.entry.palette)

  const streak = pastYear ? stats.longest : stats.streak

  const goalValue = yearlyGoal.unit === 'books' ? finished : stats.minutes
  const goalLabel =
    yearlyGoal.unit === 'books'
      ? `of ${pluralize(yearlyGoal.target, 'book')}`
      : `of ${formatMinutes(yearlyGoal.target)}`

  const actions = (
    <IconButton glass label="Settings" onClick={() => setSettingsOpen(true)}>
      <SlidersVertical size={19} strokeWidth={1.8} aria-hidden="true" />
    </IconButton>
  )

  return (
    <div className={styles.page} data-refreshable>
      <AuraField placement="top" />
      <AppHeader section="stats" actions={actions} />
      <main className={styles.main}>
        <section aria-label="Summary" className={styles.summary}>
          <div className={styles.summaryText}>
            {stats.years.length > 1 ? (
              <MenuButton
                label="Choose a year"
                title="Choose a year"
                className={styles.yearButton}
                items={stats.years.map((y) => ({
                  id: String(y),
                  label: String(y),
                  checked: y === year,
                  onSelect: () => {
                    setPastYear(y === today.getFullYear() ? null : y)
                    setPicked(null)
                  },
                }))}
              >
                {pastYear ?? `${year} so far`}
                <ChevronDown size={16} strokeWidth={1.8} aria-hidden="true" />
              </MenuButton>
            ) : (
              <p className={styles.eyebrow}>{year} so far</p>
            )}
            <h1 className={styles.headline}>
              {loaded ? headline(stats.minutes, yearlyGoal, finished, pastYear) : ' '}
            </h1>
            <div className={styles.figures}>
              <div>
                <div className={styles.pebbleRow} aria-hidden="true">
                  {streak === 0 ? (
                    <span className={styles.pebble} data-off="" />
                  ) : (
                    Array.from({ length: Math.min(streak, 14) }, (_, i) => (
                      <span
                        key={i}
                        className={styles.pebble}
                        style={{ borderRadius: PEBBLES[i % PEBBLES.length] }}
                      />
                    ))
                  )}
                </div>
                <div className={styles.figureLabel}>
                  {streak > 0 ? `${streak}-day streak` : 'No streak right now'}
                </div>
                <div className={styles.figureHint}>
                  {pastYear ? `Your longest in ${pastYear}` : streakHint(streak, stats.longest)}
                </div>
              </div>
              <Figure
                value={stats.wpm ?? '–'}
                label="Words a minute"
                hint={wpmHint(stats.wpm, stats.wpmLastYear, pastYear)}
              />
              <Figure
                value={stats.average ?? '–'}
                label="Minutes on a reading day"
                hint={
                  stats.favourite
                    ? `Mostly in the ${stats.favourite}`
                    : stats.days
                      ? `Across ${pluralize(stats.days, 'reading day')}`
                      : 'No reading days yet'
                }
              />
            </div>
          </div>
          <GoalRing
            value={goalValue}
            target={yearlyGoal.target}
            label={goalLabel}
            display={yearlyGoal.unit === 'books' ? String(finished) : formatHours(stats.minutes)}
            onChange={pastYear ? undefined : () => setGoalOpen(true)}
          />
        </section>

        <YearSection
          key={year}
          year={year}
          stats={stats}
          sessions={sessions}
          focus={focus}
          onFocus={setPicked}
          books={byFingerprint}
          scheme={scheme}
        />

        <div className={styles.columns}>
          {!pastYear && <WeekSection totals={stats.totals} today={today} goal={dailyGoal} />}
          <BooksSection
            shares={stats.shares}
            books={byFingerprint}
            scheme={scheme}
            pastYear={pastYear}
          />
        </div>
      </main>
      {goalOpen && <GoalDialog onClose={() => setGoalOpen(false)} />}
    </div>
  )
}

function formatHours(minutes: number): string {
  return minutes < 60 ? `${Math.round(minutes)}m` : `${Math.round(minutes / 60)}h`
}

function streakHint(streak: number, longest: number): string {
  if (longest > streak) return `Your longest this year is ${pluralize(longest, 'day')}`
  if (streak > 1) return 'Your longest this year'
  if (streak === 1) return 'Read tomorrow to make it two'
  return `Read ${STREAK_MINUTES} minutes a day to start one`
}

function wpmHint(wpm: number | null, before: number | null, pastYear: number | null): string {
  if (wpm == null) return pastYear ? 'Too little reading to tell' : 'Shown after a few sessions'
  if (before == null || Math.abs(wpm - before) < 3) {
    return pastYear ? `Your pace in ${pastYear}` : 'Your pace this year'
  }
  return `${wpm > before ? 'Up' : 'Down'} from ${before} ${pastYear ? `in ${pastYear - 1}` : 'last year'}`
}

function Figure({ value, label, hint }: { value: number | string; label: string; hint: string }) {
  return (
    <div>
      <div className={styles.figureValue}>{value}</div>
      <div className={styles.figureLabel}>{label}</div>
      <div className={styles.figureHint}>{hint}</div>
    </div>
  )
}

function GoalRing({
  value,
  target,
  label,
  display,
  onChange,
}: {
  value: number
  target: number
  label: string
  display: string
  onChange?: () => void
}) {
  const r = 94
  const circumference = 2 * Math.PI * r
  const filled = Math.max(0, Math.min(1, value / target)) * circumference
  return (
    <div className={styles.ring}>
      <svg
        width="220"
        height="220"
        viewBox="0 0 220 220"
        role="img"
        aria-label={`Yearly goal: ${display} ${label}`}
      >
        <circle cx="110" cy="110" r={r} fill="none" stroke="var(--track)" strokeWidth="14" />
        {filled > 0 && (
          <circle
            cx="110"
            cy="110"
            r={r}
            fill="none"
            stroke="var(--accent)"
            strokeWidth="14"
            strokeLinecap="round"
            strokeDasharray={`${filled} ${circumference}`}
            transform="rotate(-90 110 110)"
            className={styles.ringFill}
          />
        )}
      </svg>
      <div className={styles.ringText}>
        <span className={styles.ringValue}>{display}</span>
        <span className={styles.ringLabel}>{label}</span>
        {onChange && (
          <button type="button" className={styles.ringButton} onClick={onChange}>
            Change goal
          </button>
        )}
      </div>
    </div>
  )
}

function WeekSection({
  totals,
  today,
  goal,
}: {
  totals: Map<string, DayTotal>
  today: Date
  goal: number
}) {
  const todayKey = today.getTime()
  const days = weekDays(today).map((date) => {
    const minutes = totals.get(dayKey(date.getTime()))?.minutes ?? 0
    return {
      date,
      minutes,
      isToday: date.getTime() === todayKey,
      future: date.getTime() > todayKey,
    }
  })
  const done = days.filter((d) => !d.future).reduce((sum, d) => sum + d.minutes, 0)
  const todayMinutes = Math.floor(days.find((d) => d.isToday)?.minutes ?? 0)
  const left = Math.max(0, goal - todayMinutes)
  const scale = Math.max(goal * 2, ...days.map((d) => d.minutes))
  const plot = 160
  const barHeight = (minutes: number) => Math.round((Math.min(minutes, scale) / scale) * plot)

  return (
    <section aria-labelledby="week-heading" className={styles.column}>
      <h2 id="week-heading" className={styles.sectionTitle}>
        This week
      </h2>
      <p className={styles.sectionHint}>
        {pluralize(Math.round(done), 'minute')} so far,{' '}
        {left > 0 ? `${left} to go for today` : 'today’s goal is done'}
      </p>
      <div className={styles.weekChart}>
        <div
          className={styles.goalLine}
          style={{ bottom: 24 + barHeight(goal) }}
          aria-hidden="true"
        >
          <span>Goal, {formatMinutes(goal)}</span>
        </div>
        <div className={styles.baseline} aria-hidden="true" />
        <ol className={styles.bars}>
          {days.map((d) => {
            const name = weekdayShort.format(d.date)
            const tip = d.future ? `${name}: still ahead` : `${name}: ${formatMinutes(d.minutes)}`
            return (
              <li key={d.date.getTime()} className={styles.barColumn} title={tip} aria-label={tip}>
                {d.isToday && <span className={styles.barValue}>{formatMinutes(d.minutes)}</span>}
                <span
                  className={styles.bar}
                  data-today={d.isToday ? '' : undefined}
                  style={{ height: d.future ? 0 : barHeight(d.minutes) }}
                />
                <span className={styles.barDay} data-today={d.isToday ? '' : undefined}>
                  {name}
                </span>
              </li>
            )
          })}
        </ol>
      </div>
    </section>
  )
}

function BooksSection({
  shares,
  books,
  scheme,
  pastYear,
}: {
  shares: BookShare[]
  books: Map<string, LibraryBook>
  scheme: ColorScheme
  pastYear: number | null
}) {
  const max = Math.max(1, ...shares.map((s) => s.minutes))
  return (
    <section aria-labelledby="books-heading" className={styles.column}>
      <h2 id="books-heading" className={styles.sectionTitle}>
        Time with each book
      </h2>
      <p className={styles.sectionHint}>
        {pastYear ? `In ${pastYear}` : 'This year'}, as a share of your reading time
      </p>
      {shares.length === 0 ? (
        <p className={styles.nothing}>Books you read this year will show up here.</p>
      ) : (
        <ul className={styles.bookList}>
          {shares.map((s) => {
            const book = s.book ? books.get(s.book) : undefined
            return (
              <li key={s.book ?? 'other'} className={styles.bookRow}>
                {book ? (
                  <Cover entry={book.entry} title={book.title} authors={book.authors} width={24} />
                ) : (
                  <span className={styles.otherCover} aria-hidden="true" />
                )}
                <span className={styles.bookName}>{bookName(s.book, books)}</span>
                <span className={styles.bookTrack} aria-hidden="true">
                  <span
                    style={{
                      width: `${Math.round((s.minutes / max) * 100)}%`,
                      background: s.book ? bookColor(book, scheme) : 'var(--haze)',
                    }}
                  />
                </span>
                <span className={styles.bookTime}>{formatMinutes(s.minutes)}</span>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
