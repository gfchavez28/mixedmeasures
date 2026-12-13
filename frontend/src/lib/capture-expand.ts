/**
 * #385/#386: before capturing a chart figure, expand any scrolling table inside
 * it to its full content size so the export isn't clipped to the visible box.
 * Releases the vertical `max-height` clamp (#385) AND the horizontal width clamp
 * (#386) — the latter also requires widening the capture root, otherwise the
 * figure stays at panel width and html-to-image clips the overflowing table.
 * Explicit px widths (from scrollWidth) avoid max-content circularity with
 * `w-full` tables. No-op when the figure has no `[data-scrollable-table]` (e.g.
 * bar/SVG charts), so those captures are untouched. Returns a restore fn for
 * `finally`.
 *
 * 🔴 #1888 — ONE function for every capture: the page's PNG/SVG exports
 * (`lib/chart-export.tsx`) AND the Canvas's (`lib/canvas-export.ts::
 * captureCanvasChartPngs`). Only the page called it until #1888, so a comparison
 * table on a Canvas exported to Word cropped to the embed's width — three of nine
 * schools and a baked-in scrollbar — while the page's own PNG of the same table
 * was whole. It lives in its own module so the Canvas export can import it
 * without the page export's chart components. The marker is what it finds: a
 * scroll wrapper inside an exportable chart carries `data-scrollable-table`
 * (`components/ui/ScrollableTable`, or the attribute itself).
 */
export function expandForCapture(root: HTMLElement): () => void {
  const tables = Array.from(root.querySelectorAll<HTMLElement>('[data-scrollable-table]'))
  if (tables.length === 0) return () => {}
  const saved = tables.map((el) => ({
    el,
    scrollWidth: el.scrollWidth,
    maxHeight: el.style.maxHeight,
    overflow: el.style.overflow,
    width: el.style.width,
  }))
  for (const t of saved) {
    t.el.style.maxHeight = 'none'
    t.el.style.overflow = 'visible'
    t.el.style.width = `${t.scrollWidth}px`
  }
  // Read root.scrollWidth AFTER expanding the tables (forces reflow) so it
  // reflects the full content width, then pin the root to it.
  const savedRoot = { width: root.style.width, maxWidth: root.style.maxWidth }
  root.style.maxWidth = 'none'
  root.style.width = `${root.scrollWidth}px`
  return () => {
    for (const t of saved) {
      t.el.style.maxHeight = t.maxHeight
      t.el.style.overflow = t.overflow
      t.el.style.width = t.width
    }
    root.style.width = savedRoot.width
    root.style.maxWidth = savedRoot.maxWidth
  }
}

/**
 * 🔴 #1954 — ONE rule for what EVERY capture leaves out of an image: any element carrying
 * `data-exclude-export`, whatever its value (`""`, `"true"`, or bare, which React writes as
 * `"true"`). html-to-image's `filter`: false drops the node. Every html-to-image call passes it —
 * the Canvas's (`lib/canvas-export.ts::captureCanvasChartPngs`) and the page's PNG, SVG and ZIP
 * (`lib/chart-export.tsx`); `capture-filter-1954.test.ts` fails a call that does not.
 * - #1899 gave it to the Canvas (which passed no filter before), first for the Timeline's
 *   blind-mode notice, whose "your own coding" is the VIEWER's state and in a shared file means
 *   whoever exported it (the exports say the scope in a caption instead).
 * - #1954 moved the page onto it: its own filter tested the value for TRUTH, so an element marked
 *   `data-exclude-export=""` was kept — the codebook map's zoom toolbar and hint text printed in
 *   its PNG (seen 2026-12-12b).
 */
export function keepInCapture(node: Node): boolean {
  return !(node instanceof HTMLElement && node.hasAttribute('data-exclude-export'))
}
