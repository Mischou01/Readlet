import { ExternalLink } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Button } from '../components/Button'
import { Popover } from '../components/Popover'
import {
  cleanWord,
  lookUpOnline,
  wikipediaPage,
  wiktionaryPage,
  type DefinitionGroup,
} from '../lib/dictionary'
import { formatFileSize, formatLanguage } from '../lib/format'
import { api, toAppError } from '../lib/ipc'
import type { LookedUp } from '../lib/types'
import { useDictionaries } from '../state/dictionaries'
import { usePreferences } from '../state/preferences'
import styles from './reader.module.css'

/** What fits without scrolling far; "Show all" has the rest. */
const FIRST_GROUPS = 4
const FIRST_DEFINITIONS = 3

interface DefinitionPopoverProps {
  anchor: DOMRect
  docked: boolean
  selection: string
  language: string | null
  onOpenExternal: (url: string) => void
  onClose: () => void
}

/**
 * What a word means: from the dictionaries on this device, and from Wiktionary if they don't have
 * it. The first online lookup asks before anything is sent.
 */
export function DefinitionPopover(props: DefinitionPopoverProps) {
  const { anchor, docked, selection, language, onOpenExternal, onClose } = props
  const word = cleanWord(selection)
  const [found, setFound] = useState<LookedUp | null>(null)
  // Looks again once a dictionary was downloaded from here.
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let current = true
    api.lookUpWord(word, language).then(
      (result) => current && setFound(result),
      (e: unknown) => {
        console.warn('looking a word up failed', toAppError(e))
        if (current) setFound({ entries: [], language: null, download: null })
      },
    )
    return () => {
      current = false
    }
  }, [word, language, attempt])

  const from = found?.language
  // "Dunes" is under "dune" everywhere.
  const page = found?.entries[0]?.word ?? word
  return (
    <Popover
      anchor={anchor}
      placement="below"
      label={`Definition of ${word}`}
      docked={docked}
      onClose={onClose}
    >
      <div className={styles.panel}>
        <h2>{word}</h2>
        {found &&
          (found.entries.length > 0 ? (
            <>
              <Definitions
                key={attempt}
                word={word}
                groups={found.entries}
                // Said only when it's not what the reader would expect.
                note={
                  from && language && !language.toLowerCase().startsWith(from)
                    ? `From the ${formatLanguage(from)} dictionary`
                    : null
                }
              />
            </>
          ) : (
            <OnlineDefinition
              word={word}
              language={language}
              onClose={onClose}
              offer={
                found.download && (
                  <DownloadOffer
                    dictionary={found.download}
                    onDone={() => {
                      setFound(null)
                      setAttempt((n) => n + 1)
                    }}
                  />
                )
              }
            />
          ))}
        <div className={styles.panelLinks}>
          <button type="button" onClick={() => onOpenExternal(wiktionaryPage(page, from))}>
            Wiktionary
            <ExternalLink size={14} strokeWidth={1.8} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => onOpenExternal(wikipediaPage(page, from ?? language))}
          >
            Wikipedia
            <ExternalLink size={14} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </div>
      </div>
    </Popover>
  )
}

function Definitions({
  word,
  groups,
  note,
}: {
  word: string
  groups: DefinitionGroup[]
  note?: string | null
}) {
  const [all, setAll] = useState(false)
  const shown = all ? groups : groups.slice(0, FIRST_GROUPS)
  const more =
    groups.length > FIRST_GROUPS || shown.some((g) => g.definitions.length > FIRST_DEFINITIONS)
  return (
    <>
      {note && <p className={styles.definitionNote}>{note}</p>}
      {shown.map((g, i) => (
        <div key={i} className={styles.definitionGroup}>
          {(g.word ?? g.partOfSpeech) && (
            <h3>
              {/* "ran" is explained under "run". */}
              {g.word && g.word !== word && <span data-selectable>{g.word}</span>} {g.partOfSpeech}
            </h3>
          )}
          <ol>
            {(all ? g.definitions : g.definitions.slice(0, FIRST_DEFINITIONS)).map((d, j) => (
              <li key={j} data-selectable>
                {d}
              </li>
            ))}
          </ol>
        </div>
      ))}
      {more && !all && (
        <Button variant="quiet" size="small" onClick={() => setAll(true)}>
          Show all meanings
        </Button>
      )}
    </>
  )
}

/** For a language Readlet has a dictionary for that isn't on this device yet. */
function DownloadOffer({
  dictionary,
  onDone,
}: {
  dictionary: NonNullable<LookedUp['download']>
  onDone: () => void
}) {
  const bytes = useDictionaries((s) => s.downloading[dictionary.id])
  const language = formatLanguage(dictionary.language)
  return (
    <div className={styles.offer}>
      <p>
        {dictionary.language === 'en'
          ? 'This word isn’t in the dictionary that comes with Readlet. The full English one has far more words.'
          : `Get the ${language} dictionary to look words up without the internet.`}
      </p>
      <Button
        size="small"
        disabled={bytes !== undefined}
        onClick={() => {
          void useDictionaries
            .getState()
            .download(dictionary)
            .then((done) => done && onDone())
        }}
      >
        {bytes === undefined
          ? `Download (${formatFileSize(dictionary.bytes)})`
          : `Downloading… ${Math.floor((bytes / dictionary.bytes) * 100)}%`}
      </Button>
    </div>
  )
}

type OnlineState =
  | { status: 'ask' }
  | { status: 'loading' }
  | { status: 'done'; groups: DefinitionGroup[] }
  | { status: 'error'; message: string }

function OnlineDefinition({
  word,
  language,
  onClose,
  offer,
}: Pick<DefinitionPopoverProps, 'language' | 'onClose'> & {
  word: string
  /** What else could be done, shown unless there's a definition after all. */
  offer: ReactNode
}) {
  const allowed = usePreferences((s) => s.prefs.onlineDictionary)
  const update = usePreferences((s) => s.update)
  const [state, setState] = useState<OnlineState>(() =>
    allowed ? { status: 'loading' } : { status: 'ask' },
  )

  // Runs once per lookup: the result changes the status, which ends it.
  useEffect(() => {
    if (state.status !== 'loading') return
    const controller = new AbortController()
    lookUpOnline(word, language, controller.signal).then(
      (groups) => setState({ status: 'done', groups }),
      (e: unknown) => {
        if (!controller.signal.aborted) {
          setState({ status: 'error', message: e instanceof Error ? e.message : String(e) })
        }
      },
    )
    return () => controller.abort()
  }, [state.status, word, language])

  if (state.status === 'ask') {
    return (
      <>
        {offer}
        <p style={{ marginTop: 8 }}>
          Look this word up on Wiktionary? Readlet will send “{word}” to Wikimedia. Nothing else
          leaves your device.
        </p>
        <div className={styles.panelActions}>
          <Button variant="quiet" size="small" onClick={onClose}>
            Not now
          </Button>
          <Button size="small" onClick={() => setState({ status: 'loading' })}>
            Just this once
          </Button>
          <Button
            variant="primary"
            size="small"
            onClick={() => {
              update({ onlineDictionary: true })
              setState({ status: 'loading' })
            }}
          >
            Always look up
          </Button>
        </div>
      </>
    )
  }
  if (state.status === 'done' && state.groups.length > 0) {
    return <Definitions word={word} groups={state.groups} note="From Wiktionary" />
  }
  return (
    <>
      {state.status !== 'loading' && offer}
      <p style={{ marginTop: 8, color: 'var(--haze)' }}>
        {state.status === 'loading'
          ? 'Looking it up…'
          : state.status === 'error'
            ? `Couldn’t reach Wiktionary (${state.message}). Check your connection and try again.`
            : 'Wiktionary has no entry for this word.'}
      </p>
    </>
  )
}
