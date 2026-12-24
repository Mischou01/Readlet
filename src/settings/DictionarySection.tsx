import { Download } from 'lucide-react'
import { useEffect } from 'react'
import { Button } from '../components/Button'
import { FieldLabel, Switch } from '../components/Fields'
import { formatFileSize, formatLanguage } from '../lib/format'
import { useDictionaries } from '../state/dictionaries'
import { usePreferences } from '../state/preferences'
import styles from './settings.module.css'

/** The dictionaries on this device, and whether to look words up online too. */
export function DictionarySection() {
  const online = usePreferences((s) => s.prefs.onlineDictionary)
  const update = usePreferences((s) => s.update)
  const { dictionaries, downloading, load, download, remove } = useDictionaries()
  useEffect(() => void load(), [load])

  return (
    <section>
      <FieldLabel>Dictionary</FieldLabel>
      <p className={styles.hint}>
        A short English dictionary comes with Readlet. Fuller ones can be downloaded, and then work
        without the internet too.
      </p>
      <ul className={styles.dictionaries}>
        {dictionaries.map((d) => {
          const language = formatLanguage(d.language)
          const bytes = downloading[d.id]
          return (
            <li key={d.id}>
              <div>
                <p className={styles.subhead}>{language}</p>
                <p className={styles.hint} role={bytes === undefined ? undefined : 'status'}>
                  {bytes !== undefined
                    ? `Downloading… ${Math.floor((bytes / d.bytes) * 100)}%`
                    : d.outdated
                      ? `${d.name}, a newer version is available`
                      : `${d.name}, ${formatFileSize(d.bytes)}`}
                </p>
              </div>
              {(!d.installed || d.outdated) && (
                <Button
                  size="small"
                  icon={<Download size={16} strokeWidth={1.8} aria-hidden="true" />}
                  aria-label={`${d.installed ? 'Update' : 'Download'} the ${language} dictionary`}
                  disabled={bytes !== undefined}
                  onClick={() => void download(d)}
                >
                  {d.installed ? 'Update' : 'Download'}
                </Button>
              )}
              {d.installed && bytes === undefined && (
                <Button
                  size="small"
                  variant="quiet"
                  aria-label={`Remove the ${language} dictionary`}
                  onClick={() => void remove(d)}
                >
                  Remove
                </Button>
              )}
            </li>
          )
        })}
      </ul>
      <Switch
        label="Look up missing words online"
        hint="If a word isn’t in a dictionary on this device, sends it to Wiktionary (Wikimedia)."
        checked={online === true}
        onChange={(onlineDictionary) => update({ onlineDictionary })}
      />
      <p className={styles.hint}>
        Finding a book’s details sends its title, author or ISBN to Open Library, and only when you
        ask.
      </p>
    </section>
  )
}
