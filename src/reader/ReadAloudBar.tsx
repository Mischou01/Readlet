import { ChevronDown, Moon, Pause, Play, SkipBack, SkipForward, X } from 'lucide-react'
import { Cover } from '../components/Cover'
import { DialButton } from '../components/DialButton'
import { MenuButton, type MenuEntry } from '../components/Menu'
import { formatMinutes, formatTime, formatTimeLeft } from '../lib/format'
import { bookAuthors } from '../lib/text'
import type { BookEntry } from '../lib/types'
import styles from './readAloud.module.css'
import type { ReadAloud, SleepTimer } from './useReadAloud'

/** 0.5× to 2× is what the speech engines take. */
const SPEED_PRESETS = [0.75, 1, 1.25, 1.5, 2]
const SLEEP_PRESETS = [10, 15, 30, 45, 60]
/** Where the timer's slider starts from while there's no time set. */
const DEFAULT_SLEEP_MINUTES = 30

function sleepLabel(sleep: SleepTimer): string {
  if (sleep === 'off') return 'Sleep timer'
  return sleep === 'chapter' ? 'End of chapter' : `Until ${formatTime(sleep.at)}`
}

interface ReadAloudBarProps {
  readAloud: ReadAloud
  entry: BookEntry
  title: string
  chapter: string | undefined
  minutesLeft: number | null
}

/** "1×", "1.2×", "1.75×". */
function formatSpeed(speed: number): string {
  return `${Number(speed.toFixed(2))}×`
}

/** The read-aloud controls (ReadAloud mockup): chapter, transport, speed, voice and sleep timer. */
export function ReadAloudBar({ readAloud, entry, title, chapter, minutesLeft }: ReadAloudBarProps) {
  const { status, speed, voice, voices, sleep } = readAloud
  const sleepMinutes = typeof sleep === 'object' ? sleep.minutes : null
  const lang = (entry.language ?? 'en').split('-')[0]?.toLowerCase() ?? 'en'
  const matching = voices.filter((v) => v.language.toLowerCase().startsWith(lang))
  const voiceItems: MenuEntry[] = [
    {
      id: 'default',
      label: 'Default voice',
      checked: voice === null,
      onSelect: () => readAloud.setVoice(null),
    },
    ...(matching.length ? matching : voices).slice(0, 40).map((v) => ({
      id: v.name,
      // Android's network voices send the text to the engine's servers.
      label: `${v.language ? `${v.name} (${v.language})` : v.name}${v.variant === 'network' ? ', online' : ''}`,
      checked: v.name === voice,
      onSelect: () => readAloud.setVoice(v.name),
    })),
  ]

  if (status === 'error') {
    return (
      <div className={styles.bar} role="alert">
        <span className={styles.message}>{readAloud.error}</span>
        <button
          type="button"
          className={styles.icon}
          aria-label="Close read-aloud"
          onClick={readAloud.stop}
        >
          <X size={18} strokeWidth={2} aria-hidden="true" />
        </button>
      </div>
    )
  }

  const playing = status === 'playing' || status === 'loading'
  // Speech runs at roughly the speed of careful reading aloud; scale the estimate with the speed.
  const left = minutesLeft != null ? minutesLeft * (1.4 / speed) : null
  return (
    <div className={styles.bar} role="region" aria-label="Read-aloud controls">
      <Cover entry={entry} title={title} authors={bookAuthors(entry)} width={36} />
      <div className={styles.where}>
        <span className={styles.chapter}>{chapter ?? title}</span>
        <span className={styles.left}>{left != null ? formatTimeLeft(left, 'chapter') : ' '}</span>
      </div>
      <div className={styles.transport}>
        <button
          type="button"
          className={styles.icon}
          aria-label="Previous sentence"
          onClick={readAloud.previous}
        >
          <SkipBack size={20} strokeWidth={1.8} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={styles.play}
          aria-label={playing ? 'Pause' : 'Play'}
          onClick={readAloud.toggle}
        >
          {playing ? (
            <Pause size={20} fill="currentColor" strokeWidth={0} aria-hidden="true" />
          ) : (
            <Play size={20} fill="currentColor" strokeWidth={0} aria-hidden="true" />
          )}
        </button>
        <button
          type="button"
          className={styles.icon}
          aria-label="Next sentence"
          onClick={readAloud.next}
        >
          <SkipForward size={20} strokeWidth={1.8} aria-hidden="true" />
        </button>
      </div>
      <span className={styles.divider} aria-hidden="true" />
      <div className={styles.options}>
        <DialButton
          label="Speed"
          display={formatSpeed(speed)}
          value={speed}
          min={0.5}
          max={2}
          step={0.05}
          onChange={readAloud.setSpeed}
          presets={SPEED_PRESETS.map((s) => ({
            label: formatSpeed(s),
            checked: s === speed,
            onSelect: () => readAloud.setSpeed(s),
          }))}
          className={styles.speed}
        >
          {formatSpeed(speed)}
        </DialButton>
        <MenuButton label="Voice" items={voiceItems} className={styles.text} align="end">
          <span className={styles.avatar} aria-hidden="true">
            {(voice ?? 'D').charAt(0).toUpperCase()}
          </span>
          <span className={styles.voiceName}>{voice ?? 'Default voice'}</span>
          <ChevronDown size={15} strokeWidth={1.8} aria-hidden="true" />
        </MenuButton>
        <DialButton
          label="Sleep timer"
          display={
            sleepMinutes
              ? `${formatMinutes(sleepMinutes)}, ${sleepLabel(sleep).toLowerCase()}`
              : sleep === 'off'
                ? 'Off'
                : sleepLabel(sleep)
          }
          value={sleepMinutes ?? DEFAULT_SLEEP_MINUTES}
          min={5}
          max={120}
          step={5}
          onChange={readAloud.setSleep}
          presets={[
            { label: 'Off', checked: sleep === 'off', onSelect: () => readAloud.setSleep('off') },
            ...SLEEP_PRESETS.map((minutes) => ({
              label: formatMinutes(minutes),
              checked: minutes === sleepMinutes,
              onSelect: () => readAloud.setSleep(minutes),
            })),
            {
              label: 'End of chapter',
              checked: sleep === 'chapter',
              onSelect: () => readAloud.setSleep('chapter'),
            },
          ]}
          className={styles.text}
        >
          <Moon size={17} strokeWidth={1.8} aria-hidden="true" />
          {sleepLabel(sleep)}
        </DialButton>
      </div>
      <button
        type="button"
        className={`${styles.icon} ${styles.close}`}
        aria-label="Stop reading aloud"
        onClick={readAloud.stop}
      >
        <X size={18} strokeWidth={2} aria-hidden="true" />
      </button>
    </div>
  )
}
