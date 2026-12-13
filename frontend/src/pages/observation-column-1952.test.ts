/**
 * #1952 — the observation workbench's clip column gives the rating strip room.
 *
 * MEASURED on a scratch install (kit the internal design notes, git-ignored):
 * at 1366×768 with the video at *M* and a scaled code applied, the strip had
 * opened at 777–855 in a 768-px window — 0 of 3 ticks clickable, the clip list
 * 0 px. After: the video gives way (168 px), the list keeps two rows, the strip
 * is 690–768 with 3 of 3; at 1280×720 and 640×360, where even the video's floor
 * cannot hold the column, the page scrolls just enough to show it; at
 * 1920×1080 nothing changes.
 *
 * ⚠️ jsdom computes no layout, so this file pins the TECHNIQUE — the three
 * things that make the measurement — as `transcript-list-height-1513.test.ts`
 * does for the conversation list. What gives way and its floor are pinned in
 * `VideoPane.test.tsx`; the backstop's contract in `hooks/useKeepInView.test.tsx`.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { stripComments } from '@/lib/strip-comments'

const REL = 'pages/ObservationWorkbench.tsx'
const SRC = stripComments(readFileSync(resolve(__dirname, '..', REL), 'utf8'), REL)

/** The JSX mount — `<VideoPane` then whitespace, never `useRef<VideoPaneHandle`. */
const MOUNT = /<VideoPane\s/g

/** The source between the `{… && (` that opens a conditional and `<VideoPane`. */
function whatWrapsTheVideoPane(src: string): string {
  const at = src.search(/<VideoPane\s/)
  const open = src.lastIndexOf('&& (', at)
  return src.slice(open + '&& ('.length, at).trim()
}

describe('#1952 — the clip column makes room for the rating strip', () => {
  it('the video pane is a DIRECT child of the column, so it is the flex item that gives way', () => {
    // Self-check: exactly one mount, or the scan below reads the wrong one.
    expect(SRC.match(MOUNT)?.length).toBe(1)
    // A wrapper there (it was `<div className="flex-shrink-0">`) would be the flex
    // item instead, and a block wrapper's automatic minimum is its content's full
    // height — nothing would shrink.
    expect(whatWrapsTheVideoPane(SRC)).toBe('')
  })

  it('the scan sees a wrapped pane (a falsifier)', () => {
    const wrapped = '{isVideo && (\n  <div className="flex-shrink-0">\n    <VideoPane key={1} />\n  </div>\n)}'
    expect(whatWrapsTheVideoPane(wrapped)).toBe('<div className="flex-shrink-0">')
  })

  it('the clip list keeps two rows rather than collapsing to nothing', () => {
    expect(SRC).toMatch(/<div className="flex-1 min-h-\[102px\]">\s*<Virtuoso<ObservationSegment, ClipListContext>/)
    expect(SRC).not.toMatch(/<div className="flex-1 min-h-0">\s*<Virtuoso<ObservationSegment/)
  })

  it('the strip is kept in view while open, watching its own column', () => {
    expect(SRC).toMatch(/<div ref=\{clipColumnRef\} className="flex-1 min-w-0 flex flex-col">/)
    expect(SRC).toMatch(/useKeepInView\(\s*ratingStripRef,\s*clipColumnRef,/)
    // The ref is on the strip's wrapper — the element that must be on screen.
    const wrapper = SRC.indexOf('ref={ratingStripRef}')
    expect(wrapper, 'the strip wrapper lost its ref').toBeGreaterThan(-1)
    const strip = SRC.indexOf('<MagnitudeStrip', wrapper)
    expect(strip).toBeGreaterThan(wrapper)
    expect(SRC.slice(wrapper, strip)).not.toMatch(/<\/div>/)
  })
})
