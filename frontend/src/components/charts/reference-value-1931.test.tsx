/**
 * #1931 — a horizontal bar chart's reference line never showed its value: recharts drew the number
 * above the line's upper end — the plot's top edge — into a 4-px (grouped: 2-px) margin, so the
 * whole line of text fell outside the chart, on screen and in every export. The value now stands
 * above the plot, centred on its line, in a row the chart keeps for it (`ReferenceLabelLayer`, the
 * Data Quality chart's markers since #1916).
 *
 * Read from what recharts DREW in jsdom (which computes no layout but draws recharts' own
 * geometry): the plot's clip rectangle, the reference line's x, the value's `<text>`. Its box is
 * the module's line box at the drawn font size. The picture is the browser check's
 * (`horizontal-reference-line-on-a-bar`, `grouped-scalar-reference-line-at-axis-end`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'

vi.mock('@/lib/theme-context', async (orig) => {
  const { CHART_COLORS } = await import('@/lib/chart-data')
  return { ...(await orig<typeof import('@/lib/theme-context')>()), useChartColors: () => CHART_COLORS }
})
vi.mock('recharts', async (orig) => {
  const { withSizedResponsiveContainer } = await import('@/test-support/recharts-render')
  return withSizedResponsiveContainer(await orig<typeof import('recharts')>())
})

import HorizontalBarChart from './HorizontalBarChart'
import GroupedScalarBarChart from './GroupedScalarBarChart'
import { stubChartGlobals } from '@/test-support/recharts-render'
import { LINE_ASCENT_EM } from '@/lib/chart-text-layout'
import type { BarDatum, GroupedScalarSection } from '@/lib/chart-data'

beforeAll(() => stubChartGlobals())
afterAll(() => vi.unstubAllGlobals())
afterEach(cleanup)

const datum = (label: string, value: number): BarDatum => ({ label, value, n: 20 } as BarDatum)
const BARS = [datum('Q1 Attended', 50), datum('Q2 Useful', 30), datum('Q3 Again', 72)]

/** Each drawn chart's plot (its clip rectangle), reference line x, and reference value. */
function read(container: HTMLElement) {
  return [...container.querySelectorAll('svg.recharts-surface')].map(svg => {
    const clip = svg.querySelector('defs clipPath rect')!
    const plotTop = Number(clip.getAttribute('y'))
    const plotHeight = Number(clip.getAttribute('height'))
    const line = svg.querySelector('.recharts-reference-line line, line.recharts-reference-line-line')
    const value = svg.querySelector<SVGTextElement>('[data-reference-label]')
    return {
      plotTop, plotHeight,
      lineX: line ? Number(line.getAttribute('x1')) : null,
      value: value ? { text: value.textContent, x: Number(value.getAttribute('x')), y: Number(value.getAttribute('y')), fontSize: Number(value.getAttribute('font-size')) } : null,
      // recharts' own label, which drew the value outside the chart
      rechartsLabel: svg.querySelector('.recharts-reference-line .recharts-label, .recharts-reference-line text'),
    }
  })
}

function expectValueAbovePlot(c: ReturnType<typeof read>[number], text: string) {
  expect(c.value, 'the reference value is drawn').not.toBeNull()
  expect(c.value!.text).toBe(text)
  expect(c.lineX).not.toBeNull()
  expect(c.value!.x).toBeCloseTo(c.lineX!, 6) // centred on its line
  expect(c.value!.y, 'its baseline above the plot').toBeLessThanOrEqual(c.plotTop)
  expect(c.value!.y - LINE_ASCENT_EM * c.value!.fontSize, 'its top inside the chart').toBeGreaterThanOrEqual(0)
  expect(c.rechartsLabel, "recharts' own label is gone").toBeNull()
}

describe('#1931 — the horizontal bar chart draws its reference value', () => {
  const draw = (referenceLine?: number) => render(
    <HorizontalBarChart data={BARS} metricType="proportion" fixedDimensions={{ width: 800, height: 300 }} isAnimationActive={false}
      formatting={referenceLine == null ? {} : { referenceLine }} />,
  ).container

  it('above the plot, on its line, inside the chart', () => {
    const [c] = read(draw(50))
    expectValueAbovePlot(c, '50')
  })

  it('the plot keeps its height: the chart grows by the row', () => {
    const [without] = read(draw())
    cleanup()
    const [withLine] = read(draw(50))
    expect(withLine.plotHeight).toBe(without.plotHeight)
    expect(withLine.plotTop).toBeGreaterThan(without.plotTop)
    expect(without.value).toBeNull()
  })
})

describe('#1931 — the grouped scalar bars draw it in every section', () => {
  const sections: GroupedScalarSection[] = [
    { metricId: 1, metricName: 'Post_Score', groups: [{ groupValue: 'Adams', value: 62, n: 10 }, { groupValue: 'Brook', value: 71, n: 10 }] },
    { metricId: 2, metricName: 'Pre_Score', groups: [{ groupValue: 'Adams', value: 48, n: 10 }, { groupValue: 'Brook', value: 52.5, n: 10 }] },
  ]
  const draw = (referenceLine?: number) => render(
    <GroupedScalarBarChart sections={sections} groupValues={['Adams', 'Brook']} metricType="mean"
      formatting={{ xAxisMin: 0, xAxisMax: 100, ...(referenceLine == null ? {} : { referenceLine }) }} />,
  ).container

  it('at the axis end, above each section’s plot, inside it', () => {
    const charts = read(draw(100))
    expect(charts).toHaveLength(2)
    for (const c of charts) expectValueAbovePlot(c, '100')
  })

  it('each section’s plot keeps its height', () => {
    const without = read(draw()).map(c => c.plotHeight)
    cleanup()
    expect(read(draw(100)).map(c => c.plotHeight)).toEqual(without)
  })
})
