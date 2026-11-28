/**
 * #1766 — every coding list's selection holds only what the list shows.
 *
 * The rule lives in ONE hook, `useDropHiddenSelection`, called where each
 * surface's selection STATE lives. The population is DERIVED: every file that
 * calls `useSegmentSelection` (the shared click/arrow selection) must be either
 * that owner or a child whose owner is decided below — so a new coding list
 * fails this file until someone decides where its selection is trimmed, rather
 * than shipping #1766 again on a fifth surface.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stripComments } from '@/lib/strip-comments'
import { SOURCE_SCAN_TIMEOUT_MS, SRC_DIR, sourceFiles, srcRel } from '@/test-support/source-tree'

/** Each file that calls `useSegmentSelection`, and the file whose selection
 *  state it drives — the one that must call `useDropHiddenSelection`. */
const SELECTION_OWNER: Record<string, string> = {
  'pages/CodingWorkbench.tsx': 'pages/CodingWorkbench.tsx',
  'components/TranscriptPanel.tsx': 'pages/CodingWorkbench.tsx',   // the conversation's transcript
  'pages/DocumentCodingWorkbench.tsx': 'pages/DocumentCodingWorkbench.tsx',
  'pages/ObservationWorkbench.tsx': 'pages/ObservationWorkbench.tsx',
  'components/ByTextTable.tsx': 'pages/TextCodingView.tsx',        // Text Coding's By Text grid
}

/** Lists that keep a selection WITHOUT `useSegmentSelection`, decided by hand, each with why. */
const OTHER_SELECTION_OWNERS: Record<string, string> = {
  // #1762 (DW-4): the Variables view's bulk set drives *Change type*; its type filter hid
  // selected variables and the change still reached them.
  'pages/RecodeWorkbench.tsx': 'the Variables view’s bulk set, narrowed by the type filter',
}

const scanned = sourceFiles({ ext: 'both', floor: 400 })
  .map(file => ({ file: srcRel(file), src: stripComments(readFileSync(file, 'utf8'), file) }))
const calls = (src: string, name: string) => (src.match(new RegExp(`\\b${name}\\(`, 'g')) ?? []).length

describe('#1766 — a selection drops what its list hides, on every coding list', () => {
  it('every caller of useSegmentSelection has a decided owner (and the scan can see them)', () => {
    const consumers = scanned
      .filter(({ file, src }) => file !== 'hooks/useSegmentSelection.ts' && calls(src, 'useSegmentSelection') > 0)
      .map(({ file }) => file)
      .sort()
    expect(consumers).toEqual(Object.keys(SELECTION_OWNER).sort())
  }, SOURCE_SCAN_TIMEOUT_MS)

  it.each([...new Set([...Object.values(SELECTION_OWNER), ...Object.keys(OTHER_SELECTION_OWNERS)])])(
    '%s trims its selection exactly once', (owner) => {
      const src = stripComments(readFileSync(join(SRC_DIR, owner), 'utf8'), owner)
      expect(calls(src, 'useDropHiddenSelection')).toBe(1)
    })

  it('no other file trims a selection (one owner per selection)', () => {
    const owners = new Set([...Object.values(SELECTION_OWNER), ...Object.keys(OTHER_SELECTION_OWNERS)])
    const trimmers = scanned
      .filter(({ file, src }) => file !== 'hooks/useDropHiddenSelection.ts' && calls(src, 'useDropHiddenSelection') > 0)
      .map(({ file }) => file)
    expect(trimmers.filter(f => !owners.has(f))).toEqual([])
  }, SOURCE_SCAN_TIMEOUT_MS)
})
