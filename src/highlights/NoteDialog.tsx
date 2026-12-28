import { useState } from 'react'
import { Button } from '../components/Button'
import { Dialog } from '../components/Dialog'
import fieldStyles from '../components/fields.module.css'

interface NoteDialogProps {
  quote: string
  initial: string
  onSave: (note: string) => void
  onClose: () => void
}

export function NoteDialog({ quote, initial, onSave, onClose }: NoteDialogProps) {
  const [note, setNote] = useState(initial)
  return (
    <Dialog
      title={initial ? 'Edit note' : 'Add a note'}
      onClose={onClose}
      actions={
        <>
          <Button variant="quiet" size="small" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" size="small" onClick={() => onSave(note.trim())}>
            Save
          </Button>
        </>
      }
    >
      <p className={fieldStyles.quote}>{quote}</p>
      <label className="visually-hidden" htmlFor="note-text">
        Note
      </label>
      <textarea
        id="note-text"
        className={fieldStyles.textArea}
        style={{ marginTop: 14 }}
        value={note}
        maxLength={20_000}
        placeholder="What does this make you think of?"
        onChange={(e) => setNote(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) onSave(note.trim())
        }}
      />
    </Dialog>
  )
}
