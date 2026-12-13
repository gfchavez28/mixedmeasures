import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup } from '@testing-library/react'

vi.mock('@/lib/theme-context', async (orig) => {
  const { CHART_COLORS } = await import('@/lib/chart-data')
  return { ...(await orig<typeof import('@/lib/theme-context')>()), useChartColors: () => CHART_COLORS }
})

import DumbbellChart from './DumbbellChart'
import type { DumbbellData, VariableNMode } from '@/lib/chart-data'
import { type Box, boxesOverlap, estimateTextWidth, textBoxAt } from '@/lib/chart-text-layout'

afterEach(cleanup)

/**
 * The ONE-LINE dumbbell's value labels, rendered (#787, #1889 (c), #1431). Since D2
 * (2026-12-07e) a dumbbell keeps its single line only for two groups without intervals
 * (and for one group); more take lanes (`DumbbellChart.lanes-1889.test.tsx`).
 *
 * ⚠️ **Why COMPONENT tests.** `dumbbell-labels.test.ts` proves the placement rule; only a
 * render proves the chart hands it every mark — the dots, the rows' names, #1431's mark,
 * the per-question n — and places the whole chart at once. Without a mark the rule
 * degrades silently: that is how Lincoln's "67.7" printed over two dots (#1889 (c)).
 *
 * The axis is fixed at 0–100 (430 px of plot, 4.3 px a unit) so the spacings below are
 * arithmetic. Boxes are read back from what was DRAWN (x, y, anchor, size, weight) with
 * the shared width estimate — the same box the layout judged.
 */
const AXIS = { xAxisMin: 0, xAxisMax: 100 }

function chart(
  rows: Array<Array<[string, number | null]>>,
  opts: { metricType?: string; showVariableN?: VariableNMode; referenceLine?: number } = {},
) {
  const groups = [...new Set(rows.flat().map(([g]) => g))]
  const data: DumbbellData = {
    groupValues: groups,
    rows: rows.map((dots, i) => ({
      label: `Q${i + 1}`,
      metricId: i + 1,
      dots: dots.map(([groupValue, value]) => ({
        groupValue, value, n: 9, undefinedReason: value == null ? 'insufficient_n' : null,
      })),
    })),
  }
  return render(
    <DumbbellChart data={data} metricType={opts.metricType ?? 'mean'} formatting={{ ...AXIS, referenceLine: opts.referenceLine }}
      showVariableN={opts.showVariableN} />,
  ).container
}

/** Every drawn value label (the bold ones) with the box it occupies. */
function valueLabels(container: HTMLElement): Array<{ text: string; box: Box }> {
  return Array.from(container.querySelectorAll('text'))
    .filter(t => (t as SVGTextElement).style.fontWeight === '600')
    .map(t => {
      const el = t as SVGTextElement
      const size = parseFloat(el.style.fontSize)
      const text = el.textContent ?? ''
      return {
        text,
        box: textBoxAt(estimateTextWidth(text, size, 600), size,
          Number(el.getAttribute('x')), Number(el.getAttribute('y')),
          (el.getAttribute('text-anchor') ?? 'start') as 'start' | 'middle' | 'end'),
      }
    })
}

/** The 12 × 12 box of every drawn dot marker — a dot's `<g>` is the one holding its tooltip. */
function dotBoxesDrawn(container: HTMLElement): Box[] {
  return Array.from(container.querySelectorAll('g'))
    .filter(g => g.querySelector(':scope > title'))
    .flatMap(g => Array.from(g.querySelectorAll(':scope > circle, :scope > rect, :scope > polygon')))
    .map(s => {
      let cx: number, cy: number
      if (s.tagName === 'circle') { cx = Number(s.getAttribute('cx')); cy = Number(s.getAttribute('cy')) }
      else if (s.tagName === 'rect') {
        cx = Number(s.getAttribute('x')) + Number(s.getAttribute('width')) / 2
        cy = Number(s.getAttribute('y')) + Number(s.getAttribute('height')) / 2
      } else {
        const pts = (s.getAttribute('points') ?? '').trim().split(/\s+/).map(p => p.split(',').map(Number))
        cx = (Math.min(...pts.map(p => p[0])) + Math.max(...pts.map(p => p[0]))) / 2
        cy = (Math.min(...pts.map(p => p[1])) + Math.max(...pts.map(p => p[1]))) / 2
      }
      return { left: cx - 6, right: cx + 6, top: cy - 6, bottom: cy + 6 }
    })
}

describe('DumbbellChart, one line: every value label clear of every other label and dot', () => {
  /**
   * 60 and 64 are 17.2 px apart: past the 12 px at which the dots jitter, inside the
   * 25.5 px two labels need side by side. #787 hid BOTH; now the larger keeps its place
   * above and the smaller moves below its own dot.
   */
  it('prints both values of a close pair, one above and one below', () => {
    const c = chart([[['A', 60], ['B', 64]]])
    const labels = valueLabels(c)
    expect(labels.map(l => l.text).sort()).toEqual(['60.0', '64.0'])
    const [a, b] = [labels.find(l => l.text === '60.0')!, labels.find(l => l.text === '64.0')!]
    expect(boxesOverlap(a.box, b.box)).toBe(false)
    expect(a.box.top).toBeGreaterThan(b.box.bottom) // 60.0 below, 64.0 above
    expect(c.querySelector('[data-hidden-values-note]')).toBeNull()
  })

  /**
   * Two rows whose pairs both jitter: the upper row's lower label and the lower row's
   * upper label meet across the rows' boundary unless a row is 62 px (it was 56 — the
   * three-group chart printed "67.0" on "71.0" that way). All four print; at 60 or less
   * one of them could not.
   */
  it('prints all four labels of two jittered rows, none on another label or dot', () => {
    const c = chart([[['A', 60], ['B', 61]], [['A', 60], ['B', 61]]])
    const labels = valueLabels(c)
    expect(labels).toHaveLength(4)
    const dots = dotBoxesDrawn(c)
    expect(dots).toHaveLength(4)
    for (const [i, l] of labels.entries()) {
      for (const m of labels.slice(i + 1)) expect(boxesOverlap(l.box, m.box)).toBe(false)
      // above or below its own dot by 2 px, so no label touches any dot's box at all
      expect(dots.filter(d => boxesOverlap(l.box, d)).length).toBe(0)
    }
  })

  /**
   * #1431: the "Group —" mark printed at the plot's left edge, on whatever value label
   * sat there ("Female —" over "0.0%"). It now sits in the name gutter under the row's
   * name, and a label at the axis's start stays inside the plot.
   */
  it('puts the undefined group\'s mark in the name gutter, clear of the value at 0', () => {
    const c = chart([[['Female', null], ['Male', 0]]], { metricType: 'proportion' })
    const mark = c.querySelector('[data-undefined-statistic]') as SVGTextElement
    expect(mark.textContent).toContain('Female —')
    expect(mark.getAttribute('text-anchor')).toBe('end')
    expect(Number(mark.getAttribute('x'))).toBeLessThanOrEqual(220 - 12)
    const zero = valueLabels(c).find(l => l.text === '0.0%')!
    expect(zero).toBeDefined()
    expect(zero.box.left).toBeGreaterThanOrEqual(220 - 1e-6)
    const size = parseFloat(mark.style.fontSize)
    const markText = (mark.lastChild?.textContent ?? '')
    const markBox = textBoxAt(estimateTextWidth(markText, size), size, Number(mark.getAttribute('x')), Number(mark.getAttribute('y')), 'end')
    expect(boxesOverlap(markBox, zero.box)).toBe(false)
  })

  /**
   * The per-question n under each dot is a mark too, so a label that cannot stand above
   * cannot go below onto it either: it is hidden, and the chart says how many it shows
   * (#1757's say-why convention; D1's words).
   */
  it('hides a label with nowhere to go, and says so under the chart', () => {
    const c = chart([[['A', 60], ['B', 64]]], { showVariableN: 'all' })
    expect(valueLabels(c).map(l => l.text)).toEqual(['64.0'])
    expect(c.querySelector('[data-hidden-values-note]')?.textContent).toBe('1 of 2 values shown; the rest do not fit at this width.')
  })

  /**
   * A reference line's label is drawn just above the plot, over the line. A one-group row
   * (48 px) labels its dot almost that high, so a dot ON the reference value would print
   * its value against the line's own number; it takes the place below its dot instead.
   */
  it('keeps a value label off a reference line\'s label', () => {
    const above = valueLabels(chart([[['A', 60]]]))[0]
    cleanup()
    const c = chart([[['A', 60]]], { referenceLine: 60 })
    const moved = valueLabels(c)[0]
    expect(moved.text).toBe('60.0')
    expect(moved.box.top).toBeGreaterThan(above.box.bottom) // now below the dot
    // the reference line's "60", drawn above the plot (the axis tick "60" is below it)
    const ref = Array.from(c.querySelectorAll('text'))
      .find(t => t.textContent === '60' && Number(t.getAttribute('y')) < moved.box.top)!
    const size = parseFloat((ref as SVGTextElement).style.fontSize)
    const refBox = textBoxAt(estimateTextWidth('60', size), size, Number(ref.getAttribute('x')), Number(ref.getAttribute('y')), 'middle')
    expect(boxesOverlap(moved.box, refBox, 3)).toBe(false)
    expect(boxesOverlap(above.box, refBox, 3)).toBe(true) // where it would have gone
  })
})
