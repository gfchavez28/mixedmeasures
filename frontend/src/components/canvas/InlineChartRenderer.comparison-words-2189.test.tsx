/**
 * #2189 — a comparison on a Canvas does not print another chart's title, subtitle or footnote.
 *
 * *Relationships & Comparisons* has no field for the three and shows none, but a comparison saved there
 * stored those of the Descriptives chart open before it, and the Canvas printed them around the comparison:
 * "Percentages exclude 12 blank answers" under a comparison of means, in the Word file too. Nothing is saved
 * now (`AnalysisView.saved-chart-reload-2227.test.tsx`); this holds the ones already stored.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { TooltipProvider } from '@/components/ui/tooltip'

vi.mock('@/hooks/useAnalysisScope', () => ({ useAnalysisScope: () => ({ coderIds: null, coderScope: undefined, scopeKey: 'every-coder', scopeReady: true }) }))
vi.mock('@/lib/api', () => ({
  metricsApi: { quickCompute: vi.fn(), crossTabulation: vi.fn(), analysisColumns: vi.fn() },
  comparisonsApi: { groupComparison: vi.fn() },
  codeAnalysisApi: { sourceFrequencies: vi.fn(), frequencies: vi.fn(), saturation: vi.fn(), cooccurrence: vi.fn(), demographicComparison: vi.fn() },
  domainsApi: { list: vi.fn() },
  codesApi: { list: vi.fn() }, categoriesApi: { list: vi.fn() }, observationsApi: { list: vi.fn(), listSegments: vi.fn() },
}))
vi.mock('@/lib/theme-context', async () => {
  const { CHART_COLORS } = await import('@/lib/chart-data')
  return { useTheme: () => ({ isDark: false, mode: 'light', toggleTheme: vi.fn(), setTheme: vi.fn() }), useChartColors: () => CHART_COLORS }
})
vi.mock('./ComparisonChartRouter', () => ({ default: () => <div data-testid="drawn" /> }))
vi.mock('@/components/analysis/DescriptivesChart', () => ({ default: () => <div data-testid="drawn" /> }))

import InlineChartRenderer from './InlineChartRenderer'
import { comparisonsApi, metricsApi } from '@/lib/api'

afterEach(cleanup)

const WORDS = { title: 'Who answered', subtitle: 'Spring survey', footnote: 'Percentages exclude 12 blank answers.' }

async function draw(content: Record<string, unknown>) {
  vi.mocked(comparisonsApi.groupComparison).mockResolvedValue({
    groups: ['A', 'B'], group_column_label: 'school',
    rows: [{ label: 'Post', full_label: 'Post', source_id: 1, source_type: 'column', group_stats: [], test: null, test_omitted_reason: null }],
    correction: 'holm', family_size: 1, unavailable_reason: null,
  } as never)
  vi.mocked(metricsApi.quickCompute).mockResolvedValue({ metrics: [{
    id: 1, name: 'Post', metric_type: 'proportion', input_source_type: 'dataset_column', input_source_id: 6,
    grouping_column_id: null, grouping_mode: null, results: [{ group_value: null, valid_n: 10, result_data: { proportion: 0.5 } }],
  }] } as never)
  render(<TooltipProvider><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <InlineChartRenderer projectId={1} materialId={9} content={{ column_ids: [6], domain_ids: [], ...content, ...WORDS }} onFigure={() => {}} />
  </QueryClientProvider></TooltipProvider>)
  await screen.findByTestId('drawn')
  return Object.values(WORDS).filter(w => screen.queryByText(w))
}

describe('#2189 — the words stored with a saved figure', () => {
  it('a comparison prints none of them', async () => {
    expect(await draw({ rc_view: 'comparisons', compare_by: 2 })).toEqual([])
  })

  it('control: a chart prints its own', async () => {
    expect(await draw({ metric_type: 'proportion', chart_type: 'table' })).toEqual(Object.values(WORDS))
  })
})
