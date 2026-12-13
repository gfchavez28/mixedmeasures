/**
 * #1513 — the conversation transcript's list is sized by LAYOUT, as the
 * document and observation lists are, never by a pixel height measured in JS.
 *
 * Measured 2026-12-11d/e on a scratch install (kit
 * the internal design notes, git-ignored): the list's Virtuoso
 * carried an inline `height: 602px` from `containerHeight` (measured on mount,
 * 100 ms later, on a window resize and a video-pane resize), so when the rating
 * strip mounted BELOW `TranscriptPanel` in the workbench's column nothing
 * re-measured it. At 1366×768 it was drawn over the strip — 0 of 3 ticks took a
 * click — and the column scrolled its own header out of view; with the strip
 * closed it already ran 44 px past the column. After: 3 of 3 at 1366×768,
 * 1280×720, 1920×1080 and 640×360, by both doors, with a recording too.
 *
 * ⚠️ **jsdom computes no layout, so this file pins the TECHNIQUE, and the
 * measurement lives in the kit** — the same residual as the narrow-viewport
 * guards (`frontend-visual.md`). What is pinned is what made the defect: a
 * pixel height on the list, and a panel sized to its column's full height while
 * the strip is a sibling in that column.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { stripComments } from '@/lib/strip-comments'

const read = (rel: string) => stripComments(readFileSync(resolve(__dirname, '..', rel), 'utf8'), rel)
const PANEL = read('components/TranscriptPanel.tsx')

/** Every `<Virtuoso …>` opening tag in a source, up to its first `>` outside braces. */
function virtuosoTags(src: string): string[] {
  const out: string[] = []
  let i = src.indexOf('<Virtuoso')
  while (i !== -1) {
    let depth = 0
    let j = i + '<Virtuoso'.length
    // A type argument (`<Virtuoso<ObservationSegment, ClipListContext>`) is not
    // the tag's end.
    if (src[j] === '<') j = src.indexOf('>', j) + 1
    for (; j < src.length; j++) {
      const ch = src[j]
      if (ch === '{') depth++
      else if (ch === '}') depth--
      else if (ch === '>' && depth === 0 && src[j - 1] !== '=') break
    }
    out.push(src.slice(i, j + 1))
    i = src.indexOf('<Virtuoso', j)
  }
  return out
}

describe('#1513 — the workbench lists are sized by layout', () => {
  it('the conversation list holds no measured height, and its panel shrinks beside the strip', () => {
    expect(PANEL).not.toMatch(/containerHeight/)
    // The root: a flex child of the workbench column that may shrink — never
    // `h-full`, which sized it to the column with the strip still to come.
    expect(PANEL).toMatch(/<div ref=\{containerRef\} className="flex-1 min-h-0 flex flex-col">/)
    // The list's own wrapper may shrink below its content too.
    expect(PANEL).toMatch(/<div className="flex-1 min-h-0 relative">/)
  })

  it('no workbench list gives its Virtuoso a height (each is the default 100% of a min-h-0 box)', () => {
    const files = ['components/TranscriptPanel.tsx', 'pages/DocumentCodingWorkbench.tsx', 'pages/ObservationWorkbench.tsx']
    for (const f of files) {
      const tags = virtuosoTags(read(f))
      // Self-check: the scan must SEE each list, or it passes by finding nothing.
      expect(tags.length, f).toBeGreaterThan(0)
      for (const tag of tags) expect(tag, f).not.toMatch(/style=\{\{[^}]*height/)
    }
  })

  it('the scan sees the shape that was the defect, generic or not (a falsifier)', () => {
    for (const defect of [
      '<Virtuoso ref={listRef} style={{ height: containerHeight }} totalCount={n} />',
      '<Virtuoso<Clip, Ctx> ref={r} itemContent={(i, c) => <Row c={c} />} style={{ height: 600 }} />',
    ]) {
      expect(virtuosoTags(defect)).toHaveLength(1)
      expect(virtuosoTags(defect)[0]).toMatch(/style=\{\{[^}]*height/)
    }
  })
})
