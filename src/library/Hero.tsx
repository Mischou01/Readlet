import { BookOpen, Clock, Info, Play, Volume2, X } from 'lucide-react'
import { useRef } from 'react'
import { Button, IconButton } from '../components/Button'
import { Cover } from '../components/Cover'
import { ProgressBar } from '../components/Progress'
import { formatAuthors, formatPercent, formatTimeLeft } from '../lib/format'
import { usePhoneLayout } from '../lib/platform'
import { useApp } from '../state/app'
import { readPosition } from '../state/positions'
import { usePreferences } from '../state/preferences'
import { useToasts } from '../state/toasts'
import { paceFor } from '../stats/pace'
import { openBook, readAgain } from './actions'
import styles from './library.module.css'
import type { LibraryBook } from './model'
import { setStatusOf } from './shelves'
import type { Suggestion } from './suggest'

/** The book at the top of the library: the one being read, or a suggestion with others to pick. */
export function Hero({ pick, others }: { pick: Suggestion; others: Suggestion[] }) {
  const { book, kind } = pick
  const current = kind === 'current'
  const bytesPerMinute = usePreferences((s) => s.prefs.bytesPerMinute)
  const cover = useRef<HTMLButtonElement>(null)
  const again = kind === 'again'
  const started = book.fraction > 0 && !again
  const position = readPosition(book.fingerprint)
  const chapter = position?.label ?? book.record?.progress?.label
  const minutesLeft = position
    ? position.bytesLeftInSection / paceFor(bytesPerMinute, position.pace)
    : null
  const authors = formatAuthors(book.authors)
  const phone = usePhoneLayout()
  const open = () => {
    if (again) void readAgain(book, { from: cover.current })
    else openBook(book, { from: cover.current })
  }

  return (
    <div className={styles.heroBook}>
      <button
        ref={cover}
        type="button"
        className={styles.heroCoverButton}
        aria-label={again ? `Read ${book.title} again` : `Open ${book.title}`}
        onClick={open}
      >
        <Cover
          entry={book.entry}
          title={book.title}
          authors={book.authors}
          width={phone ? 112 : 210}
          large
        />
      </button>
      <div className={styles.heroText}>
        <div className={styles.heroHeading}>
          <p className={styles.eyebrow}>{pick.heading}</p>
          {/* The cover's button does the same for the keyboard and screen readers. */}
          <h1 className={styles.heroTitle} onClick={open}>
            {book.title}
          </h1>
          {authors && <p className={styles.heroAuthor}>{authors}</p>}
        </div>
        {((started && (chapter || minutesLeft != null)) || pick.why) && (
          <div className={styles.chips}>
            {started && chapter && (
              <span className={styles.chip}>
                <BookOpen size={16} strokeWidth={1.8} aria-hidden="true" />
                {chapter}
              </span>
            )}
            {started && current && minutesLeft != null && (
              <span className={styles.chip}>
                <Clock size={16} strokeWidth={1.8} aria-hidden="true" />
                {formatTimeLeft(minutesLeft, 'chapter')}
              </span>
            )}
            {pick.why && <span className={styles.chip}>{pick.why}</span>}
          </div>
        )}
        {started && (
          <div className={styles.heroProgress}>
            <ProgressBar value={book.fraction} label={`Progress in ${book.title}`} />
            <span className={styles.numeric}>{formatPercent(book.fraction)}</span>
          </div>
        )}
        <div className={styles.heroActions}>
          <Button
            variant="primary"
            icon={<Play size={18} fill="currentColor" aria-hidden="true" />}
            onClick={open}
          >
            {again ? 'Read again' : started ? 'Resume' : 'Start reading'}
          </Button>
          {current ? (
            <Button
              icon={<Volume2 size={18} strokeWidth={1.8} aria-hidden="true" />}
              onClick={() => openBook(book, { readAloud: true, from: cover.current })}
            >
              Read aloud
            </Button>
          ) : kind === 'stale' ? (
            <Button onClick={() => void setAside(book)}>Set aside</Button>
          ) : (
            <Button onClick={() => decline(book)}>Not now</Button>
          )}
          <IconButton
            glass
            className={styles.heroInfo}
            label="About this book"
            onClick={() => useApp.getState().showDetails(book.fingerprint)}
          >
            <Info size={19} strokeWidth={1.8} aria-hidden="true" />
          </IconButton>
        </div>
      </div>
      {!current && (
        <div className={styles.others}>
          {others.length > 0 && <span className={styles.othersLabel}>Or</span>}
          {others.map((o) => (
            <OtherSuggestion key={o.book.fingerprint} suggestion={o} />
          ))}
          <button type="button" className={styles.hideSuggestions} onClick={hideSuggestions}>
            Hide suggestions
          </button>
        </div>
      )}
    </div>
  )
}

function OtherSuggestion({ suggestion: { book, kind, why } }: { suggestion: Suggestion }) {
  const cover = useRef<HTMLButtonElement>(null)
  const again = kind === 'again'
  return (
    <div className={styles.other}>
      <button
        ref={cover}
        type="button"
        className={styles.otherOpen}
        aria-label={`${again ? 'Read again' : 'Open'}: ${book.title}. ${why}`}
        onClick={() => {
          if (again) void readAgain(book, { from: cover.current })
          else openBook(book, { from: cover.current })
        }}
      >
        <Cover entry={book.entry} title={book.title} authors={book.authors} width={34} />
        <span className={styles.otherText}>
          <strong>{book.title}</strong>
          <span className={styles.muted}>{why}</span>
        </span>
      </button>
      <IconButton
        label={`Not now: ${book.title}`}
        title="Not now"
        className={styles.otherDismiss}
        onClick={() => decline(book)}
      >
        <X size={15} aria-hidden="true" />
      </IconButton>
    </div>
  )
}

/** Turns a suggestion down for a while; the next one takes its place. */
function decline(book: LibraryBook) {
  const { prefs, update } = usePreferences.getState()
  const { declined } = prefs.suggestions
  update({ suggestions: { declined: { ...declined, [book.fingerprint]: Date.now() } } })
  useToasts.getState().show({
    message: `“${book.title}” won’t be suggested for a while`,
    action: { label: 'Undo', run: () => update({ suggestions: { declined } }) },
  })
}

async function setAside(book: LibraryBook) {
  if (!(await setStatusOf([book.fingerprint], 'setAside'))) return
  useToasts.getState().show({
    message: `“${book.title}” is set aside. Your place is kept.`,
    action: { label: 'Undo', run: () => void setStatusOf([book.fingerprint], 'reading') },
  })
}

function hideSuggestions() {
  const { update } = usePreferences.getState()
  update({ suggestions: { on: false } })
  useToasts.getState().show({
    message: 'Suggestions are off. You can turn them on again in Settings.',
    action: { label: 'Undo', run: () => update({ suggestions: { on: true } }) },
  })
}
