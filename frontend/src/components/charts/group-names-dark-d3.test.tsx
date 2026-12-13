/**
 * On a DARK chart, each chart draws its group names in the dark shades (D3, 2026-12-08).
 *
 * The light shades were drawn in both themes — on the dark chart surface the crimson name
 * measured 2.00:1 and the violet 2.26:1 (seen building D3's pictures). `resolveGroupTextColors`
 * takes the theme; this file holds each CHART to passing it, by rendering on the dark palette
 * `useChartColors` returns (a chart reads the theme from that palette, `chartIsDark`).
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, cleanup } from '@testing-library/react'

vi.mock('@/lib/theme-context', async (orig) => {
  const { CHART_COLORS_DARK } = await import('@/lib/chart-data')
  return { ...(await orig<typeof import('@/lib/theme-context')>()), useChartColors: () => CHART_COLORS_DARK }
})
vi.mock('recharts', async (orig) => {
  const { withSizedResponsiveContainer } = await import('@/test-support/recharts-render')
  return withSizedResponsiveContainer(await orig<typeof import('recharts')>())
})

import GroupedScalarBarChart from './GroupedScalarBarChart'
import FrequencyBarChart from './FrequencyBarChart'
import DumbbellChart from './DumbbellChart'
import { stubChartGlobals } from '@/test-support/recharts-render'
import { CHART_COLORS_DARK, GROUP_TEXT_COLORS_DARK, type DumbbellData, type GroupedScalarSection } from '@/lib/chart-data'
import type { MetricDefinitionResponse } from '@/lib/api'

beforeEach(stubChartGlobals)
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const GROUPS = ['Brookside', 'Frankin', 'Franklin', 'Garfield']
/** The colour a legend draws a group's name in (its `<span>` beside the swatch). */
const legendNameColor = (root: Element, name: string) => {
  const span = [...root.querySelectorAll('[data-group-legend] span span')].find(s => s.textContent === name) as HTMLElement | undefined
  return span?.style.color
}
/** jsdom reports an inline colour as `rgb(…)`. */
const rgb = (hex: string) => `rgb(${[1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`

describe('group names on a dark chart', () => {
  it('the grouped scalar bars’ legend', () => {
    const sections: GroupedScalarSection[] = [{ metricId: 1, metricName: 'Post_Score', groups: GROUPS.map((g, i) => ({ groupValue: g, value: 60 + i, n: 9 })) }]
    const { container } = render(<GroupedScalarBarChart sections={sections} groupValues={GROUPS} metricType="mean" />)
    GROUPS.forEach((g, i) => expect(legendNameColor(container, g)).toBe(rgb(GROUP_TEXT_COLORS_DARK[i])))
  })

  it('the grouped frequency bars’ legend', () => {
    const metric = {
      id: 1, name: 'Q', input_source_label: 'Q', origin_context: null, metric_type: 'frequency_distribution',
      results: GROUPS.map((g, gi) => ({
        id: gi + 1, group_value: g, valid_n: 10, total_n: 10, computed_at: '2026-12-08T00:00:00Z',
        result_data: { scale_order: ['1', '2'], counts: { 1: 5, 2: 5 }, percentages: { 1: 50, 2: 50 } },
      })),
    } as unknown as MetricDefinitionResponse
    const { container } = render(<FrequencyBarChart metrics={[metric]} />)
    GROUPS.forEach((g, i) => expect(legendNameColor(container, g)).toBe(rgb(GROUP_TEXT_COLORS_DARK[i])))
  })

  // #1918's palette half (option (i), 2026-12-11b): under a chosen palette the legend's names are
  // in the chart's text colour; the swatch beside each keeps the palette's colour.
  it('under a chosen palette the legend names its groups in the text colour', () => {
    const sections: GroupedScalarSection[] = [{ metricId: 1, metricName: 'Post_Score', groups: GROUPS.map((g, i) => ({ groupValue: g, value: 60 + i, n: 9 })) }]
    const { container } = render(<GroupedScalarBarChart sections={sections} groupValues={GROUPS} metricType="mean" formatting={{ colorPalette: 'warm' }} />)
    GROUPS.forEach(g => expect(legendNameColor(container, g)).toBe(rgb(CHART_COLORS_DARK.text)))
  })

  it('the dumbbell’s two-group row names its groups in the dark shades', () => {
    const data: DumbbellData = {
      groupValues: GROUPS.slice(0, 2),
      rows: [{ label: 'Post_Score', metricId: 1, dots: GROUPS.slice(0, 2).map((g, i) => ({ groupValue: g, value: 60 + 10 * i, n: 9 })) }],
    }
    const { container } = render(<DumbbellChart data={data} metricType="mean" />)
    const named = [...container.querySelectorAll('svg text')].filter(t => GROUPS.slice(0, 2).includes(t.textContent ?? ''))
    expect(named.length).toBeGreaterThan(0)
    for (const t of named) {
      const i = GROUPS.indexOf(t.textContent!)
      expect(t.getAttribute('fill')).toBe(GROUP_TEXT_COLORS_DARK[i])
    }
  })
})
