/**
 * G1 — the bar label layer's rules, each where it ALONE decides (the chart-legibility build's
 * Phase 4, 2026-12-09; the scoping's §20).
 *
 * ⚠️ **Why this file exists.** G1's mutation sweep changed each rule of the shared label code
 * one at a time and ran every test that draws a chart: these seven changes passed all 552.
 * Each test below fails on its own change — say what the rule is for before loosening one:
 *  1. names thin on a chart with two categories of one name (recharts then numbers its axis);
 *  2. an undefined group's "—" on an axis wholly below zero stands BELOW the zero line, in its slot;
 *  3. the "—" claims its slot before any value label (#1430: placed first);
 *  4. on a crowded chart, a negative bar's label turns with the others, below its end;
 *  5. where labels compete, the larger value keeps its label — by size, whatever its sign (D1);
 *  6. an inside label on a negative horizontal bar stands at the bar's far end;
 *  7. a figure drawn in sections counts every section's values in its one line.
 *
 * Read against recharts' own drawn rectangles and the DOM's text — never the layer read back.
 * jsdom computes no layout; recharts computes its geometry from the 800-px width it is handed
 * (`recharts-render.ts`). The picture is checked in a browser (`npm run test:charts`).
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
import HorizontalBarChart from './HorizontalBarChart'
import GroupedScalarBarChart from './GroupedScalarBarChart'
import { stubChartGlobals } from '@/test-support/recharts-render'
import { estimateTextWidth, hiddenValuesNote, LINE_ASCENT_EM, LINE_DESCENT_EM, lineHeight } from '@/lib/chart-text-layout'
import { DEFAULT_FORMATTING, shapeGroupedScalarBars, type BarDatum, type GroupedScalarSection } from '@/lib/chart-data'
import type { MetricDefinitionResponse } from '@/lib/api'

beforeEach(stubChartGlobals)
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const FS = DEFAULT_FORMATTING.dataLabelFontSize

/** recharts' drawn bars, by series, as boxes in the svg's units. */
const bars = (c: Element) =>
  [...c.querySelectorAll('.recharts-bar')].flatMap((layer, series) =>
    [...layer.querySelectorAll('path.recharts-rectangle')].map(p => {
      const x = Number(p.getAttribute('x')); const y = Number(p.getAttribute('y'))
      const w = Number(p.getAttribute('width')); const h = Number(p.getAttribute('height'))
      return { series, left: Math.min(x, x + w), right: Math.max(x, x + w), top: Math.min(y, y + h), bottom: Math.max(y, y + h) }
    }))
const valueLabels = (c: Element) =>
  [...c.querySelectorAll('text[data-value-label]')].map(t => ({
    text: [...t.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join(''),
    x: Number(t.getAttribute('x')),
    y: Number(t.getAttribute('y')),
    anchor: t.getAttribute('text-anchor'),
    turned: /^rotate\(-90/.test(t.getAttribute('transform') ?? ''),
  }))
const note = (c: Element) => c.querySelector('[data-hidden-values-note]')?.textContent ?? null
const plotBox = (c: Element) => {
  const r = c.querySelector('defs clipPath rect')!
  const x = Number(r.getAttribute('x')); const y = Number(r.getAttribute('y'))
  return { left: x, top: y, right: x + Number(r.getAttribute('width')), bottom: y + Number(r.getAttribute('height')) }
}
/** Every "—" drawn inside the svg, as its line box (anchored in its middle), in the svg's units. */
const dashes = (c: Element) =>
  [...c.querySelectorAll('svg text[data-undefined-statistic]')].map(t => {
    expect(t.getAttribute('text-anchor')).toBe('middle')
    const w = estimateTextWidth(t.textContent ?? '', FS)
    const x = Number(t.getAttribute('x')); const y = Number(t.getAttribute('y'))
    return { x, left: x - w / 2, right: x + w / 2, top: y - LINE_ASCENT_EM * FS, bottom: y + LINE_DESCENT_EM * FS }
  })
const overlaps = (a: { left: number; right: number; top: number; bottom: number }, b: typeof a) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

const metric = (id: number, results: unknown[]) =>
  ({ id, name: `Q${id}`, metric_type: 'mean', input_source_id: id, input_source_type: 'dataset_column', results } as unknown as MetricDefinitionResponse)
const group = (g: string, mean: number | null) => ({ group_value: g, valid_n: mean == null ? 0 : 5, result_data: { mean } })

describe('the vertical bars (BarLabelLayer under VerticalBarChart)', () => {
  it('1. names thin alike when two categories share a name — recharts then numbers its axis', () => {
    // 44 means at 800 px name every 2nd category (#1911 (a)'s density). Two equal names make
    // recharts number the axis 0…43, so the band is read by POSITION: read by name, it was not
    // found, the names went unthinned, and they ran together.
    const unique: BarDatum[] = Array.from({ length: 44 }, (_, i) => ({ label: `${42 + i}`, value: 10 + (i % 7), n: 30 }))
    const names = (c: Element) => [...c.querySelectorAll('text[transform="rotate(-35)"]')].map(t => t.textContent)
    const control = render(<VerticalBarChart scalarData={unique} metricType="mean" />).container
    expect(names(control)).toHaveLength(22) // positive control: the unique names thin to every 2nd
    cleanup()
    const twins = unique.map((d, i) => (i === 5 ? { ...d, label: unique[4].label } : d))
    const { container } = render(<VerticalBarChart scalarData={twins} metricType="mean" />)
    expect(bars(container)).toHaveLength(44)
    expect(names(container)).toHaveLength(22)
  })

  it('2. on an axis wholly below zero, an undefined group’s "—" stands just below the zero line, in its slot', () => {
    // The bars hang from the zero line at the plot's top, so their empty slot lies BELOW it; above
    // it, the mark would sit in the chart's top margin, on no slot at all.
    const data = shapeGroupedScalarBars([metric(1, [group('A', -2), group('B', -3), group('C', null)])], ['A', 'B', 'C'])
    const { container } = render(
      <VerticalBarChart groupedScalarData={data} groupValues={['A', 'B', 'C']} metricType="mean" formatting={{ xAxisMin: -5, xAxisMax: 0 }} />,
    )
    const drawn = bars(container)
    const marks = dashes(container)
    expect(drawn).toHaveLength(2)
    expect(marks).toHaveLength(1)
    const zero = drawn[0].top
    expect(drawn[1].top).toBeCloseTo(zero, 6) // both bars hang from one line
    expect(zero).toBeCloseTo(plotBox(container).top, 6) // …the plot's top edge
    expect(marks[0].top).toBeGreaterThanOrEqual(zero)
    expect(marks[0].top - zero).toBeLessThan(6)
    for (const bar of drawn) expect(overlaps(marks[0], bar)).toBe(false)
    // C's slot is B's, one pitch on.
    const [a, b] = drawn
    expect(marks[0].x).toBeCloseTo((b.left + b.right) / 2 + (b.left - a.left), 3)
  })

  it('3. the "—" claims its slot before any value label — a short neighbour’s value gives way', () => {
    // 10-px bars at a 14-px pitch: the "—" fits its own slot 2 px clear of both bars, and A's
    // short bar puts its value at the height of the "—" — upright or turned, the two meet.
    const data = shapeGroupedScalarBars([metric(1, [group('A', 1), group('B', null), group('C', 90)])], ['A', 'B', 'C'])
    const { container } = render(
      <VerticalBarChart groupedScalarData={data} groupValues={['A', 'B', 'C']} metricType="mean"
        formatting={{ barSize: 10, xAxisMin: 0, xAxisMax: 100, dataLabels: 'outside' }} />,
    )
    const drawn = bars(container)
    expect(drawn).toHaveLength(2)
    const [a, c] = drawn
    expect(a.right - a.left).toBeCloseTo(10, 6)
    expect(c.left - a.left).toBeCloseTo(28, 6) // two pitches of 14
    expect(a.bottom - a.top).toBeLessThan(lineHeight(FS)) // A's value sits as low as the "—"
    const marks = dashes(container)
    expect(marks).toHaveLength(1)
    expect(marks[0].x).toBeCloseTo((a.left + a.right) / 2 + 14, 3)
    for (const bar of drawn) expect(overlaps(marks[0], bar)).toBe(false)
    // Nothing named under the chart: the mark stood.
    expect(container.querySelectorAll('p[data-undefined-statistic]')).toHaveLength(0)
    // A's value had no room left beside it — hidden, and counted.
    expect(valueLabels(container).map(l => l.text)).toEqual(['90.0'])
    expect(note(container)).toBe(hiddenValuesNote(1, 2))
  })

  it('4. on a crowded chart a negative bar’s label turns with the rest, below the bar’s end', () => {
    const data: BarDatum[] = Array.from({ length: 44 }, (_, i) => ({ label: `${42 + i}`, value: i === 10 ? -8 : 10 + (i % 5), n: 30 }))
    const { container } = render(
      <VerticalBarChart scalarData={data} metricType="mean" formatting={{ dataLabels: 'outside', xAxisMin: -20, xAxisMax: 20 }} />,
    )
    const drawn = valueLabels(container)
    expect(drawn.filter(d => d.text !== '-8.0').every(d => d.turned)).toBe(true) // the chart turned
    const neg = drawn.find(d => d.text === '-8.0')
    expect(neg, 'the negative bar keeps its label').toBeDefined()
    const rect = bars(container)[10]
    expect(rect.bottom).toBeGreaterThan(rect.top)
    expect(neg!.turned).toBe(true)
    // A turned label below its point reads upwards from its far end: the anchor is its top, 3 px under the bar.
    expect(neg!.anchor).toBe('end')
    expect(neg!.y).toBeCloseTo(rect.bottom + 3, 6)
    expect(neg!.x).toBeGreaterThan(rect.left)
    expect(neg!.x).toBeLessThan(rect.right)
  })

  it('5. where two labels cannot both stand, the larger value keeps its label — by size, whatever its sign (D1)', () => {
    // 44 bars alternating 1.0 and −9.0 on an axis that ends at −9: a negative bar has no room
    // below its end, so its label stands above the zero line (turned), where the 1.0s' labels
    // stand too. Each pair can show one: D1 keeps the larger — |−9| beats 1. The bars are 4 px
    // wide so that a label meets only the other LABEL, never a neighbour's bar (at the default
    // width a neighbour's bar blocked the turned label first, and sign never decided anything).
    const data: BarDatum[] = Array.from({ length: 44 }, (_, i) => ({ label: `${42 + i}`, value: i % 2 ? -9 : 1, n: 30 }))
    const { container } = render(
      <VerticalBarChart scalarData={data} metricType="mean" formatting={{ dataLabels: 'outside', barSize: 4, xAxisMin: -9, xAxisMax: 100 }} />,
    )
    const rects = bars(container)
    expect(rects).toHaveLength(44)
    expect(rects[0].right - rects[0].left).toBeCloseTo(4, 6)
    // Precondition: the negative bars end AT the plot's bottom edge — no room below them.
    expect(rects[1].bottom).toBeCloseTo(plotBox(container).bottom, 6)
    const texts = valueLabels(container).map(d => d.text)
    expect(new Set(texts)).toEqual(new Set(['-9.0']))
    expect(texts).toHaveLength(22)
    expect(note(container)).toBe(hiddenValuesNote(22, 44))
  })
})

describe('the horizontal bars', () => {
  it('6. an inside label on a negative bar stands at the bar’s far end — its left — as a positive bar’s at its right', () => {
    const data = [{ label: 'Loss', value: -60, n: 40 }, { label: 'Gain', value: 30, n: 40 }] as BarDatum[]
    const { container } = render(
      <HorizontalBarChart data={data} metricType="mean" formatting={{ dataLabels: 'inside', xAxisMin: -100, xAxisMax: 100 }} isAnimationActive={false} />,
    )
    const drawn = bars(container)
    expect(drawn).toHaveLength(2)
    const [neg, pos] = [...drawn].sort((x, y) => x.left - y.left)
    const labels = valueLabels(container)
    const loss = labels.find(l => l.text === '-60.0')
    expect(loss, 'the negative bar keeps its label').toBeDefined()
    expect(loss!.anchor).toBe('start')
    expect(loss!.x).toBeCloseTo(neg.left + 6, 3)
    // …and the positive bar's stays at its own end. (The chart shares ONE rung: a negative label
    // put at its base moved this one to its base too — the shared rung is the bars' ends.)
    const gain = labels.find(l => l.text === '30.0')!
    expect(gain.anchor).toBe('end')
    expect(gain.x).toBeCloseTo(pos.right - 6, 3)
  })

  it('7. a figure drawn in sections says once how many values ALL its sections show', () => {
    // Two variables, each a section of three schools; in each, the short bar cannot hold its label.
    const SCHOOLS = ['Adams', 'Brook', 'Cedar']
    const section = (id: number, values: number[]): GroupedScalarSection => ({
      metricId: id, metricName: `Q${id}`,
      groups: values.map((value, i) => ({ groupValue: SCHOOLS[i], value, n: 20 })),
    })
    const sections = [section(1, [90, 3, 60]), section(2, [80, 2, 70])]
    const { container } = render(
      <GroupedScalarBarChart sections={sections} groupValues={SCHOOLS} metricType="mean" formatting={{ dataLabels: 'inside' }} />,
    )
    expect(bars(container)).toHaveLength(6)
    expect(valueLabels(container).map(l => l.text).sort()).toEqual(['60.0', '70.0', '80.0', '90.0'])
    expect(container.querySelectorAll('[data-hidden-values-note]')).toHaveLength(1)
    expect(note(container)).toBe(hiddenValuesNote(4, 6))
  })
})
