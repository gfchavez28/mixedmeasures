/**
 * #1916 (b) — the Data Quality chart's threshold names, placed together. At a 370-px chart the
 * *5%* and *10%* names printed one on the other (Phase 0: 1 text-on-text at 370 px, none at 730).
 * The plot widths below are the chart's: 370 px less the 140-px name column and the 8 + 24 margins.
 */
import { describe, expect, it } from 'vitest'
import { boxesOverlap, LABEL_GAP, lineHeight } from './chart-text-layout'
import { layoutReferenceLabels, referenceLabelRowsHeight } from './reference-label-layout'

const LINES = [5, 10, 20].map(t => ({ x: t, text: `${t}%` }))
const FONT = 9
const PLOT_LEFT = 148
const TOP = Math.ceil(referenceLabelRowsHeight(FONT))

/** The Data Quality chart at a plot width: x from 0–100 %, the plot starting at `PLOT_LEFT`. */
function layoutAt(plotWidth: number) {
  return layoutReferenceLabels(LINES, v => PLOT_LEFT + (v / 100) * plotWidth, TOP, PLOT_LEFT + plotWidth + 24, FONT)
}

describe('referenceLabelRowsHeight — one row for a chart with one reference line (#1931)', () => {
  it('one row is one line box less than two, and its gap', () => {
    for (const fs of [9, 11, 12, 14]) {
      expect(referenceLabelRowsHeight(fs, 2) - referenceLabelRowsHeight(fs, 1)).toBeCloseTo(lineHeight(fs) + LABEL_GAP + 1, 9)
      expect(referenceLabelRowsHeight(fs)).toBe(referenceLabelRowsHeight(fs, 2)) // the Data Quality chart's two, unchanged
    }
  })

  it('a value centred on its line fits in the one row, above the plot', () => {
    for (const fs of [11, 14]) {
      const top = Math.ceil(referenceLabelRowsHeight(fs, 1))
      const layout = layoutReferenceLabels([{ x: 50, text: '100' }], v => 200 + v, top, 600, fs)
      expect(layout.shown).toBe(1)
      expect(layout.labels[0].rung).toBe(0)
      expect(layout.labels[0].box!.top).toBeGreaterThanOrEqual(0)
      expect(layout.labels[0].box!.bottom).toBeLessThanOrEqual(top)
    }
  })
})

describe('layoutReferenceLabels (#1916 b)', () => {
  it('at the 370-px chart, every name shows and none touches another — 10% lifts to the second row', () => {
    const layout = layoutAt(370 - 140 - 8 - 24)

    expect(layout.shown).toBe(3)
    expect(layout.labels.map(l => l.rung)).toEqual([0, 1, 0])
    const boxes = layout.labels.map(l => l.box!)
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) expect(boxesOverlap(boxes[i], boxes[j], LABEL_GAP)).toBe(false)
    }
  })

  it('on a wide chart the names stand on one row, each centred on its line', () => {
    const plotWidth = 1000
    const layout = layoutAt(plotWidth)

    expect(layout.labels.map(l => l.rung)).toEqual([0, 0, 0])
    layout.labels.forEach((l, i) => {
      expect(l.render?.textAnchor).toBe('middle')
      expect(l.render?.x).toBeCloseTo(PLOT_LEFT + (LINES[i].x / 100) * plotWidth)
    })
  })

  it('every name fits down to a 140-px plot, and every one stays above the plot, inside the reserved rows', () => {
    for (const w of [140, 160, 198, 260, 320]) {
      const layout = layoutAt(w)
      expect(layout.shown, `plot ${w}`).toBe(3)
      for (const l of layout.labels) {
        expect(l.box!.bottom).toBeLessThanOrEqual(TOP)
        expect(l.box!.top).toBeGreaterThanOrEqual(0)
      }
    }
  })

  it('a name that fits neither row is hidden, not drawn on its neighbour (the falsifier)', () => {
    const layout = layoutAt(40)

    expect(layout.shown).toBeLessThan(3)
    const shown = layout.labels.filter(l => l.shown).map(l => l.box!)
    for (let i = 0; i < shown.length; i++) {
      for (let j = i + 1; j < shown.length; j++) expect(boxesOverlap(shown[i], shown[j], LABEL_GAP)).toBe(false)
    }
  })

  it('a name stays between the chart’s edges: a line at the very end hides its name rather than cut it', () => {
    // G1 (2026-12-09): nothing held the sideways edges — with them gone every test above still
    // passed. A marker at 100 % sits at the plot's right edge; its name centred there would run
    // half its width past a chart that ends 1 px later, where the picture and its export cut it.
    const plotWidth = 198
    const chartWidth = PLOT_LEFT + plotWidth + 1
    const lines = [{ x: 50, text: '50%' }, { x: 100, text: '100%' }]
    const layout = layoutReferenceLabels(lines, v => PLOT_LEFT + (v / 100) * plotWidth, TOP, chartWidth, FONT)
    expect(layout.labels[0].shown).toBe(true) // positive control: a name with room is drawn
    expect(layout.labels[1].shown).toBe(false)
    expect(layout.shown).toBe(1)
    // …and on a chart with room past the line, the same name is drawn, inside it.
    const roomy = layoutReferenceLabels(lines, v => PLOT_LEFT + (v / 100) * plotWidth, TOP, chartWidth + 24, FONT)
    expect(roomy.labels[1].shown).toBe(true)
    expect(roomy.labels[1].box!.right).toBeLessThanOrEqual(chartWidth + 24)
  })
})
