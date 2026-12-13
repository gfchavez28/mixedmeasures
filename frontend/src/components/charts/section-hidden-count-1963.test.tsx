/**
 * #1963 — "N of M values shown" under a figure drawn in sections counts only the sections it
 * still draws.
 *
 * A sectioned figure (`useSectionLabelLayouts`) sums each section's last report. A section can
 * stop drawing while its key stays — every answer hidden (`SingleFrequencyChart`), every answer
 * hidden under groups (`GroupedSingleFrequencyChart`), no group left (`SingleGroupedScalarChart`)
 * — and the line under the figure went on counting it: the audit's run read "2 of 42 values
 * shown" with the 40-answer section gone. The layer now withdraws its report when it unmounts
 * (`lib/bar-label-layout.ts::useWithdrawLayoutOnLeave`), so each of the three arms is held here,
 * each with a control that a section still drawn keeps its count.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import type { MetricDefinitionResponse } from '@/lib/api'
import type { GroupedScalarSection } from '@/lib/chart-data'

vi.mock('recharts', async (orig) => {
  const { withSizedResponsiveContainer } = await import('@/test-support/recharts-render')
  return withSizedResponsiveContainer(await orig<typeof import('recharts')>())
})
vi.mock('@/lib/theme-context', async (orig) => {
  const { CHART_COLORS } = await import('@/lib/chart-data')
  return { ...(await orig<typeof import('@/lib/theme-context')>()), useChartColors: () => CHART_COLORS }
})

import FrequencyBarChart from './FrequencyBarChart'
import GroupedScalarBarChart from './GroupedScalarBarChart'
import { stubChartGlobals } from '@/test-support/recharts-render'
import { hiddenValuesNote } from '@/lib/chart-text-layout'

beforeEach(stubChartGlobals)
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const notes = (c: Element) => [...c.querySelectorAll('[data-hidden-values-note]')].map(n => n.textContent)
const sectionCount = (c: Element) => c.querySelectorAll('.recharts-wrapper').length

/** One frequency variable; `group` makes it one result per group value. */
function freqMetric(id: number, labels: string[], pct: number[], groups: (string | null)[] = [null]): MetricDefinitionResponse {
  return {
    id, name: `V${id}`, metric_type: 'frequency_distribution', input_source_id: id, input_source_type: 'dataset_column',
    results: groups.map(g => ({
      group_value: g, valid_n: 100,
      result_data: {
        scale_order: labels,
        counts: Object.fromEntries(labels.map((l, i) => [l, pct[i]])),
        percentages: Object.fromEntries(labels.map((l, i) => [l, pct[i]])),
      },
    })),
  } as unknown as MetricDefinitionResponse
}

// Forty short bars labelled inside: none of their labels fits. Two long ones: both fit.
const MANY = Array.from({ length: 40 }, (_, i) => `x${i}`)
const manyPct = MANY.map((_, i) => 1 + (i % 5))

describe('#1963 — a section that stops drawing leaves the figure\'s count', () => {
  it('frequency bars: every answer of one variable hidden', () => {
    const ms = [freqMetric(1, MANY, manyPct), freqMetric(2, ['a', 'b'], [40, 60])]
    const r = render(<FrequencyBarChart metrics={ms} display="percentage" formatting={{ dataLabels: 'inside' }} />)
    expect(sectionCount(r.container)).toBe(2)
    expect(notes(r.container)).toEqual([hiddenValuesNote(2, 42)])

    r.rerender(<FrequencyBarChart metrics={ms} display="percentage" formatting={{ dataLabels: 'inside' }} hiddenLabels={MANY} />)
    expect(sectionCount(r.container)).toBe(1)
    expect(notes(r.container)).toEqual([])

    // Control: hide the section that FITS instead — the crowded one still says what it hides.
    r.rerender(<FrequencyBarChart metrics={ms} display="percentage" formatting={{ dataLabels: 'inside' }} hiddenLabels={['a', 'b']} />)
    expect(sectionCount(r.container)).toBe(1)
    expect(notes(r.container)).toEqual([hiddenValuesNote(0, 40)])
  })

  it('grouped frequency bars: every answer of one variable hidden', () => {
    const groups = ['A', 'B']
    const ms = [freqMetric(1, MANY, manyPct, groups), freqMetric(2, ['a', 'b'], [40, 60], groups)]
    const r = render(<FrequencyBarChart metrics={ms} display="percentage" formatting={{ dataLabels: 'inside' }} />)
    expect(sectionCount(r.container)).toBe(2)
    const [before] = notes(r.container)
    expect(before, 'the crowded section hides labels').toBeTruthy()

    r.rerender(<FrequencyBarChart metrics={ms} display="percentage" formatting={{ dataLabels: 'inside' }} hiddenLabels={MANY} />)
    expect(sectionCount(r.container)).toBe(1)
    expect(notes(r.container)).toEqual([])

    r.rerender(<FrequencyBarChart metrics={ms} display="percentage" formatting={{ dataLabels: 'inside' }} hiddenLabels={['a', 'b']} />)
    expect(sectionCount(r.container)).toBe(1)
    expect(notes(r.container)).toHaveLength(1)
  })

  it('grouped scalar bars: a section left with no group', () => {
    const SCHOOLS = ['Adams', 'Brook', 'Cedar']
    const section = (id: number, values: number[]): GroupedScalarSection => ({
      metricId: id, metricName: `Q${id}`,
      groups: values.map((value, i) => ({ groupValue: SCHOOLS[i], value, n: 20 })),
    })
    const crowded = section(1, [90, 3, 60]) // the short bar cannot hold its label
    const fits = section(2, [80, 70, 75])
    const draw = (sections: GroupedScalarSection[]) => (
      <GroupedScalarBarChart sections={sections} groupValues={SCHOOLS} metricType="mean" formatting={{ dataLabels: 'inside' }} />
    )
    const r = render(draw([crowded, fits]))
    expect(notes(r.container)).toEqual([hiddenValuesNote(5, 6)])

    r.rerender(draw([{ ...crowded, groups: [] }, fits]))
    expect(sectionCount(r.container)).toBe(1)
    expect(notes(r.container)).toEqual([])

    r.rerender(draw([crowded, { ...fits, groups: [] }]))
    expect(sectionCount(r.container)).toBe(1)
    expect(notes(r.container)).toEqual([hiddenValuesNote(2, 3)])
  })
})
