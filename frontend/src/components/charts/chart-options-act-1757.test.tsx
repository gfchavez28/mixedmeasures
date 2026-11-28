/**
 * #1757 — chart options that were offered and IGNORED by the chart they were for.
 * Where the cheap honest fix was to make the chart read the option, these read
 * what the chart DRAWS (the visibility half is `lib/chart-options-act-1757.test.ts`):
 *
 * - AQ-6: *Color palette* on an ungrouped scalar Vertical Bar and an ungrouped Line —
 *   both drew a fixed blue (`HorizontalBarChart` already took the palette by position).
 * - AQ-8: *Data labels* on a grouped vertical bar, scalar and frequency — none drawn.
 * - AQ-11: the *Data* font on a heatmap — its cell numbers followed *Label*.
 * - #1750: a Frequency Table under *Variable sort* dropped its cumulative columns and
 *   never moved its groups.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, cleanup, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'

vi.mock('@/lib/theme-context', async (orig) => {
  const { CHART_COLORS } = await import('@/lib/chart-data')
  return {
    ...(await orig<typeof import('@/lib/theme-context')>()),
    useChartColors: () => CHART_COLORS,
    useTheme: () => ({ isDark: false }),
  }
})
vi.mock('recharts', async (orig) => {
  const { withSizedResponsiveContainer } = await import('@/test-support/recharts-render')
  return withSizedResponsiveContainer(await orig<typeof import('recharts')>())
})

import VerticalBarChart from './VerticalBarChart'
import LineChart from './LineChart'
import HeatmapTable from './HeatmapTable'
import DetailedFrequencyTable from './DetailedFrequencyTable'
import { stubChartGlobals } from '@/test-support/recharts-render'
import { COLOR_PALETTES, DEFAULT_FORMATTING, shapeHeatmapRows, type GroupedScalarSection } from '@/lib/chart-data'
import type { MetricDefinitionResponse } from '@/lib/api'

beforeEach(stubChartGlobals)
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

// 'warm' starts with a red no default colour shares, so a fixed blue cannot pass.
const WARM = COLOR_PALETTES.warm

const barFills = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('path.recharts-rectangle')).map(p => p.getAttribute('fill'))

describe('AQ-6 — an ungrouped chart takes the palette', () => {
  it('a scalar Vertical Bar is drawn in the palette\'s first colour (one series, one colour)', () => {
    const { container } = render(
      <VerticalBarChart
        scalarData={[{ label: 'Q1', value: 3, n: 5 }, { label: 'Q2', value: 4, n: 5 }]}
        metricType="mean"
        formatting={{ colorPalette: 'warm' }}
      />,
    )
    expect(barFills(container)).toEqual([WARM[0], WARM[0]])
  })

  it('…the default palette keeps the blue every existing figure drew', () => {
    const { container } = render(
      <VerticalBarChart scalarData={[{ label: 'Q1', value: 3, n: 5 }]} metricType="mean" />,
    )
    expect(barFills(container)).toEqual(['#3b82f6'])
  })

  it('…and a variable group\'s own colour still wins', () => {
    const { container } = render(
      <VerticalBarChart
        scalarData={[{ label: 'Q1', value: 3, n: 5, color: '#123456' }, { label: 'Q2', value: 4, n: 5 }]}
        metricType="mean"
        formatting={{ colorPalette: 'warm' }}
      />,
    )
    expect(barFills(container)).toEqual(['#123456', WARM[0]])
  })

  it('an ungrouped Line is drawn in the palette\'s first colour', () => {
    const { container } = render(
      <LineChart
        data={{
          xLabels: ['Q1', 'Q2'],
          series: [{ groupValue: null, points: [
            { label: 'Q1', metricId: 1, value: 3, n: 5 },
            { label: 'Q2', metricId: 2, value: 4, n: 5 },
          ] }],
        }}
        metricType="mean"
        formatting={{ colorPalette: 'warm' }}
      />,
    )
    const line = container.querySelector('path.recharts-line-curve')
    expect(line).not.toBeNull()
    expect(line!.getAttribute('stroke')).toBe(WARM[0])
  })
})

describe('AQ-8 — a grouped vertical bar draws its data labels', () => {
  const sections: GroupedScalarSection[] = [
    { metricId: 1, metricName: 'Q1', groups: [{ groupValue: 'East', value: 3.25, n: 5 }, { groupValue: 'West', value: 4.75, n: 6 }] },
  ]
  const labelTexts = (container: HTMLElement) =>
    Array.from(container.querySelectorAll('text[aria-hidden="true"]')).map(t => t.textContent)

  it('scalar: one label per bar while labels are on', () => {
    const { container } = render(
      <VerticalBarChart groupedScalarData={sections} groupValues={['East', 'West']} metricType="mean"
        formatting={{ dataLabels: 'outside' }} />,
    )
    expect(labelTexts(container)).toEqual(expect.arrayContaining(['3.3', '4.8']))
  })

  it('scalar control: none while labels are off', () => {
    const { container } = render(
      <VerticalBarChart groupedScalarData={sections} groupValues={['East', 'West']} metricType="mean"
        formatting={{ dataLabels: 'none' }} />,
    )
    expect(labelTexts(container)).not.toContain('3.3')
  })

  it('frequency: one label per bar while labels are on', () => {
    const { container } = render(
      <VerticalBarChart
        groupedFrequencyData={{
          metricId: 1, metricName: 'Q1',
          groups: [
            { groupValue: 'East', bars: [{ label: 'Yes', value: 62.5, count: 5, n: 8 }, { label: 'No', value: 37.5, count: 3, n: 8 }] },
            { groupValue: 'West', bars: [{ label: 'Yes', value: 25, count: 2, n: 8 }, { label: 'No', value: 75, count: 6, n: 8 }] },
          ],
        }}
        groupValues={['East', 'West']}
        formatting={{ dataLabels: 'outside' }}
      />,
    )
    expect(labelTexts(container)).toEqual(expect.arrayContaining(['62.5%', '75.0%']))
  })
})

function freqMetric(id: number, results: { group: string | null; counts: Record<string, number> }[]): MetricDefinitionResponse {
  return {
    id,
    metric_type: 'frequency_distribution',
    column_name: `v${id}`,
    column_text: `Variable ${id}`,
    results: results.map(({ group, counts }, i) => {
      const n = Object.values(counts).reduce((a, b) => a + b, 0)
      return {
        id: id * 100 + i,
        group_value: group,
        valid_n: n,
        total_n: n,
        result_data: {
          scale_order: Object.keys(counts),
          counts,
          percentages: Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, (v / n) * 100])),
        },
      }
    }),
  } as unknown as MetricDefinitionResponse
}

describe('AQ-11 — a heatmap\'s cell numbers are sized by the Data font', () => {
  it('the cell reads `dataLabelFontSize`, not `labelFontSize`', () => {
    const data = shapeHeatmapRows([freqMetric(1, [{ group: null, counts: { Yes: 3, No: 1 } }])])
    const { container } = render(
      <HeatmapTable data={data} display="percentage" scaling="relative"
        formatting={{ ...DEFAULT_FORMATTING, labelFontSize: 11, dataLabelFontSize: 17 }} />,
    )
    const cell = Array.from(container.querySelectorAll('td')).find(td => td.textContent === '75.0%')
    expect(cell).toBeDefined()
    expect(cell!.style.fontSize).toBe('17px')
  })
})

describe('#1750 — the Frequency Table under Variable sort', () => {
  it('keeps its cumulative columns under every sort', () => {
    for (const sortOrder of ['none', 'asc', 'desc', 'data_desc', 'data_asc', 'custom'] as const) {
      cleanup()
      render(<DetailedFrequencyTable metrics={[freqMetric(1, [{ group: null, counts: { Yes: 3, No: 1 } }])]} sortOrder={sortOrder} />)
      expect(screen.getByRole('columnheader', { name: 'Cum. #' }), sortOrder).toBeInTheDocument()
      expect(screen.getByRole('columnheader', { name: 'Cum. %' }), sortOrder).toBeInTheDocument()
    }
  })

  it('orders its groups, as every other chart type does', () => {
    const m = freqMetric(1, [
      { group: 'Ashford', counts: { Yes: 3, No: 1 } },
      { group: 'Brook', counts: { Yes: 2, No: 2 } },
      { group: 'Carlow', counts: { Yes: 1, No: 3 } },
    ])
    const groupHeads = (container: HTMLElement) =>
      Array.from(container.querySelectorAll('span.font-semibold')).map(s => s.textContent)
    const asc = render(<DetailedFrequencyTable metrics={[m]} sortOrder="asc" />)
    expect(groupHeads(asc.container)).toEqual(['Ashford', 'Brook', 'Carlow'])
    cleanup()
    const desc = render(<DetailedFrequencyTable metrics={[m]} sortOrder="desc" />)
    expect(groupHeads(desc.container)).toEqual(['Carlow', 'Brook', 'Ashford'])
  })
})
