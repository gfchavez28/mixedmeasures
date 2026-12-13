/**
 * #1800 — on the three coding workbenches, no undo or redo writes to the OPEN page
 * directly: a selection, and anything the act does beside it (a filter or search
 * cleared, a sentence announced), goes through `hooks/useSelectOnSource`, which
 * runs it only while the source the act was made on is still open. The stacks are
 * per CODER and the pages stay mounted across a move to another source, so an
 * entry that called `setSelectedSegments([...])` wrote the old source's ids into
 * the new one's selection, and the next code shortcut coded them; session B's
 * review found the observation split and merge announcing on the wrong one too.
 *
 * A removal (`set…(prev => prev.filter(…))`) is allowed: it takes an id out and
 * cannot add a foreign one. Behaviour: the #1800 blocks in each page's own test.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stripComments } from '@/lib/strip-comments'

/** The extent (start, end inclusive) of each call to `marker`, by balanced parentheses. */
function callExtents(src: string, marker: string): [number, number][] {
  const out: [number, number][] = []
  let from = 0
  for (;;) {
    const start = src.indexOf(marker, from)
    if (start < 0) return out
    let depth = 0
    let i = start + marker.length - 1
    let quote: string | null = null
    for (; i < src.length; i++) {
      const ch = src[i]
      if (quote) {
        if (ch === '\\') i++
        else if (ch === quote) quote = null
        continue
      }
      if (ch === "'" || ch === '"' || ch === '`') quote = ch
      else if (ch === '(') depth++
      else if (ch === ')' && --depth === 0) break
    }
    out.push([start, i])
    from = i + 1
  }
}

const blocksOf = (src: string) => callExtents(src, 'history.execute(').map(([s, e]) => src.slice(s, e + 1))

/** A block with every `selectOnSource(…)` call blanked: what is left writes directly. */
const outsideTheHook = (block: string) => {
  let out = block
  for (const [s, e] of callExtents(block, 'selectOnSource(')) out = out.slice(0, s) + ' '.repeat(e - s + 1) + out.slice(e + 1)
  return out
}

/**
 * A write to the open page: a selection that is not a removal, a filter or search, an announcement.
 * 🔴 #1885 (b) — the exemption is an updater that only REMOVES (`prev => prev.filter(…)`). It was
 * any updater starting `prev`, so `setSelectedClips(prev => [created.id])` beside a correct hook
 * call passed the scan and every page test (the 12-06c audit's mutant M4b).
 */
const OPEN_PAGE_WRITE = /setSelected(?:Segments|Clips)\((?!\s*prev\s*=>\s*prev\.filter\()|\bset(?:AnnounceText|SearchText|TextFilter|QuotedFilter|SpeakerFilter)\(/

const offenders = (src: string) => blocksOf(src).filter(b => OPEN_PAGE_WRITE.test(outsideTheHook(b)))

// file → the fewest undo entries that write through the hook (a floor, so a scan
// that went blind cannot pass by finding nothing).
const PAGES: [string, number][] = [
  ['CodingWorkbench.tsx', 3],
  ['DocumentCodingWorkbench.tsx', 4],
  ['ObservationWorkbench.tsx', 3],
]

describe('#1800 — undo entries write to the open page only through the hook', () => {
  for (const [file, floor] of PAGES) {
    const path = join(__dirname, file)
    const src = stripComments(readFileSync(path, 'utf8'), path)

    it(`${file}: read its undo entries`, () => {
      expect(blocksOf(src).filter(b => b.includes('selectOnSource(')).length).toBeGreaterThanOrEqual(floor)
    })

    it(`${file}: no entry writes to the open page directly`, () => {
      expect(offenders(src).map(b => b.slice(0, 120))).toEqual([])
    })
  }

  it('the predicate fires on the old shapes and spares a removal and the hook (falsifier)', () => {
    expect(offenders('history.execute({ redo: async () => { setSelectedSegments([result.merged_segment.id]) } })')).toHaveLength(1)
    expect(offenders("history.execute({ redo: async () => { setAnnounceText('Clip split.') } })")).toHaveLength(1)
    expect(offenders("history.execute({ redo: async () => { setSearchText('') } })")).toHaveLength(1)
    expect(offenders('history.execute({ undo: async () => { setSelectedClips(prev => prev.filter(id => id !== clipId)) } })')).toHaveLength(0)
    // #1885 (b) — an updater that ADDS is a write, whatever its parameter is called (M4b's shape).
    expect(offenders('history.execute({ redo: async () => { selectOnSource(5, [], () => {}); setSelectedClips(prev => [created.id]) } })')).toHaveLength(1)
    expect(offenders('history.execute({ redo: async () => { setSelectedClips(prev => [...prev, created.id]) } })')).toHaveLength(1)
    expect(offenders('history.execute({ redo: async () => { setSelectedSegments(prev => prev.concat(7)) } })')).toHaveLength(1)
    expect(offenders('history.execute({ redo: async () => { setSelectedSegments((prev) => [7]) } })')).toHaveLength(1)
    expect(offenders("history.execute({ redo: async () => { selectOnSource(5, ids, () => setAnnounceText('Clip split.')) } })")).toHaveLength(0)
    expect(blocksOf("history.execute({ description: 'a (b' })")).toHaveLength(1)
  })
})
