/**
 * #1888 — a table on a Canvas exported to Word cropped to the embed's width.
 *
 * The page's PNG/SVG exports un-clamp a scrolling table before capturing it
 * (`expandForCapture`, #385/#386); the Canvas's capture did not, so the example's
 * nine-school comparison table reached Word as three schools and a scrollbar — and
 * Word writes no table beside an image, so the other six schools' figures were not in
 * the document at all (2026-12-06e `/ux-audit`, P2 F1).
 *
 * Two halves: the Canvas capture un-clamps (and restores) what is marked, and every
 * table-shaped chart's scroll box IS marked — five qualitative tables scrolled in a bare
 * `overflow-x-auto` box, which no capture could find.
 *
 * ⚠️ jsdom computes no layout, so `scrollWidth` is stubbed: the test pins the mechanism;
 * the image was looked at live.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { stripComments } from '@/lib/strip-comments'
import { SOURCE_SCAN_TIMEOUT_MS, sourceFiles, srcRel } from '@/test-support/source-tree'

vi.mock('html-to-image', () => ({ toPng: vi.fn() }))
vi.mock('@/lib/api', () => ({}))

import { toPng } from 'html-to-image'
import { captureCanvasChartPngs } from './canvas-export'

function mountWideTable(width: number) {
  document.body.innerHTML = `
    <div data-type="chart-embed" data-material-id="7">
      <div data-chart-capture-root style="max-width: 640px">
        <div data-scrollable-table="" style="max-height: 70vh; overflow: auto">
          <table><tbody><tr><td>Brookside</td><td>Franklin</td><td>Westfield</td></tr></tbody></table>
        </div>
      </div>
    </div>`
  const box = document.querySelector<HTMLElement>('[data-scrollable-table]')!
  const root = document.querySelector<HTMLElement>('[data-chart-capture-root]')!
  Object.defineProperty(box, 'scrollWidth', { configurable: true, value: width })
  Object.defineProperty(root, 'scrollWidth', { configurable: true, value: width + 2 })
  return { box, root }
}

describe('#1888 — the Canvas capture un-clamps a scrolling table, as the page export does', () => {
  beforeEach(() => {
    vi.mocked(toPng).mockReset()
  })

  it('captures the table at its full width, with no scroll box', async () => {
    const { box, root } = mountWideTable(1236)
    const seen: Record<string, string>[] = []
    vi.mocked(toPng).mockImplementation(async () => {
      seen.push({
        boxOverflow: box.style.overflow, boxMaxHeight: box.style.maxHeight, boxWidth: box.style.width,
        rootMaxWidth: root.style.maxWidth, rootWidth: root.style.width,
      })
      return 'data:image/png;base64,AAAA'
    })

    const pngs = await captureCanvasChartPngs()

    expect(pngs.get(7)).toBe('data:image/png;base64,AAAA')
    expect(seen).toEqual([{
      boxOverflow: 'visible', boxMaxHeight: 'none', boxWidth: '1236px',
      rootMaxWidth: 'none', rootWidth: '1238px',
    }])
  })

  it('puts the embed back as it was afterwards — on a failed capture too', async () => {
    const { box, root } = mountWideTable(1236)
    vi.mocked(toPng).mockRejectedValue(new Error('blocked'))

    const pngs = await captureCanvasChartPngs()

    expect(pngs.size).toBe(0)
    expect(box.style.overflow).toBe('auto')
    expect(box.style.maxHeight).toBe('70vh')
    expect(box.style.width).toBe('')
    expect(root.style.maxWidth).toBe('640px')
    expect(root.style.width).toBe('')
  })
})

/**
 * Every scroll box inside a component that draws a chart's TABLE carries the marker the
 * capture finds — `components/ui/ScrollableTable` does, or the attribute itself. A bare
 * `overflow-x-auto` box is cropped in every image: the page's PNG and the Canvas's Word,
 * HTML and PDF exports alike.
 */
const SCROLL_CLASS = /\boverflow-(?:x-)?(?:auto|scroll)\b/

/** Draw a table, but are never captured to an image — each with why. */
const NOT_CAPTURED: Record<string, string> = {
  'components/qualitative-analysis/IrrMatrix.tsx':
    'the Reliability tab — no chart material, no image export',
}

/** Each JSX opening tag (brace-aware) that names a scroll class, with whether it is marked. */
function scrollBoxes(source: string): { tag: string; marked: boolean }[] {
  const out: { tag: string; marked: boolean }[] = []
  const open = /<([A-Za-z][\w.]*)\b/g
  let m: RegExpExecArray | null
  while ((m = open.exec(source))) {
    let depth = 0
    let i = m.index + m[0].length
    for (; i < source.length; i++) {
      const ch = source[i]
      if (ch === '{') depth++
      else if (ch === '}') depth--
      else if (ch === '>' && depth === 0) break
    }
    const tag = source.slice(m.index, i + 1)
    if (SCROLL_CLASS.test(tag)) {
      out.push({ tag, marked: /data-scrollable-table/.test(tag) || m[1] === 'ScrollableTable' })
    }
  }
  return out
}

describe('#1888 — a chart table’s scroll box is one an image capture can find', () => {
  it('🔴 every scroll box in a table-drawing chart component carries data-scrollable-table', { timeout: SOURCE_SCAN_TIMEOUT_MS }, () => {
    const files = sourceFiles({
      ext: 'tsx', floor: 300,
      sentinels: ['components/qualitative-analysis/QualHeatmap.tsx', 'components/charts/GroupComparisonTable.tsx'],
    })
      .map(abs => ({ rel: srcRel(abs), src: stripComments(readFileSync(abs, 'utf8'), abs) }))
      .filter(f => /^components\/(charts|qualitative-analysis)\//.test(f.rel) && !/\.test\./.test(f.rel))
      .filter(f => /<table\b/.test(f.src))
    const boxes = files.flatMap(f => scrollBoxes(f.src).map(b => ({ ...b, rel: f.rel })))
    // Population self-check: the five #1888 marked, at least.
    const marked = new Set(boxes.filter(b => b.marked).map(b => b.rel))
    for (const rel of [
      'components/qualitative-analysis/QualSummaryTable.tsx',
      'components/qualitative-analysis/QualHeatmap.tsx',
      'components/qualitative-analysis/QualCooccurrence.tsx',
      'components/qualitative-analysis/QualComparisonTable.tsx',
      'components/qualitative-analysis/TimedAnalytics.tsx',
    ]) expect(marked, rel).toContain(rel)
    const bare = boxes.filter(b => !b.marked && !(b.rel in NOT_CAPTURED)).map(b => `${b.rel}: ${b.tag.slice(0, 80)}`)
    expect(bare).toEqual([])
    for (const rel of Object.keys(NOT_CAPTURED)) expect(files.map(f => f.rel), rel).toContain(rel)
  })

  it('falsifier: the scan finds a bare box and a marked one', () => {
    expect(scrollBoxes('<div className="overflow-x-auto border">x</div>')).toEqual([
      { tag: '<div className="overflow-x-auto border">', marked: false },
    ])
    expect(scrollBoxes('<div data-scrollable-table="" className={cn("overflow-auto", a > b && "x")}>')[0].marked).toBe(true)
  })
})
