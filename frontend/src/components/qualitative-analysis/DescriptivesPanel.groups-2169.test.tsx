/**
 * #2169 on the page: the grouped bar chart names its groups and what is left out INSIDE the picture
 * its PNG and SVG are made from, and with nothing in a group a reason stands where the chart was.
 * The real chart and the real export wrapper, so an image button with no image shows here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'

vi.mock('recharts', async (orig) => {
  const { withSizedResponsiveContainer } = await import('@/test-support/recharts-render')
  return withSizedResponsiveContainer(await orig<typeof import('recharts')>())
})
vi.mock('@/lib/theme-context', async (orig) => {
  const { CHART_COLORS } = await import('@/lib/chart-data')
  return { ...(await orig<typeof import('@/lib/theme-context')>()), useChartColors: () => CHART_COLORS }
})
vi.mock('@/components/qualitative-analysis/QualChartTypeToolbar', () => ({ default: () => null }))

import { DescriptivesContent, type DescriptivesContentProps } from './DescriptivesPanel'
import { stubChartGlobals } from '@/test-support/recharts-render'

beforeEach(stubChartGlobals)
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const count = (n: number) => ({ 5: { count: n, word_count: n } })
const data = (groups: object | null, over = {}) => ({
  group_by: null, group_by_column_id: 26, group_by_name: 'Pay (code)', group_by_code: true,
  codes: [{ id: 5, name: 'Team', color: null, category_id: null, category_name: null, is_universal: false, numeric_id: 1, participant_count: 0, record_count: 0 }],
  sources: [{
    source_type: 'conversation', source_id: 9, source_label: 'Talk', dataset_id: null, dataset_name: null,
    total_segments: 6, total_word_count: 60, coded_segments: 3, import_order: 0, code_counts: count(3), groups,
  }],
  totals: { total_segments: 6, coded_segments: 3 }, ...over,
}) as unknown as DescriptivesContentProps['sourceFreqData']
const HALF = { Applied: { total_segments: 3, total_word_count: 30, coded_segments: 2, code_counts: count(2) } }

function page(sourceFreqData: DescriptivesContentProps['sourceFreqData'], grouping: object | null = { kind: 'column', columnId: 26 }, chartType = 'bar') {
  const qa = {
    chartType, grouping, participantIds: [], valueMode: 'count', denominatorMode: 'total', sortOrder: 'import', customOrder: [],
    source: 'all', excludeFacilitator: true, selectedCodeIds: new Set([5]), codeMode: 'codes', layerScope: 'human',
    selectedTextColumnIds: new Set<number>(), formatting: { labelFontSize: 12, dataLabelFontSize: 11, dataLabels: 'outside' },
    descTitle: '', descSubtitle: '', descFootnote: '', showChartN: true, orientation: 'codes-rows',
  } as unknown as DescriptivesContentProps['qa']
  return render(<DescriptivesContent {...{
    qa, codes: [{ id: 5, is_active: true }], hasQualSelection: true, hasCodeSelection: true, hasSourceSelection: true, selectAllSources: null,
    conversationSourceCount: 1, descriptivesN: 3, sourceFreqData, sourceFreqLoading: false, saturationData: undefined, saturationLoading: false,
    onChartTypeChange: () => {}, projectId: 1, timedObservations: [], timedCodes: [], timedCategories: [], multiCoder: false, coderMap: new Map(),
  } as unknown as DescriptivesContentProps} />).container
}
const bars = (c: HTMLElement) => c.querySelectorAll('.recharts-bar').length

describe('the grouped bar chart on the page', () => {
  it('says what it is grouped by, who is left out, and an N of the groups it draws', () => {
    page(data(HALF))
    const picture = within(screen.getByRole('figure', { name: 'Chart, N = 2' }))
    expect(picture.getByTestId('chart-grouped-by')).toHaveTextContent('Grouped by Pay (code)')
    expect(picture.getByTestId('chart-group-notes')).toHaveTextContent('3 of 6 segments are in no group and left out')
    expect(picture.getByText('Applied')).toBeInTheDocument()
  })

  it('🔴 with nobody fully coded: the reason, no bars, no N and no image to save', () => {
    const c = page(data(null))
    expect(screen.getByTestId('no-chart')).toHaveTextContent('None of these segments has a value for the grouping variable.')
    expect(screen.getByTestId('no-chart')).toHaveTextContent('6 of 6 segments are in no group and left out')
    expect(bars(c)).toBe(0)
    expect(c).not.toHaveTextContent('N = ')
    expect(screen.queryByRole('button', { name: /PNG|SVG/ })).toBeNull()
  })

  it('CONTROL — an ungrouped chart draws everyone, says nothing of groups, and keeps its N', () => {
    const c = page(data(null, { group_by_column_id: null, group_by_name: null }), null)
    expect(bars(c)).toBe(1)
    expect(screen.getByRole('figure', { name: 'Chart, N = 3' })).toBeInTheDocument()
    expect(c).not.toHaveTextContent(/Grouped by|left out/)
  })

  it('CONTROL — a grouping held from the bars is not said over another chart', () => {
    const c = page(data(null), { kind: 'column', columnId: 26 }, 'stacked_bar')
    expect(bars(c)).toBeGreaterThan(0)
    expect(c).not.toHaveTextContent(/Grouped by|in no group/)
    expect(screen.queryByTestId('no-chart')).toBeNull()
  })
})
