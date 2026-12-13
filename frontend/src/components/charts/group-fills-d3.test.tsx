/**
 * D3 (decided 2026-12-08) in the drawn charts — the chart-legibility build's Phase 3 step 2.
 *
 * Held here, each against what the chart DREW (recharts' rectangles, the legend's own swatches):
 *  - nine groups draw nine distinct fills: eight colours, and the ninth the first colour with a
 *    pattern (#1889 (a), #1912 (a) — three of the example's nine schools were one purple bar);
 *  - a bar's pattern is defined INSIDE the bar's own <svg>, so an image of one chart carries it;
 *  - the legend swatch draws the same pattern as its bars (drawn twice, they disagreed);
 *  - the legends wrap (#1889 (d));
 *  - the line chart: a marker per group, the ninth line dashed, the legend drawing each line's
 *    marker and dash (#1912 (a), #1434);
 *  - one variable's frequency bars take one colour (D3's second half).
 *
 * jsdom draws no picture: the look is checked in a browser (the Phase 3 kit, `phase3/d3/`).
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
import GroupedScalarBarChart from './GroupedScalarBarChart'
import FrequencyBarChart from './FrequencyBarChart'
import LineChartComponent from './LineChart'
import QualComparisonBar from '@/components/qualitative-analysis/QualComparisonBar'
import { stubChartGlobals } from '@/test-support/recharts-render'
import { GROUP_COMPARISON_COLORS, resolveColorPalette } from '@/lib/chart-data'
import type { BarDatum, GroupedScalarSection, LineChartData } from '@/lib/chart-data'
import type { DemographicComparisonResponse, MetricDefinitionResponse } from '@/lib/api'

beforeEach(stubChartGlobals)
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const SCHOOLS = ['Brookside', 'Frankin', 'Franklin', 'Garfield', 'Jefferson', 'Lincoln', 'Maple Ridge', 'Roosevelt', 'Washington']
const SECTIONS: GroupedScalarSection[] = ['Pre_Score', 'Post_Score'].map((v, i) => ({
  metricId: i + 1,
  metricName: `Student Assessments: ${v}`,
  groups: SCHOOLS.map((g, gi) => ({ groupValue: g, value: 60 + gi + i, n: 9 })),
}))

/** Each drawn series' fill, read off its first rectangle. */
const seriesFills = (root: Element) =>
  [...root.querySelectorAll('.recharts-bar')].map(layer => layer.querySelector('path.recharts-rectangle')?.getAttribute('fill') ?? null)

/** The <pattern> a `url(#…)` fill names, looked up inside the svg that draws it. */
function patternFor(fill: string, within: Element): Element | null {
  const id = /^url\(#(.+)\)$/.exec(fill)?.[1]
  return id ? within.closest('svg')!.querySelector(`pattern[id="${id}"]`) : null
}
/** A pattern's drawing, without its id — what a reader sees. */
const drawing = (p: Element) => p.innerHTML

describe('nine groups draw nine distinct fills (#1889 (a), #1912 (a))', () => {
  it('vertical grouped bars: eight colours, then the first colour with diagonal lines', () => {
    const { container } = render(<VerticalBarChart groupedScalarData={SECTIONS} groupValues={SCHOOLS} metricType="mean" />)
    const fills = seriesFills(container)
    expect(fills).toHaveLength(9)
    expect(fills.slice(0, 8)).toEqual(GROUP_COMPARISON_COLORS)
    expect(fills[8]).toMatch(/^url\(#/)
    const layer = container.querySelectorAll('.recharts-bar')[8]
    const pattern = patternFor(fills[8]!, layer)
    // Defined inside the bar's OWN svg — an image of this chart alone resolves it.
    expect(pattern).not.toBeNull()
    expect(pattern!.getAttribute('data-pattern')).toBe('diagonal')
    expect(pattern!.querySelector('rect')!.getAttribute('fill')).toBe(GROUP_COMPARISON_COLORS[0])
  })

  it('the legend names every group with a swatch, the ninth drawing the SAME pattern as its bars', () => {
    const { container } = render(<VerticalBarChart groupedScalarData={SECTIONS} groupValues={SCHOOLS} metricType="mean" />)
    const legend = container.querySelector('[data-group-legend]')!
    const swatches = [...legend.querySelectorAll('[data-fill-swatch]')]
    expect(swatches.map(s => s.getAttribute('data-fill-swatch'))).toEqual([...Array(8).fill('solid'), 'diagonal'])
    const barPattern = patternFor(seriesFills(container)[8]!, container.querySelectorAll('.recharts-bar')[8])!
    const swatchPattern = swatches[8].querySelector('pattern')!
    expect(drawing(swatchPattern)).toBe(drawing(barPattern))
    expect(swatchPattern.getAttribute('patternTransform')).toBe(barPattern.getAttribute('patternTransform'))
    expect(legend.textContent).toContain('Washington')
  })

  it('the legend wraps onto more rows (#1889 (d))', () => {
    const { container } = render(<GroupedScalarBarChart sections={SECTIONS} groupValues={SCHOOLS} metricType="mean" />)
    const legend = container.querySelector('[data-group-legend]') as HTMLElement
    expect(legend.style.flexWrap).toBe('wrap')
    expect(legend.querySelectorAll('[data-fill-swatch]')).toHaveLength(9)
  })

  it('horizontal grouped bars: each section’s own svg carries the pattern its ninth bar uses', () => {
    const { container } = render(<GroupedScalarBarChart sections={SECTIONS} groupValues={SCHOOLS} metricType="mean" />)
    const svgs = [...container.querySelectorAll('svg.recharts-surface')]
    expect(svgs).toHaveLength(2)
    for (const svg of svgs) {
      const fills = seriesFills(svg)
      expect(fills.slice(0, 8)).toEqual(GROUP_COMPARISON_COLORS)
      const pattern = patternFor(fills[8]!, svg.querySelectorAll('.recharts-bar')[8])
      expect(pattern?.getAttribute('data-pattern')).toBe('diagonal')
    }
    // Two charts on one page never share a pattern id.
    const ids = svgs.flatMap(s => [...s.querySelectorAll('pattern')].map(p => p.id))
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('horizontal grouped FREQUENCY bars: the same fills, and a wrapping legend', () => {
    const scale = ['1', '2', '3']
    const metric = {
      id: 1, name: 'Math_Anxiety', input_source_label: 'Math_Anxiety', origin_context: null, metric_type: 'frequency_distribution',
      results: SCHOOLS.map((g, gi) => ({
        id: gi + 1, group_value: g, valid_n: 10, total_n: 10, computed_at: '2026-12-08T00:00:00Z',
        result_data: { scale_order: scale, counts: { 1: 3, 2: 3, 3: 4 }, percentages: { 1: 30, 2: 30, 3: 40 } },
      })),
    } as unknown as MetricDefinitionResponse
    const { container } = render(<FrequencyBarChart metrics={[metric]} />)
    const svg = container.querySelector('svg.recharts-surface')!
    const fills = seriesFills(svg)
    expect(fills.slice(0, 8)).toEqual(GROUP_COMPARISON_COLORS)
    expect(patternFor(fills[8]!, svg.querySelectorAll('.recharts-bar')[8])?.getAttribute('data-pattern')).toBe('diagonal')
    const legend = container.querySelector('[data-group-legend]') as HTMLElement
    expect(legend.style.flexWrap).toBe('wrap')
    const swatches = [...legend.querySelectorAll('[data-fill-swatch]')]
    expect(swatches[swatches.length - 1].getAttribute('data-fill-swatch')).toBe('diagonal')
  })

  it('a chart of up to eight groups draws no pattern at all', () => {
    const four = SECTIONS.map(s => ({ ...s, groups: s.groups.slice(0, 4) }))
    const { container } = render(<VerticalBarChart groupedScalarData={four} groupValues={SCHOOLS.slice(0, 4)} metricType="mean" />)
    expect(seriesFills(container)).toEqual(GROUP_COMPARISON_COLORS.slice(0, 4))
    expect(container.querySelectorAll('pattern')).toHaveLength(0)
  })

  it('the qualitative comparison bar: the ninth group patterned too', () => {
    const data: DemographicComparisonResponse = {
      groups: SCHOOLS,
      group_totals: Object.fromEntries(SCHOOLS.map(g => [g, { n: 10, participants: 10, total_segments: 10, total_word_count: 100, without_coding: 0 }])),
      codes: [{
        code_id: 1, code_name: 'Trust', category_name: null,
        by_group: Object.fromEntries(SCHOOLS.map((g, gi) => [g, { count: gi + 1, proportion: (gi + 1) / 10, undefined_reason: null, passages: gi + 1 }])),
        delta_proportion: null, test: null,
      }],
    } as unknown as DemographicComparisonResponse
    const { container } = render(<QualComparisonBar data={data} />)
    const fills = seriesFills(container)
    expect(fills.slice(0, 8)).toEqual(GROUP_COMPARISON_COLORS)
    expect(patternFor(fills[8]!, container.querySelectorAll('.recharts-bar')[8])?.getAttribute('data-pattern')).toBe('diagonal')
  })
})

describe('the line chart (#1912 (a), #1434)', () => {
  const data: LineChartData = {
    xLabels: ['Pre_Score', 'Post_Score'],
    series: SCHOOLS.map((g, gi) => ({
      groupValue: g,
      points: ['Pre_Score', 'Post_Score'].map((label, i) => ({ label, metricId: i + 1, value: 60 + gi + i, n: 9 })),
    })),
  }

  it('gives each group a marker from a cycle of five, and dashes the ninth line, whose colour comes round again', () => {
    const { container } = render(<LineChartComponent data={data} metricType="mean" />)
    const lines = [...container.querySelectorAll('.recharts-line-curve')]
    expect(lines).toHaveLength(9)
    expect(lines.slice(0, 8).map(l => l.getAttribute('stroke-dasharray'))).toEqual(Array(8).fill(null))
    expect(lines[8].getAttribute('stroke-dasharray')).toBe('6 3')
    expect(lines.map(l => l.getAttribute('stroke'))).toEqual([...GROUP_COMPARISON_COLORS, GROUP_COMPARISON_COLORS[0]])
  })

  it('makes the axis as deep as its slanted names, and the left margin as wide as the first name’s reach (#1912 (b)(c))', () => {
    const names: LineChartData = {
      xLabels: ['Student Assessments: Pre_Score', 'Student Assessments: Post_Score', 'Student Assessments: Score Gain'],
      series: data.series.slice(0, 2).map(s => ({ ...s, points: [0, 1, 2].map(i => ({ label: `v${i}`, metricId: i + 1, value: 60 + i, n: 9 })) })),
    }
    const { container } = render(<LineChartComponent data={names} metricType="mean" />)
    const svg = container.querySelector('svg.recharts-surface')!
    const clip = svg.querySelector('defs clipPath rect')!
    const plotBottom = Number(clip.getAttribute('y')) + Number(clip.getAttribute('height'))
    // Below the plot: the axis, then (jsdom measures the HTML legend at 0) the 8-px margin.
    const axis = Number(svg.getAttribute('height')) - 8 - plotBottom
    // The same two-line names at the same size and angle as the vertical bars', whose depth
    // Chrome MEASURED at 91.63 px (Phase 2) — the legend sits below that, not on it.
    expect(axis).toBeGreaterThanOrEqual(91.63)
    expect(axis).toBeLessThan(91.63 + 8)
    // The first point sits on the plot's left edge, so the plot starts past the first name's
    // reach, which Chrome measured at 105.37 px ("Student Assessments:" was cut at the edge).
    expect(Number(clip.getAttribute('x'))).toBeGreaterThanOrEqual(105.37)
  })

  it('draws each legend swatch with its line’s own marker and dash — the fifth is not the first', () => {
    const { container } = render(<LineChartComponent data={data} metricType="mean" />)
    const swatches = [...container.querySelectorAll('[data-line-swatch]')]
    expect(swatches.map(s => s.getAttribute('data-line-swatch'))).toEqual(
      ['circle', 'square', 'diamond', 'triangle', 'triangleDown', 'circle', 'square', 'diamond', 'triangle'])
    expect(swatches.map(s => s.getAttribute('data-dash'))).toEqual([...Array(8).fill('solid'), '6 3'])
    // #1434: the swatch is an <svg>, so its marker is drawn (a bare <circle> in a <span> was not).
    expect(swatches.every(s => s.tagName.toLowerCase() === 'svg' && s.querySelector('circle, rect, polygon'))).toBe(true)
    const look = (i: number) => `${swatches[i].querySelector('line')!.getAttribute('stroke')}|${swatches[i].getAttribute('data-line-swatch')}|${swatches[i].getAttribute('data-dash')}`
    expect(look(4)).not.toBe(look(0))
    expect(look(8)).not.toBe(look(0))
  })
})

describe('one variable’s frequency bars take one colour (D3’s second half)', () => {
  it('draws every named answer in the one colour under the default palette', () => {
    const bars: BarDatum[] = SCHOOLS.map(label => ({ label, value: 11.1, count: 1, n: 9 }))
    const { container } = render(<VerticalBarChart frequencyData={bars} />)
    const fills = [...container.querySelectorAll('.recharts-bar path.recharts-rectangle')].map(p => p.getAttribute('fill'))
    expect(fills).toHaveLength(9)
    expect(new Set(fills)).toEqual(new Set([resolveColorPalette('default')[0]]))
  })

  it('still colours answer by answer under a chosen palette', () => {
    const bars: BarDatum[] = SCHOOLS.slice(0, 3).map(label => ({ label, value: 33.3, count: 1, n: 3 }))
    const { container } = render(<VerticalBarChart frequencyData={bars} formatting={{ colorPalette: 'warm' }} />)
    const fills = [...container.querySelectorAll('.recharts-bar path.recharts-rectangle')].map(p => p.getAttribute('fill'))
    expect(fills).toEqual(resolveColorPalette('warm').slice(0, 3))
  })
})
