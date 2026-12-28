// A book's reading history: when it was read, each time it was read. Pure, covered by
// readings.test.ts. The Rust core keeps it in step with the status (store/readings.rs).

import { dayKey, formatDay } from '../lib/format'
import type { BookRecord, Reading } from '../lib/types'

/** The readings that weren't deleted, oldest first; one in progress is last. */
export function liveReadings(record: BookRecord | null): Reading[] {
  return record?.readings?.filter((r) => !r.deleted) ?? []
}

/** When the book was last finished; 0 if it never was, or nobody knows when. */
export function lastFinishedAt(readings: readonly Reading[]): number {
  return Math.max(0, ...readings.filter((r) => r.finished).map((r) => r.finishedAt ?? 0))
}

/** How many books were finished in a year. One read twice counts twice. */
export function finishedInYear(records: Iterable<BookRecord>, year: number): number {
  let count = 0
  for (const record of records) {
    for (const { finished, finishedAt } of liveReadings(record)) {
      if (finished && finishedAt != null && new Date(finishedAt).getFullYear() === year) count += 1
    }
  }
  return count
}

/** "2 October – 14 November", "Finished 14 November", "Started yesterday" */
export function describeReading({ startedAt, finished, finishedAt }: Reading): string {
  // Within a sentence it's "yesterday", not "Yesterday".
  const inline = (ms: number) =>
    formatDay(ms).replace(/^(Today|Yesterday)$/, (d) => d.toLowerCase())
  if (!finished) return startedAt == null ? 'Reading now' : `Started ${inline(startedAt)}`
  if (finishedAt == null) return 'Finished, no date'
  if (startedAt == null) return `Finished ${inline(finishedAt)}`
  return dayKey(startedAt) === dayKey(finishedAt)
    ? `Read ${inline(finishedAt)}`
    : `${formatDay(startedAt)} – ${inline(finishedAt)}`
}

/** A date field's `YYYY-MM-DD` as a time: midday there, so it's that day in nearby time zones too.
 * Undefined if it isn't a date; null if it's blank. */
export function parseDay(text: string): number | null | undefined {
  if (!text.trim()) return null
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text.trim())
  if (!match) return undefined
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const date = new Date(year, month - 1, day, 12)
  return date.getMonth() === month - 1 && date.getDate() === day && year >= 1900
    ? date.getTime()
    : undefined
}
