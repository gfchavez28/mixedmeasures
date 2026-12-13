/**
 * #1914 — two numeric axes printed values nobody chose (Phase 0, seen on a Canvas and in its Word
 * image): a 100 % stacked axis ended at "100.01", printed on "90"; a grouped bar axis over a negative
 * mean ticked at −3.0909, 1.9091, 6.9091, 11.9091.
 *
 * ⚠️ jsdom draws recharts' tick LINES but not their text (measured: four `tick-line`s, no
 * `tick-value`), so the axis is read from geometry — a tick at the bars' zero base, evenly spaced; the
 * 100 % axis's top from a bar's own width. The words on the axis are checked live.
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

import GroupedScalarBarChart from './GroupedScalarBarChart'
import HorizontalBarChart from './HorizontalBarChart'
import StackedHorizontalBarChart from './StackedHorizontalBarChart'
import { stubChartGlobals } from '@/test-support/recharts-render'
import { axisBelowZero, type BarDatum, type GroupedScalarSection, type StackedBarData } from '@/lib/chart-data'

beforeEach(stubChartGlobals)
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

/** The value axis's tick positions, as drawn (each tick line's x). */
const tickXs = (c: Element) =>
  [...c.querySelectorAll('.recharts-xAxis .recharts-cartesian-axis-tick-line')].map(l => Number(l.getAttribute('x1')))
/** recharts' drawn bars: left and right edges. */
const barEdges = (c: Element) =>
  [...c.querySelectorAll('path.recharts-rectangle')].map(p => {
    const x = Number(p.getAttribute('x')); const w = Number(p.getAttribute('width'))
    return { left: Math.min(x, x + w), right: Math.max(x, x + w), width: Math.abs(w) }
  })

/** The value axis's line: where the plot starts and ends. */
const axisEnds = (c: Element) => {
  const line = c.querySelector('.recharts-xAxis .recharts-cartesian-axis-line')!
  return [Number(line.getAttribute('x1')), Number(line.getAttribute('x2'))]
}

/** The axis's ticks: one at the bars' zero base, the rest evenly spaced from it, and the axis ending on a tick at each end. */
function expectRoundAxisThroughZero(c: Element, zeroPx: number) {
  const ticks = tickXs(c)
  expect(ticks.length, 'ticks drawn').toBeGreaterThanOrEqual(3)
  expect(ticks.some(x => Math.abs(x - zeroPx) < 0.01), `a tick at 0 (x = ${zeroPx}) among ${ticks.join(', ')}`).toBe(true)
  const steps = ticks.slice(1).map((x, i) => x - ticks[i])
  for (const s of steps) expect(Math.abs(s - steps[0])).toBeLessThan(0.01)
  const [start, end] = axisEnds(c)
  expect(ticks[0], 'the axis starts on a tick').toBeCloseTo(start)
  expect(ticks[ticks.length - 1], 'the axis ends on a tick').toBeCloseTo(end)
}

describe('#1914 — a grouped bar axis over a negative mean', () => {
  const SCHOOLS = ['Adams', 'Brook', 'Cedar']
  // The example's *Score Gain* by school: one school's mean below zero.
  const sections: GroupedScalarSection[] = [{
    metricId: 1, metricName: 'Score Gain',
    groups: [
      { groupValue: 'Adams', value: -3.0909, n: 11 },
      { groupValue: 'Brook', value: 4.5, n: 15 },
      { groupValue: 'Cedar', value: 11.9, n: 13 },
    ],
  }]

  it('ticks evenly through 0 — HEAD counted them from −3.0909, so no tick stood at 0', () => {
    const { container } = render(<GroupedScalarBarChart sections={sections} groupValues={SCHOOLS} metricType="mean" />)
    const bars = barEdges(container)
    expect(bars).toHaveLength(3)
    // Every bar runs from 0: the negative one ends there, the positive ones start there.
    const zero = bars[0].right

    expectRoundAxisThroughZero(container, zero)
    expect(bars[1].left).toBeCloseTo(zero)
  })

  it('an axis with nothing below zero keeps its own rule — its first tick at the bars\' base (the control)', () => {
    const positive: GroupedScalarSection[] = [{ ...sections[0], groups: sections[0].groups.map(g => ({ ...g, value: Math.abs(g.value!) })) }]
    const { container } = render(<GroupedScalarBarChart sections={positive} groupValues={SCHOOLS} metricType="mean" />)

    expect(tickXs(container)[0]).toBeCloseTo(barEdges(container)[0].left)
  })
})

describe('#1914 — the ungrouped bar\'s fixed axis (intervals shown) over a negative mean', () => {
  const data: BarDatum[] = [
    { label: 'Pre', value: 3.2, n: 40, ciLower: 1.1, ciUpper: 5.3 } as BarDatum,
    { label: 'Gain', value: -2.37, n: 40, ciLower: -4.81, ciUpper: 0.07 } as BarDatum,
  ]

  it('ticks evenly through 0', () => {
    const { container } = render(<HorizontalBarChart data={data} metricType="mean" showCI isAnimationActive={false} />)
    const bars = barEdges(container)
    expect(bars).toHaveLength(2)

    expectRoundAxisThroughZero(container, bars[0].left)
    expect(bars[1].right).toBeCloseTo(bars[0].left)
  })
})

describe('#1914 — the 100 % stacked axis', () => {
  // Each row's shares rounded to two decimals sum to 100.01, as the server's can.
  const data: StackedBarData = {
    responseLabels: ['Yes', 'No', 'Unsure'],
    colors: { Yes: '#1d4ed8', No: '#0f766e', Unsure: '#7c3aed' },
    rows: [
      { label: 'Q1', fullLabel: 'Q1', metricId: 1, totalN: 3, segments: [
        { label: 'Yes', count: 1, percentage: 33.34 }, { label: 'No', count: 1, percentage: 33.34 }, { label: 'Unsure', count: 1, percentage: 33.33 },
      ] },
    ],
  }

  it('ends at 100 — HEAD widened it to the rounded sum (100.01) and printed that', () => {
    const { container } = render(<StackedHorizontalBarChart data={data} mode="100%" />)
    const bars = barEdges(container)
    const ticks = tickXs(container)
    expect(bars).toHaveLength(3)
    expect(ticks.length).toBeGreaterThanOrEqual(3)

    // The axis's top, from the first segment: 33.34 % of the axis spans its width.
    const plotWidth = ticks[ticks.length - 1] - ticks[0]
    const top = (33.34 * plotWidth) / bars[0].width
    expect(Math.abs(top - 100), `the axis ends at ${top}`).toBeLessThan(1e-6)
  })
})

describe('axisBelowZero', () => {
  it('the Score Gain case: round ends, a round step, 0 among the ticks', () => {
    expect(axisBelowZero([-3.0909, 4.5, 11.9], 13, {})).toEqual({ domain: [-5, 15], ticks: [-5, 0, 5, 10, 15] })
  })

  it('stands down when nothing is below zero, or the researcher set a minimum', () => {
    expect(axisBelowZero([1, 2, 3], 4, {})).toBeNull()
    expect(axisBelowZero([-1, 2], 4, { min: -10 })).toBeNull()
    expect(axisBelowZero([null, undefined], 4, {})).toBeNull()
  })

  it('keeps the researcher\'s Max as set', () => {
    const axis = axisBelowZero([-12, 30], 40, { max: 40 })!
    expect(axis.domain[1]).toBe(40)
    expect(axis.ticks[axis.ticks.length - 1]).toBeLessThanOrEqual(40)
    expect(axis.ticks).toContain(0)
  })

  it('small values take a decimal step and stay round', () => {
    const axis = axisBelowZero([-0.23, 0.41], 0.5, {})!
    expect(axis.ticks).toContain(0)
    for (const t of axis.ticks) expect(Math.abs(t * 10 - Math.round(t * 10))).toBeLessThan(1e-9)
  })
})
