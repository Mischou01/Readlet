import { useId, useState, type FormEvent } from 'react'
import { Button } from '../components/Button'
import { Dialog } from '../components/Dialog'
import fields from '../components/fields.module.css'
import { dayKey } from '../lib/format'
import { useToday } from '../lib/hooks'
import { newId } from '../lib/ids'
import { api, toAppError } from '../lib/ipc'
import type { Reading } from '../lib/types'
import { useLibrary } from '../state/library'
import { showError } from '../state/toasts'
import styles from './details.module.css'
import { parseDay } from './readings'

interface ReadingDialogProps {
  fingerprint: string
  /** Null to add one from the past. */
  reading: Reading | null
  onClose: () => void
}

/** When a book was started and finished. Either can be left blank. */
export function ReadingDialog({ fingerprint, reading, onClose }: ReadingDialogProps) {
  const id = useId()
  const day = (ms: number | null | undefined) => (ms == null ? '' : dayKey(ms))
  const [started, setStarted] = useState(day(reading?.startedAt))
  const [finished, setFinished] = useState(day(reading?.finishedAt))
  const [saving, setSaving] = useState(false)
  const today = dayKey(useToday().getTime())
  const inProgress = reading !== null && !reading.finished

  const startedAt = parseDay(started)
  const finishedAt = parseDay(finished)
  const problem =
    startedAt === undefined || finishedAt === undefined
      ? 'Enter dates as year-month-day, like 2024-03-09.'
      : started > today || finished > today
        ? 'That day hasn’t come yet.'
        : startedAt !== null && finishedAt !== null && startedAt > finishedAt
          ? 'It can’t be finished before it’s started.'
          : null

  const save = async (deleted = false) => {
    if (saving || (problem && !deleted)) return
    setSaving(true)
    // A day that wasn't changed keeps its time.
    const time = (text: string, was: number | null | undefined, now: number | null | undefined) =>
      text === day(was) ? was : now
    try {
      const record = await api.putReading(fingerprint, {
        id: reading?.id ?? newId(),
        startedAt: time(started, reading?.startedAt, startedAt),
        finishedAt: time(finished, reading?.finishedAt, finishedAt),
        deleted,
      })
      useLibrary.getState().putRecord(record)
      onClose()
    } catch (e) {
      showError(toAppError(e).message)
      setSaving(false)
    }
  }

  const field = (label: string, value: string, onChange: (day: string) => void) => (
    <div>
      <label className={fields.label} htmlFor={`${id}-${label}`}>
        {label}
      </label>
      <input
        id={`${id}-${label}`}
        type="date"
        className={fields.textInput}
        value={value}
        max={today}
        placeholder="YYYY-MM-DD"
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  )

  return (
    <Dialog
      title={reading ? 'Reading dates' : 'Add a past reading'}
      description={
        inProgress ? undefined : 'It counts toward the goal of the year you finished it in.'
      }
      onClose={onClose}
      actions={
        <>
          {reading && !inProgress && (
            <Button
              variant="danger"
              size="small"
              disabled={saving}
              onClick={() => void save(true)}
              style={{ marginRight: 'auto' }}
            >
              Delete
            </Button>
          )}
          <Button variant="quiet" size="small" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="small"
            disabled={saving || problem !== null}
            onClick={() => void save()}
          >
            Save
          </Button>
        </>
      }
    >
      <form
        className={styles.form}
        style={{ marginTop: 16 }}
        onSubmit={(e: FormEvent) => {
          e.preventDefault()
          void save()
        }}
      >
        {field('Started', started, setStarted)}
        {!inProgress && field('Finished', finished, setFinished)}
        {problem && (
          <p className={styles.hint} role="alert">
            {problem}
          </p>
        )}
        {/* Enter saves: with two fields that takes a submit button. */}
        <button type="submit" hidden />
      </form>
    </Dialog>
  )
}
