/**
 * #1942 — a value label drawn INSIDE a bar is black or white, whichever reads on THAT bar, on every
 * chart that draws one, under the default *Patterns* setting (off).
 *
 * It was white whatever the bar: `insideLabelPaint` returned white with Patterns off, and the label
 * layer fell back to a fixed `insideColor="#fff"` wherever a chart passed no per-series paint — every
 * chart whose bars in ONE series have colours of their own (an answer's, a code's). Measured: white
 * reads below 4.5:1 on 15 of the default stacked bar's 16 answer colours (yellow 1.92:1). The label
 * layer now asks each bar's fill (`insideFill`, required), the stacked layers take a paint per
 * segment, and the rule is `chart-fills.ts::insideLabelPaint` (black or white by `getContrastColor`).
 *
 * Each chart is drawn with bars of a pale colour and a dark one, and every label is read against
 * the bar drawn under it — population first (a chart that drew no label would pass).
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

import HorizontalBarChart from './HorizontalBarChart'
import FrequencyBarChart from './FrequencyBarChart'
import VerticalBarChart from './VerticalBarChart'
import StackedHorizontalBarChart from './StackedHorizontalBarChart'
import QualBarChart from '@/components/qualitative-analysis/QualBarChart'
import QualStackedBar from '@/components/qualitative-analysis/QualStackedBar'
import { stubChartGlobals } from '@/test-support/recharts-render'
import { getContrastColor } from '@/lib/utils'
import type { BarDatum, StackedBarData } from '@/lib/chart-data'
import type { MetricDefinitionResponse, SourceFrequenciesResponse } from '@/lib/api'

beforeEach(stubChartGlobals)
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const PALE = '#fef08a' // white on it: 1.16:1
const DARK = '#1e3a5f' // white on it: 11.3:1

/** Each value label drawn, with the fill of the bar its anchor sits on. */
function labelsOnBars(c: Element) {
  const bars = [...c.querySelectorAll('path.recharts-rectangle')].map(p => {
    const x = Number(p.getAttribute('x')); const y = Number(p.getAttribute('y'))
    const w = Number(p.getAttribute('width')); const h = Number(p.getAttribute('height'))
    return { left: Math.min(x, x + w), right: Math.max(x, x + w), top: Math.min(y, y + h), bottom: Math.max(y, y + h), fill: p.getAttribute('fill') }
  })
  return [...c.querySelectorAll('text[data-value-label]')].map(t => {
    const x = Number(t.getAttribute('x')); const y = Number(t.getAttribute('y'))
    const bar = bars.find(b => b.left <= x && x <= b.right && b.top <= y && y <= b.bottom)
    return { text: t.textContent, fill: t.getAttribute('fill'), barFill: bar?.fill ?? null }
  })
}

/** Every label sits on a bar, and reads on it; both answers occur (so all-white cannot pass). */
function expectEachReads(c: Element, minimum: number) {
  const labels = labelsOnBars(c)
  expect(labels.length, 'labels drawn inside bars').toBeGreaterThanOrEqual(minimum)
  for (const l of labels) {
    expect(l.barFill, `${l.text}: on a bar`).not.toBeNull()
    expect(l.fill, `${l.text} on ${l.barFill}`).toBe(getContrastColor(l.barFill!))
  }
  return labels
}

const datum = (label: string, value: number, extra: Partial<BarDatum> = {}): BarDatum => ({ label, value, n: 40, ...extra } as BarDatum)

describe('#1942 — a label inside a bar reads on that bar (Patterns off)', () => {
  it('the descriptive horizontal bars: a colour per bar', () => {
    const { container } = render(
      <HorizontalBarChart data={[datum('Pale', 90, { color: PALE }), datum('Dark', 80, { color: DARK })]} metricType="proportion"
        formatting={{ dataLabels: 'inside', xAxisMax: 100 }} isAnimationActive={false} />,
    )
    const labels = expectEachReads(container, 2)
    expect(labels.map(l => l.fill).sort()).toEqual(['#000000', '#ffffff'])
  })

  it('one variable’s frequency bars: the one default colour reads in black (white was 3.68:1)', () => {
    const metric = {
      id: 1, name: 'Q1', input_source_label: 'Q1', origin_context: null, metric_type: 'frequency_distribution',
      results: [{ id: 1, group_value: null, valid_n: 10, total_n: 10, computed_at: '2026-12-11T00:00:00Z',
        result_data: { scale_order: ['Yes', 'No'], counts: { Yes: 7, No: 3 }, percentages: { Yes: 70, No: 30 } } }],
    } as unknown as MetricDefinitionResponse
    const { container } = render(<FrequencyBarChart metrics={[metric]} formatting={{ dataLabels: 'inside' }} />)
    const labels = expectEachReads(container, 1)
    expect(labels.every(l => l.fill === '#000000')).toBe(true)
  })

  it('the vertical frequency bars: a colour per bar', () => {
    const { container } = render(
      <VerticalBarChart frequencyData={[datum('Pale', 80), datum('Dark', 80)]}
        formatting={{ dataLabels: 'inside', xAxisMin: 0, xAxisMax: 100, customColors: { Pale: PALE, Dark: DARK } }} />,
    )
    const labels = expectEachReads(container, 2)
    expect(labels.map(l => l.fill).sort()).toEqual(['#000000', '#ffffff'])
  })

  it('the Analysis stacked bar: a colour per answer', () => {
    const data: StackedBarData = {
      responseLabels: ['Pale', 'Dark'], colors: { Pale: PALE, Dark: DARK },
      rows: [{ label: 'Q1', fullLabel: 'Q1', metricId: 1, totalN: 10, segments: [{ label: 'Pale', count: 5, percentage: 50 }, { label: 'Dark', count: 5, percentage: 50 }] }],
    }
    const { container } = render(<StackedHorizontalBarChart data={data} mode="100%" formatting={{ dataLabels: 'inside' }} />)
    const labels = expectEachReads(container, 2)
    expect(labels.map(l => l.fill).sort()).toEqual(['#000000', '#ffffff'])
  })

  // The qualitative charts colour a bar by its CODE — a colour the researcher chose.
  const codesFreq = (colors: string[], counts: number[]): SourceFrequenciesResponse => ({
    group_by: null,
    codes: colors.map((color, i) => ({
      id: 101 + i, name: `Code ${i + 1}`, color, category_id: null, category_name: null, is_universal: false,
      numeric_id: i + 1, participant_count: 0, record_count: 0,
    })),
    sources: [{
      source_type: 'conversation', source_id: 900, source_label: 'Interview 1', dataset_id: null, dataset_name: null,
      total_segments: 30, total_word_count: 600, coded_segments: 20, import_order: 0,
      code_counts: Object.fromEntries(colors.map((_, i) => [String(101 + i), { count: counts[i], word_count: counts[i] * 10 }])),
      groups: null,
    }],
    totals: {
      total_segments: 30, total_word_count: 600, coded_segments: 20, total_sources: 1, total_conversations: 1,
      total_documents: 0, total_observations: 0, total_text_columns: 0, coded_transcript_segments: 20, coded_texts: 0,
      total_participants: 0, total_records: 0, unlinked_speaker_count: 0,
    },
  }) as unknown as SourceFrequenciesResponse

  it('the qualitative bar: a colour per code', () => {
    const { container } = render(
      <QualBarChart data={codesFreq([PALE, DARK], [400, 380])} valueMode="count" denominatorMode="total" sortOrder="alpha" customOrder={[]} dataLabels="inside" />,
    )
    const labels = expectEachReads(container, 2)
    expect(labels.map(l => l.fill).sort()).toEqual(['#000000', '#ffffff'])
  })

  it('the qualitative stacked bar: a colour per code', () => {
    const { container } = render(
      <QualStackedBar data={codesFreq([PALE, DARK], [10, 10])} orientation="sources-rows" sortOrder="import" customOrder={[]} dataLabels="inside" />,
    )
    const labels = expectEachReads(container, 2)
    expect(labels.map(l => l.fill).sort()).toEqual(['#000000', '#ffffff'])
  })
})
