/**
 * #2242 — a note's link and its jump go to the passage that is shown.
 *
 * A note stays on the turn it was written on, and a merge or split hides that turn. Every way from the
 * note went to the hidden one: nothing was selected, and the page advised an undo, which brings back a
 * name taken out of the merged turn since. Driven in Chrome on six ways, and on two more where the merge
 * is made with the page open: the notes list was not read again.
 *
 * Which passage that is: `backend/tests/test_note_jump_2242.py`. That a press lands there on the page:
 * the internal design notes. Here, that no surface goes round it.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { placeOfNote } from './note-passage-hidden'
import { noteHitPath } from './search-source'
import { stripComments } from './strip-comments'
import { SOURCE_SCAN_TIMEOUT_MS, sourceFiles, srcRel } from '@/test-support/source-tree'

const codeOf = (path: string) => stripComments(readFileSync(path, 'utf-8'), path)

describe('where a note is shown', () => {
  it('is the passage the server names, and not the one it was written on', () => {
    expect(placeOfNote({ segment_id: 5, shown_segment_id: 9 })).toBe(9)
  })
  it('is the hidden one where nothing took its place, so the page can say so', () => {
    expect(placeOfNote({ segment_id: 5, shown_segment_id: null })).toBe(5)
  })
  it('is nowhere for a note on the whole source', () => {
    expect(placeOfNote({ segment_id: null, shown_segment_id: null })).toBeNull()
  })
  it('is where Search opens a note on a clip', () => {
    const hit = { source_kind: 'observation', source_id: 3, segment_id: 5, shown_segment_id: 9 }
    expect(noteHitPath(7, hit)).toBe('/projects/7/observations/3?clip=9')
  })
})

/** A note's own passage id, handed to something that goes there. */
const ROUND_IT = /(?:onJump\w*\(|segmentId: |[?&](?:segment|clip)=\$\{)(?:note|n|hit)\.segment_id/

describe('every way to a note', () => {
  it('asks placeOfNote', () => {
    expect(ROUND_IT.test('if (x) onJumpToSegment(note.segment_id)')).toBe(true)   // the falsifier
    expect(ROUND_IT.test('segmentId: note.segment_id,')).toBe(true)
    expect(ROUND_IT.test('`?clip=${hit.segment_id}`')).toBe(true)
    const round: string[] = [], asking: string[] = []
    for (const path of sourceFiles({ ext: 'both', floor: 400 })) {
      const code = codeOf(path)
      if (ROUND_IT.test(code)) round.push(srcRel(path))
      if (/placeOfNote\(/.test(code)) asking.push(srcRel(path))
    }
    expect(round).toEqual([])
    expect(asking.sort()).toEqual([
      'components/AllNotesPanel.tsx', 'components/NotesPanel.tsx', 'lib/note-passage-hidden.ts',
      'lib/search-source.ts', 'pages/DocumentCodingWorkbench.tsx', 'pages/ObservationWorkbench.tsx',
    ])
  }, SOURCE_SCAN_TIMEOUT_MS)
})

describe('a merge or split on an open page', () => {
  const page = (name: string) => {
    const [path] = sourceFiles({ ext: 'tsx', floor: 100 }).filter(p => srcRel(p) === `pages/${name}.tsx`)
    return codeOf(path)
  }

  it('reads a conversation’s notes again, each way and undone', () => {
    const code = page('CodingWorkbench')
    const acts = [...code.matchAll(/segmentsApi\.(?:merge|unmerge|split|unsplit)\(cid/g)]
    expect(acts).toHaveLength(7)
    for (const act of acts) {
      const next = code.slice(act.index, act.index + 900).split(/segmentsApi\./)[1]
      expect(next, next.slice(0, 60)).toMatch(/invalidateAfterMerge\(\)|invalidateAfterSplitChange\(\)|\['notes', cid\]/)
    }
    for (const name of ['invalidateAfterMerge', 'invalidateAfterSplitChange']) {
      expect(code.split(`const ${name} = `)[1].slice(0, 400)).toContain("['notes', cid]")
    }
  }, SOURCE_SCAN_TIMEOUT_MS)

  it('reads a document’s and a recording’s in the one refresh every such act calls', () => {
    expect(page('DocumentCodingWorkbench').split('const invalidateDoc = ')[1].slice(0, 400)).toContain("['document-notes'")
    expect(page('ObservationWorkbench').split('const invalidateClips = ')[1].slice(0, 700)).toContain("['observation-notes'")
  }, SOURCE_SCAN_TIMEOUT_MS)
})
