/**
 * #1839 and #1841 (c) — two naming fixes on the Canvas page, pinned by source because
 * `CanvasView` needs a dozen queries, a `DndContext` and every editor to mount (the reason its
 * other wiring guards are scans too, `canvas-snapshot-restore-1815.test.ts`). The words are
 * pinned by `lib/canvas-outline-name.test.ts`; what is pinned here is that the page USES them:
 *
 * 1. the Outline item's button is named by `outlineItemName(…)` and described by its previews
 *    line (it was named by its content: `"Assessment outcomes Q N 0"`, the previews inside);
 * 2. the colour-bars toggle carries no `title` of its own — its hover words sit on an
 *    `aria-hidden` child, so they are not read again as its description (#1287's shape).
 *
 * The names themselves are checked in Chrome's tree when the fix is driven.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stripComments } from '@/lib/strip-comments'

const FILE = join(__dirname, 'CanvasView.tsx')
const src = stripComments(readFileSync(FILE, 'utf8'), FILE)

/** The text from `anchor` to the first `end` after it, with a self-check that it resolved. */
function slice(anchor: string, end: string, from = 0): string {
  const start = src.indexOf(anchor, from)
  expect(start, `${anchor} no longer resolves — re-anchor this scan`).toBeGreaterThan(-1)
  const stop = src.indexOf(end, start + anchor.length)
  expect(stop, `no ${JSON.stringify(end)} after ${anchor}`).toBeGreaterThan(start)
  return src.slice(start, stop + end.length)
}

describe('#1839 — the Outline item is named by what it shows, its previews a description', () => {
  it('the item button takes outlineItemName and points its description at the previews line', () => {
    const outline = slice('<nav className="py-2" aria-label="Canvas outline">', '</nav>')
    const button = slice('<button', '>', src.indexOf('<nav className="py-2" aria-label="Canvas outline">'))
    expect(outline).toContain(button)
    expect(button).toMatch(/aria-label=\{outlineItemName\(theme\.name, materialCount, shownIntegration \?\? null\)\}/)
    expect(button).toMatch(/aria-describedby=\{previewsId\}/)
    // The previews line is the element that id names — a description pointing nowhere is invalid.
    expect(outline).toMatch(/<div id=\{previewsId\}/)
  })
})

describe('#1841 (c) — the colour-bars toggle says its name once', () => {
  it('the toggle button has no title; an aria-hidden child carries the hover words', () => {
    const toggle = slice("label: 'Hide color bars'", '</button>')
    // From the toggle's own opening tag (the last `<button` before its label) to its close.
    const open = src.lastIndexOf('<button', src.indexOf("label: 'Hide color bars'"))
    const tag = src.slice(open, src.indexOf("label: 'Hide color bars'"))
    expect(tag, 'the scan must start at the toggle').toContain('aria-pressed')
    expect(tag).not.toMatch(/\btitle=/)
    expect(toggle).toMatch(/<span\s+aria-hidden="true"[\s\S]*?title=\{view !== 'writing'/)
  })
})
