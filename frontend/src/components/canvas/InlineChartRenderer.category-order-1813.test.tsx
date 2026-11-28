/**
 * #1813 (c) — a Canvas chart saved with *Category order: Most common first* on a nominal
 * variable kept that order after the variable was retyped to an ordered type, while the
 * Quantitative page opened the same material at Natural (CONFIRMED live 2026-11-26f: *Contract
 * type* retyped to ordinal, the Canvas still drew Permanent first). The embed now asks the
 * page's own rule (`selectionHasOrderedScale` + `effectiveCategoryOrder`).
 *
 * ⚠️ The chart components are MOCKED to record their props: the assertion is the ORDER of the
 * bars the arm handed over, which jsdom's zero-width recharts cannot show.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { render, cleanup, waitFor, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { TooltipProvider } from '@/components/ui/tooltip'

const { seen, recorder } = vi.hoisted(() => {
  const seen: { name: string; props: Record<string, unknown> }[] = []
  const recorder = (name: string) => ({
    default: (props: Record<string, unknown>) => { seen.push({ name, props }); return null },
  })
  return { seen, recorder }
})
vi.mock('@/hooks/useAnalysisScope', () => ({ useAnalysisScope: () => ({ coderIds: null, coderScope: undefined, scopeKey: 'every-coder', scopeReady: true }) }))
vi.mock('@/components/charts/VerticalBarChart', () => recorder('VerticalBarChart'))
vi.mock('@/lib/api', () => ({
  metricsApi: { quickCompute: vi.fn(), crossTabulation: vi.fn(), analysisColumns: vi.fn() },
  comparisonsApi: { groupComparison: vi.fn() },
  codeAnalysisApi: {
    sourceFrequencies: vi.fn(), frequencies: vi.fn(), saturation: vi.fn(),
    cooccurrence: vi.fn(), demographicComparison: vi.fn(),
  },
  codesApi: { list: vi.fn() },
  categoriesApi: { list: vi.fn() },
  observationsApi: { list: vi.fn(), listSegments: vi.fn() },
}))
vi.mock('@/lib/theme-context', async () => {
  const { CHART_COLORS } = await import('@/lib/chart-data')
  return {
    useTheme: () => ({ isDark: false, mode: 'light', toggleTheme: vi.fn(), setTheme: vi.fn() }),
    useChartColors: () => CHART_COLORS,
  }
})

import { metricsApi } from '@/lib/api'
import InlineChartRenderer from './InlineChartRenderer'

const NATURAL = ['Fixed term', 'Permanent', 'Casual']
const MOST_COMMON_FIRST = ['Permanent', 'Fixed term', 'Casual']

const contractType = {
  id: 1, name: 'Contract type', input_source_label: 'Contract type', metric_type: 'frequency_distribution',
  input_source_id: 6, input_source_type: 'dataset_column',
  results: [{
    group_value: null, valid_n: 8,
    result_data: {
      scale_order: NATURAL,
      counts: { 'Fixed term': 2, Permanent: 5, Casual: 1 },
      percentages: { 'Fixed term': 25, Permanent: 62.5, Casual: 12.5 },
    },
  }],
}

/** The analysis-columns answer: column 6 of the given type, inside variable group 9. */
function columnsAnswer(columnType: string, groupMemberType = 'nominal') {
  return {
    datasets: [{
      id: 1, name: 'HR extract',
      columns: [
        { id: 6, dataset_id: 1, dataset_name: 'HR extract', column_code: null, column_name: 'Contract type',
          column_text: 'Contract type', column_type: columnType, scale_labels: null,
          equivalence_group_id: null, domain_ids: [] },
        { id: 7, dataset_id: 1, dataset_name: 'HR extract', column_code: null, column_name: 'Grade',
          column_text: 'Grade', column_type: groupMemberType, scale_labels: null,
          equivalence_group_id: null, domain_ids: [9] },
      ],
    }],
    demographics: [],
    domains: [],
  }
}

const config = (over: Record<string, unknown> = {}) => ({
  column_ids: [6], domain_ids: [], metric_type: 'frequency_distribution', chart_type: 'vertical_bar',
  scaleOrder: 'count_desc', ...over,
})

function renderEmbed(content: Record<string, unknown>) {
  vi.mocked(metricsApi.quickCompute).mockResolvedValue({ metrics: [contractType], computed_count: 0, reused_count: 1 } as never)
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <TooltipProvider>
      <QueryClientProvider client={qc}>
        <InlineChartRenderer projectId={1} materialId={7} content={content} onFigure={() => {}} />
      </QueryClientProvider>
    </TooltipProvider>,
  )
}

const drawnOrder = () => {
  const last = seen[seen.length - 1]
  expect(last.name).toBe('VerticalBarChart')
  return (last.props.frequencyData as { label: string }[]).map(b => b.label)
}

beforeEach(() => {
  seen.length = 0
  vi.mocked(metricsApi.quickCompute).mockReset()
  vi.mocked(metricsApi.analysisColumns).mockReset()
})
afterEach(() => cleanup())

describe('#1813 (c) — a saved *Most common first* follows the page’s rule on the Canvas', () => {
  it('draws Most common first while the variable is nominal (the positive control)', async () => {
    vi.mocked(metricsApi.analysisColumns).mockResolvedValue(columnsAnswer('nominal') as never)
    renderEmbed(config())
    await waitFor(() => expect(seen.length).toBeGreaterThan(0))
    expect(drawnOrder()).toEqual(MOST_COMMON_FIRST)
  })

  it('stands down to Natural once the variable is ordinal, as the page does', async () => {
    vi.mocked(metricsApi.analysisColumns).mockResolvedValue(columnsAnswer('ordinal') as never)
    renderEmbed(config())
    await waitFor(() => expect(seen.length).toBeGreaterThan(0))
    expect(drawnOrder()).toEqual(NATURAL)
  })

  it('a selected variable GROUP with an ordered member stands it down too', async () => {
    vi.mocked(metricsApi.analysisColumns).mockResolvedValue(columnsAnswer('nominal', 'ordinal') as never)
    renderEmbed(config({ domain_ids: [9] }))
    await waitFor(() => expect(seen.length).toBeGreaterThan(0))
    expect(drawnOrder()).toEqual(NATURAL)
  })

  it('waits for the variable types rather than drawing an order it may withdraw', async () => {
    let answer!: (v: unknown) => void
    vi.mocked(metricsApi.analysisColumns).mockReturnValue(new Promise(r => { answer = r }) as never)
    renderEmbed(config())
    await waitFor(() => expect(metricsApi.quickCompute).toHaveBeenCalled())
    await screen.findByText(/Loading chart/)
    expect(seen).toEqual([])
    answer(columnsAnswer('ordinal'))
    await waitFor(() => expect(seen.length).toBeGreaterThan(0))
    expect(drawnOrder()).toEqual(NATURAL)
  })

  it('draws Natural — the order that never scrambles a scale — when the types cannot be read', async () => {
    vi.mocked(metricsApi.analysisColumns).mockRejectedValue(new Error('offline'))
    renderEmbed(config())
    await waitFor(() => expect(seen.length).toBeGreaterThan(0))
    expect(drawnOrder()).toEqual(NATURAL)
  })

  it('asks nothing extra for a chart saved in another order', async () => {
    renderEmbed(config({ scaleOrder: 'reversed' }))
    await waitFor(() => expect(seen.length).toBeGreaterThan(0))
    expect(drawnOrder()).toEqual([...NATURAL].reverse())
    expect(metricsApi.analysisColumns).not.toHaveBeenCalled()
  })
})
