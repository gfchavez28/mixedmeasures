/**
 * #2187 and #2188 — a saved chart opened from *Materials* is the chart that was saved.
 *
 * #2187: the page clears the hidden groups when the grouping changes, and opening a chart changes it, so the
 * chart's own were cleared just after they were set: two schools hidden, every school drawn, and saving again
 * stored none. #2188: until the new answer lands the page holds the PREVIOUS chart's, and two effects judged
 * the new link by it: a cross-tab opened over two variables lost its second one, a chart grouped by a
 * variable opened over two datasets lost the grouping and drew everyone.
 *
 * The real page and the real `useQuickCompute`, whose answers take a moment; the sidebar is a stand-in that
 * hands back what the page gives it. From the audit's probes (2026-12-24f, R5).
 */
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { TooltipProvider } from '@/components/ui/tooltip'

const ANSWER_MS = 40

const spy = vi.hoisted(() => {
  const column = (id: number, dataset: number, type: string) => ({
    id, dataset_id: dataset, dataset_name: `DS${dataset}`, column_name: `c${id}`, column_text: `c${id}`,
    column_type: type, domain_ids: [], scale_labels: null,
  })
  return {
    datasets: [
      { id: 1, name: 'DS1', participant_linked: false,
        columns: [column(5, 1, 'ordinal'), column(6, 1, 'ordinal'), column(7, 1, 'nominal'), column(9, 1, 'nominal')] },
      { id: 2, name: 'DS2', participant_linked: false, columns: [column(20, 2, 'ordinal')] },
    ],
    compute: vi.fn(),
    save: vi.fn(),
    sidebar: { current: null as null | Record<string, unknown> },
    search: { current: '' },
  }
})

vi.mock('@/hooks/useAnalysisScope', () => ({
  useAnalysisScope: () => ({ coderIds: null, coderScope: undefined, scopeKey: 'every-coder', scopeReady: true }),
}))
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 1 } }) }))
vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  const never = () => new Promise(() => {})
  const only = (spies: Record<string, unknown>) => new Proxy({}, { get: (_t, key: string) => spies[key] ?? never })
  return {
    ...actual,
    metricsApi: only({
      quickCompute: spy.compute,
      analysisColumns: () => Promise.resolve({ datasets: spy.datasets, domains: [], demographics: [], people_dataset_id: null }),
    }),
    datasetsApi: only({ allColumns: () => Promise.resolve({ columns: spy.datasets.flatMap(d => d.columns) }) }),
    materialsApi: only({
      list: () => Promise.resolve({ collections: [{ id: 11, name: 'Materials' }] }),
      createMaterial: spy.save,
    }),
    domainsApi: only({}), comparisonsApi: only({}), statisticalTestsApi: only({}), correlationsApi: only({}),
    dataQualityApi: only({}),
  }
})
vi.mock('@/components/analysis/AnalysisSidebar', () => ({
  default: (props: Record<string, unknown>) => { spy.sidebar.current = props; return null },
}))
vi.mock('@/components/analysis/AnalysisChartRenderer', () => ({ default: () => null }))
vi.mock('@/components/analysis/CorrelationsComparisonsContent', () => ({ default: () => null }))
vi.mock('@/components/analysis/DataQualityTab', () => ({ DataQualityContent: () => null }))
vi.mock('@/components/charts/ChartTypeToolbar', () => ({ default: () => null }))

import AnalysisView from './AnalysisView'

type Request = { sources: { source_id: number }[]; metric_type: string; grouping_column_id: number | null }

/** A frequency for each variable asked, by two groups when it is grouped. */
const answer = async (_pid: number, asked: Request) => {
  await new Promise(resolve => setTimeout(resolve, ANSWER_MS))
  return {
    metrics: asked.sources.map(({ source_id }) => ({
      id: 100 + source_id + (asked.grouping_column_id ?? 0) * 1000, name: `q${source_id}`,
      metric_type: asked.metric_type, input_source_type: 'dataset_column', input_source_id: source_id,
      grouping_column_id: asked.grouping_column_id, grouping_mode: null,
      results: (asked.grouping_column_id ? ['g1', 'g2'] : [null]).map(group => ({
        group_value: group, valid_n: 10, result_data: { scale_order: ['A', 'B', 'C'], counts: { A: 5, B: 4, C: 1 } },
      })),
    })),
  }
}

class NoopResizeObserver { observe() {} unobserve() {} disconnect() {} }
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', NoopResizeObserver)
  spy.compute.mockReset().mockImplementation(answer)
  spy.save.mockReset().mockResolvedValue({ id: 99 })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function Address() {
  const { search } = useLocation()
  useEffect(() => { spy.search.current = search }, [search])
  return null
}
const lastAsked = () => spy.compute.mock.calls.slice(-1)[0]?.[1] as Request | undefined
/** Past the page's pause before it asks, and the answer. */
const answered = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 300 + ANSWER_MS * 3)) })

async function openPage(search: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TooltipProvider>
        <MemoryRouter initialEntries={[`/projects/1/analysis/quantitative${search}`]}>
          <Address />
          <Routes><Route path="/projects/:projectId/analysis/quantitative" element={<AnalysisView />} /></Routes>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  )
  await answered()
}
const openChart = async (config: Record<string, unknown>) => {
  await act(async () => {
    (spy.sidebar.current!.onLoadMaterial as (m: unknown) => void)(
      { id: 4, source_tab: 'descriptives', material_type: config.chart_type, config })
  })
  await answered()
}
const link = () => new URLSearchParams(spy.search.current)
const hidden = () => spy.sidebar.current!.hiddenGroupValues
async function savedAgain() {
  fireEvent.click(screen.getByRole('button', { name: /Add to Materials/ }))
  await waitFor(() => expect(spy.save).toHaveBeenCalledTimes(1))
  return spy.save.mock.calls[0][2].config as Record<string, unknown>
}

const PLAIN = { column_ids: [5], domain_ids: [], metric_type: 'frequency_distribution', sort: 'none', display: 'percentage', scaling: 'relative' }
const CROSS = { ...PLAIN, chart_type: 'cross_tab', cross_tab_column_id: 9, cross_tab_display: 'row_pct' }
const GROUPED = { ...PLAIN, chart_type: 'horizontal_bar', grouping_column_id: 7, hidden_group_values: ['g2'] }

describe('#2187 — the groups hidden in a saved chart', () => {
  it.each([
    ['a page with no grouping', '?columns=5'],
    ['a page grouped by another variable', '?columns=5&groupBy=9'],
    ['a page on the same grouping (control: it was kept)', '?columns=5&groupBy=7'],
    ['an empty page', ''],
  ])('are hidden again, and saved again, from %s', async (_from, search) => {
    await openPage(search)
    await openChart(GROUPED)
    expect(link().get('groupBy')).toBe('7')
    expect(hidden()).toEqual(['g2'])
    expect((await savedAgain()).hidden_group_values).toEqual(['g2'])
  })

  it('a grouping the researcher changes starts with none hidden, the first one’s included on the way back', async () => {
    await openPage('?columns=5')
    await openChart(GROUPED)
    const choose = async (id: string) => {
      await act(async () => {
        (spy.sidebar.current!.setSearchParams as (f: (p: URLSearchParams) => URLSearchParams) => void)(
          p => { const next = new URLSearchParams(p); next.set('groupBy', id); return next })
      })
      await answered()
    }
    await choose('9')
    expect(hidden()).toEqual([])
    await choose('7')
    expect(hidden()).toEqual([])
  })

  it('a chart saved with none hidden opens with none, over one that had some', async () => {
    await openPage('?columns=5')
    await openChart(GROUPED)
    await openChart({ ...GROUPED, hidden_group_values: undefined })
    expect(hidden()).toEqual([])
  })
})

describe('#2188 — a saved chart opened over another', () => {
  it.each([
    ['two variables', '?columns=5,6'],
    ['one variable (control)', '?columns=5'],
    ['an empty page (control)', ''],
  ])('a cross-tab keeps its second variable, over %s', async (_from, search) => {
    await openPage(search)
    await openChart(CROSS)
    expect(link().get('chartType')).toBe('cross_tab')
    expect(link().get('crossTabCol')).toBe('9')
    expect(link().get('crossTabDisplay')).toBe('row_pct')
  })

  it.each([
    ['two datasets', '?columns=5,20'],
    ['another variable of its dataset (control)', '?columns=6'],
  ])('a grouped chart keeps its grouping, over %s', async (_from, search) => {
    await openPage(search)
    await openChart(GROUPED)
    expect(link().get('groupBy')).toBe('7')
    expect(lastAsked()?.grouping_column_id).toBe(7)
    expect(hidden()).toEqual(['g2'])
  })

  it('a setting the chart on screen cannot have is still dropped, once its own answer is in', async () => {
    await openPage('?columns=5,6&chartType=horizontal_bar&crossTabCol=9')
    expect(link().get('crossTabCol')).toBeNull()
    await openChart({ ...CROSS, column_ids: [5, 6] })
    expect(lastAsked()?.sources.map(s => s.source_id)).toEqual([5, 6])
    expect(link().get('crossTabCol')).toBeNull()       // two variables have no cross-tab
  })
})
