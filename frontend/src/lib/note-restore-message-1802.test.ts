/**
 * #1802 — *Restore* says when the note's passage is hidden. The server's half (the
 * note stays on its own passage, and the response names what hides it) is
 * `backend/tests/test_note_restore_withdrawal_1802.py` and `test_note_archive_1761.py`.
 */
import { describe, it, expect } from 'vitest'
import { restoredNoteMessage } from './note-restore-message'

describe('restoredNoteMessage', () => {
  it('says nothing more when the passage is shown, or the note has none', () => {
    expect(restoredNoteMessage(null)).toBe('Note restored')
    expect(restoredNoteMessage(undefined)).toBe('Note restored')
  })

  it('names what hides the passage, and how it comes back', () => {
    expect(restoredNoteMessage('merged'))
      .toBe('Note restored. Its passage has been merged since, so the note shows on it again if the merge is undone.')
    expect(restoredNoteMessage('split'))
      .toBe('Note restored. Its passage has been split since, so the note shows on it again if the split is undone.')
  })
})
