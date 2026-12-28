// Changing highlights that exist already, from the page they're on or the list of them all.

import { api, toAppError } from '../lib/ipc'
import type { Annotation, BookRecord } from '../lib/types'
import { useLibrary } from '../state/library'
import { showError, useToasts } from '../state/toasts'

/** Saves an annotation change; false if it failed (the reader has been told). */
export async function applyChange(change: Promise<BookRecord>): Promise<boolean> {
  try {
    useLibrary.getState().putRecord(await change)
    return true
  } catch (e) {
    showError(toAppError(e).message)
    return false
  }
}

/** Saves a highlight again, with `patch` applied (an empty note removes the note). */
export function updateHighlight(
  fingerprint: string,
  annotation: Annotation,
  patch: Partial<Pick<Annotation, 'color' | 'note' | 'fromNote'>> = {},
): Promise<boolean> {
  const updated = { ...annotation, ...patch }
  return applyChange(
    api.putAnnotation(fingerprint, {
      id: updated.id,
      kind: 'highlight',
      cfi: updated.cfi,
      text: updated.text,
      color: updated.color,
      note: updated.note,
      fromNote: updated.fromNote || undefined,
      chapter: updated.chapter,
      fraction: updated.fraction,
    }),
  )
}

export async function removeHighlight(
  fingerprint: string,
  annotation: Annotation,
  message = 'Highlight removed',
) {
  if (!(await applyChange(api.deleteAnnotation(fingerprint, annotation.id)))) return
  useToasts.getState().show({
    message,
    action: { label: 'Undo', run: () => void updateHighlight(fingerprint, annotation) },
  })
}

/** Saves the note typed for a highlight. */
export function saveNote(fingerprint: string, annotation: Annotation, note: string) {
  if (note === (annotation.note ?? '')) return
  // A highlight that was only there for its note goes with it.
  if (!note && annotation.fromNote) void removeHighlight(fingerprint, annotation, 'Note removed')
  else void updateHighlight(fingerprint, annotation, { note })
}
