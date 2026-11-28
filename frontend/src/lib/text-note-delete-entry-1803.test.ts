/**
 * #1803 — Text Coding's undoable *Delete note* keeps ONE note through every step.
 *
 * Driven through a REAL `useHistory` against a fake server that keeps the note rows,
 * so the assertion is what the server would hold — the audit's probe
 * (`R6/py/test_text_note_undo_cycle.py`) found rows `(1, archived)`, `(2, active)`
 * after delete → undo → redo. The page builds its entry here
 * (`pages/text-note-delete-wiring-1803.test.ts`).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), warning: vi.fn(), info: vi.fn(), success: vi.fn() },
}))

/** The server's note rows: id → archived? */
const rows = new Map<number, boolean>()
let nextId = 1
const deleteNote = vi.fn(async (_pid: number, noteId: number) => { rows.set(noteId, true); return { status: 'ok', note_id: noteId } })
const restore = vi.fn(async (_pid: number, noteId: number) => { rows.set(noteId, false); return { id: noteId } })
const createNote = vi.fn(async () => { const id = nextId++; rows.set(id, false); return { id } })

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  return {
    ...actual,
    textCodingApi: { ...actual.textCodingApi, deleteNote: (...a: [number, number]) => deleteNote(...a), createNote: () => createNote() },
    notesApi: { ...actual.notesApi, restore: (...a: [number, number]) => restore(...a) },
  }
})

import { useHistory } from '@/hooks/useHistory'
import { textNoteDeleteEntry } from './text-note-delete-entry'

beforeEach(() => {
  rows.clear()
  nextId = 1
  vi.clearAllMocks()
})

describe('#1803 — the text note delete entry', () => {
  it('delete → undo → redo → undo leaves the one original note, active, and no copy', async () => {
    const noteId = nextId++
    rows.set(noteId, false)
    const refresh = vi.fn()
    const { result } = renderHook(() => useHistory())
    await act(() => result.current.execute(textNoteDeleteEntry(1, noteId, refresh)))
    expect([...rows]).toEqual([[noteId, true]])

    await act(() => result.current.undo())
    expect([...rows]).toEqual([[noteId, false]])
    await act(() => result.current.redo())
    expect([...rows]).toEqual([[noteId, true]])
    await act(() => result.current.undo())
    expect([...rows]).toEqual([[noteId, false]])

    expect(createNote).not.toHaveBeenCalled()
    expect(restore.mock.calls).toEqual([[1, noteId], [1, noteId]])
    expect(deleteNote.mock.calls).toEqual([[1, noteId], [1, noteId]])
    expect(refresh).toHaveBeenCalledTimes(4)
  })
})
