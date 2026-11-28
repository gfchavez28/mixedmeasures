import { notesApi, textCodingApi } from '@/lib/api'
import type { HistoryAction } from '@/hooks/useHistory'

/**
 * #1803 — Text Coding's undoable *Delete note*.
 *
 * Deleting a note ARCHIVES it (`DELETE …/text-coding/notes/{id}` sets
 * `is_archived`), so the inverse is a restore of the SAME note and redo archives
 * that note again — one note id through every step. The undo used to write a
 * NEW note with the old words: delete → undo → redo left the copy active beside
 * the archived original, and *Show archived* (#1761) listed both, so restoring
 * the original gave two identical notes.
 *
 * The note id is captured here when the entry is built (`undo-history.md`: an
 * entry captures its target at the act, never at replay).
 */
export function textNoteDeleteEntry(projectId: number, noteId: number, refresh: () => void): HistoryAction {
  return {
    type: 'text_note_delete',
    description: 'Delete note',
    redo: async () => {
      await textCodingApi.deleteNote(projectId, noteId)
      refresh()
    },
    undo: async () => {
      await notesApi.restore(projectId, noteId)
      refresh()
    },
  }
}
