/**
 * #1430 — on a grouped vertical bar chart, an undefined group's "—" stands in its OWN slot
 * (the chart-legibility build, Phase 3 step 3, 2026-12-08c).
 *
 * Before: `renderXTick` drew the mark at the category's centre — with three groups, on the
 * middle group's bar (the filed repro: A 2, B 3, C undefined → "C —" inside B's bar). Held
 * here against recharts' own drawn rectangles, never the layer read back:
 *  - the mark sits where the undefined group's bar would be, and on no bar;
 *  - the first slot and the last slot both (the mark follows the group, not a side);
 *  - where the slots are narrower than the dash, the mark is not drawn on a neighbour — the
 *    chart names the group under itself instead, with its reason.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, cleanup } from '@testing-library/react'

vi.mock('@/lib/theme-context', async (orig) => {
  const { CHART_COLORS } = await import('@/lib/chart-data')
  return { ...(await orig<typeof import('@/lib/theme-context')>()), useChartColors: () => CHART_COLORS }
})
vi.mock('recharts', async (orig) => {
  const { withSizedResponsiveContainer } = await import('@/test-support/recharts-render')
  return withSizedResponsiveContainer(await orig<typeof import('recharts')>())
})

import VerticalBarChart from './VerticalBarChart'
import { stubChartGlobals } from '@/test-support/recharts-render'
import { estimateTextWidth, LINE_ASCENT_EM, LINE_DESCENT_EM } from '@/lib/chart-text-layout'
import { shapeGroupedScalarBars, DEFAULT_FORMATTING } from '@/lib/chart-data'
import type { MetricDefinitionResponse } from '@/lib/api'

beforeEach(stubChartGlobals)
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const metric = (id: number, results: unknown[]) =>
  ({ id, name: `Q${id}`, metric_type: 'mean', input_source_id: id, input_source_type: 'dataset_column', results } as unknown as MetricDefinitionResponse)
const group = (g: string, mean: number | null) => ({ group_value: g, valid_n: mean == null ? 0 : 5, result_data: { mean } })

/** recharts' drawn bars, by series (one `.recharts-bar` layer per `<Bar>`, in order). */
const bars = (c: HTMLElement) =>
  [...c.querySelectorAll('.recharts-bar')].flatMap((layer, series) =>
    [...layer.querySelectorAll('path.recharts-rectangle')].map(p => {
      const x = Number(p.getAttribute('x')); const y = Number(p.getAttribute('y'))
      const w = Number(p.getAttribute('width')); const h = Number(p.getAttribute('height'))
      return { series, left: x, right: x + w, top: Math.min(y, y + h), bottom: Math.max(y, y + h) }
    }))
/** The `translate(…)` of every ancestor — HEAD drew the mark inside its tick's translated group. */
const offsetOf = (el: Element) => {
  let dx = 0; let dy = 0
  for (let p = el.parentElement; p; p = p.parentElement) {
    const m = /translate\(\s*([-\d.]+)[ ,]+([-\d.]+)\s*\)/.exec(p.getAttribute('transform') ?? '')
    if (m) { dx += Number(m[1]); dy += Number(m[2]) }
  }
  return { dx, dy }
}
/** Every "—" the chart draws inside its svg, as the box the browser would give it, in the svg's own units. */
const dashes = (c: HTMLElement) =>
  [...c.querySelectorAll('svg text[data-undefined-statistic]')].map(t => {
    const fontSize = DEFAULT_FORMATTING.dataLabelFontSize
    const w = estimateTextWidth(t.textContent ?? '', fontSize)
    const { dx, dy } = offsetOf(t)
    const x = Number(t.getAttribute('x')) + dx; const y = Number(t.getAttribute('y')) + dy
    expect(t.getAttribute('text-anchor')).toBe('middle')
    return { text: t.textContent, x, left: x - w / 2, right: x + w / 2, top: y - LINE_ASCENT_EM * fontSize, bottom: y + LINE_DESCENT_EM * fontSize }
  })
const overlaps = (a: { left: number; right: number; top: number; bottom: number }, b: typeof a) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

describe('#1430 — an undefined group is marked in its own slot', () => {
  it('the filed repro (A 2, B 3, C undefined): the mark stands right of B\'s bar, on no bar', () => {
    const data = shapeGroupedScalarBars([metric(1, [group('A', 2), group('B', 3), group('C', null)])], ['A', 'B', 'C'])
    const { container } = render(<VerticalBarChart groupedScalarData={data} groupValues={['A', 'B', 'C']} metricType="mean" />)
    const drawn = bars(container)
    const marks = dashes(container)
    // Population: two bars and one mark, or the comparison below proves nothing.
    expect(drawn.map(b => b.series)).toEqual([0, 1])
    expect(marks).toHaveLength(1)
    const [a, b] = drawn
    // HEAD drew it at the category's centre — B's centre, inside B's bar.
    for (const bar of drawn) expect(overlaps(marks[0], bar), `mark on series ${bar.series}'s bar`).toBe(false)
    expect(Math.abs(marks[0].x - (b.left + b.right) / 2)).toBeGreaterThan(b.right - b.left)
    // C's slot is B's, one pitch on (recharts spaces equal slots).
    const pitch = b.left - a.left
    expect(marks[0].x).toBeCloseTo((b.left + b.right) / 2 + pitch, 3)
    // Just above the base: the bars' bottom edge.
    expect(marks[0].bottom).toBeLessThanOrEqual(b.bottom)
    expect(b.bottom - marks[0].bottom).toBeLessThan(6)
    expect(marks[0].text).toBe('—')
  })

  it('the first slot: A undefined is marked left of B\'s bar', () => {
    const data = shapeGroupedScalarBars([metric(1, [group('A', null), group('B', 3), group('C', 4)])], ['A', 'B', 'C'])
    const { container } = render(<VerticalBarChart groupedScalarData={data} groupValues={['A', 'B', 'C']} metricType="mean" />)
    const drawn = bars(container)
    const marks = dashes(container)
    expect(drawn).toHaveLength(2)
    expect(marks).toHaveLength(1)
    const b = drawn.find(d => d.series === 1)!
    const c = drawn.find(d => d.series === 2)!
    expect(marks[0].x).toBeCloseTo((b.left + b.right) / 2 - (c.left - b.left), 3)
    for (const bar of drawn) expect(overlaps(marks[0], bar)).toBe(false)
  })

  it('slots narrower than the dash: no mark on a neighbour — the group is named under the chart, with its reason', () => {
    // 12 categories × 9 groups at 800 px: recharts squeezes each bar to about 5 px.
    const groups = 'ABCDEFGHI'.split('')
    const data = shapeGroupedScalarBars(
      Array.from({ length: 12 }, (_, i) => metric(i + 1, groups.map((g, k) => group(g, i === 4 && k === 5 ? null : 1 + ((i + k) % 5))))),
      groups,
    )
    const { container } = render(<VerticalBarChart groupedScalarData={data} groupValues={groups} metricType="mean" />)
    const drawn = bars(container)
    expect(drawn.length).toBe(12 * 9 - 1)
    // The squeeze is real: every bar narrower than the dash.
    const dashWidth = estimateTextWidth('—', DEFAULT_FORMATTING.dataLabelFontSize)
    expect(Math.max(...drawn.map(b => b.right - b.left))).toBeLessThan(dashWidth)
    for (const m of dashes(container)) {
      for (const bar of drawn) expect(overlaps(m, bar)).toBe(false)
    }
    expect(dashes(container)).toHaveLength(0)
    const named = [...container.querySelectorAll('p[data-undefined-statistic]')].map(p => p.textContent)
    expect(named).toEqual(['Q5, F — Not computable for this data.'])
    // The line under the chart counts VALUES — one per drawn bar — never the marks.
    const note = container.querySelector('[data-hidden-values-note]')?.textContent ?? ''
    expect(note).toMatch(new RegExp(`^\\d+ of ${drawn.length} values shown`))
  })

  it('labels off: the mark still stands in its slot — it is the only statement that the group has no value', () => {
    const data = shapeGroupedScalarBars([metric(1, [group('A', 2), group('B', 3), group('C', null)])], ['A', 'B', 'C'])
    const { container } = render(
      <VerticalBarChart groupedScalarData={data} groupValues={['A', 'B', 'C']} metricType="mean" formatting={{ dataLabels: 'none' }} />,
    )
    const drawn = bars(container)
    const marks = dashes(container)
    expect(drawn).toHaveLength(2)
    expect(marks).toHaveLength(1)
    for (const bar of drawn) expect(overlaps(marks[0], bar)).toBe(false)
    expect(container.querySelectorAll('text[data-value-label]')).toHaveLength(0)
  })
})
