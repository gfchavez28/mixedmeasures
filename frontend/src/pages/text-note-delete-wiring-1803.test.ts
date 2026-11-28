/**
 * #1803 — Text Coding builds its *Delete note* history entry through
 * `lib/text-note-delete-entry.ts::textNoteDeleteEntry`, whose undo restores the SAME note,
 * and nothing on the page or in its notes panel undoes a delete by writing a new note.
 * (The entry's behaviour: `lib/text-note-delete-entry-1803.test.ts`.)
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stripComments } from '@/lib/strip-comments'

const read = (rel: string) => {
  const path = join(__dirname, rel)
  return stripComments(readFileSync(path, 'utf8'), path)
}

describe('#1803 — the Text Coding note delete', () => {
  const page = read('TextCodingView.tsx')
  const body = page.match(/const handleDeleteNote = useCallback\(([\s\S]*?)\n {2}\}, \[/)?.[1] ?? ''
  const panel = read('../components/TextNotesPanel.tsx')

  it('read what it scans', () => {
    expect(page.length, 'read the page').toBeGreaterThan(20_000)
    expect(body, 'found handleDeleteNote').toContain('history.execute')
    expect(panel, 'read the panel').toContain('export default function TextNotesPanel')
  })

  it('records the entry that restores the same note', () => {
    expect(body).toContain('textNoteDeleteEntry(')
    expect(body, 'the old inverse wrote a new note').not.toContain('createNote(')
  })

  it('leaves the panel no delete of its own to undo', () => {
    // The panel's only `createNote(` is its *Add note* mutation.
    expect(panel.match(/createNote\(/g)?.length).toBe(1)
    expect(panel, 'the old fallback archived the note itself').not.toContain('deleteNote(')
    expect(panel, 'the page owns the undo').toMatch(/onDeleteNote: \(noteId: number\) => void/)
  })
})
