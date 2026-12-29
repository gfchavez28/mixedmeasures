/**
 * #2036 — the Quantitative page's chart read a participant table marked out of
 * date: the line is above it, from THAT answer's word, and its refresh asks the charts again (they
 * are computed on request, so no query invalidation reaches them).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'
import { TooltipProvider } from '@/components/ui/tooltip'

const spy = vi.hoisted(() => ({
  charts: { participantTableOutOfDate: false, isComputing: false },
  crossTab: vi.fn(), compute: vi.fn(), refresh: vi.fn(),
}))

vi.mock('@/hooks/useAnalysisScope', () => ({ useAnalysisScope: () => ({ coderIds: null, coderScope: undefined, scopeKey: 'every-coder', scopeReady: true }) }))
vi.mock('@/hooks/useBlindScope', () => ({ useBlindScope: () => ({ coderScope: undefined, scopeReady: true }) }))
vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  const never = () => new Promise(() => {})
  const stub = new Proxy({}, { get: () => never })
  const withSpies = (spies: Record<string, unknown>) =>
    new Proxy({}, { get: (_t, key: string) => spies[key] ?? never })
  return {
    ...actual,
    metricsApi: withSpies({ crossTabulation: spy.crossTab }),
    datasetsApi: withSpies({ refreshParticipantsDataset: spy.refresh }),
    correlationsApi: stub, comparisonsApi: stub, materialsApi: stub, domainsApi: stub,
    statisticalTestsApi: stub, dataQualityApi: stub,
  }
})
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }))
vi.mock('@/lib/magnitude-rollup-basis', async () => ({
  ...(await vi.importActual<typeof import('@/lib/magnitude-rollup-basis')>('@/lib/magnitude-rollup-basis')),
  refreshToastText: () => 'Refreshed.',
}))
vi.mock('@/components/analysis/AnalysisSidebar', () => ({ default: () => null }))
vi.mock('@/components/analysis/AnalysisChartRenderer', () => ({ default: () => <div>CHART</div> }))
vi.mock('@/components/analysis/CorrelationsComparisonsContent', () => ({ default: () => null }))
vi.mock('@/components/analysis/DataQualityTab', () => ({ DataQualityContent: () => null }))
vi.mock('@/components/charts/ChartTypeToolbar', () => ({ default: () => null }))
vi.mock('@/hooks/useQuickCompute', () => ({
  useQuickCompute: () => ({
    metrics: [], error: null, compute: spy.compute, clear: () => {},
    isComputing: spy.charts.isComputing, participantTableOutOfDate: spy.charts.participantTableOutOfDate,
  }),
}))

import AnalysisView from './AnalysisView'
// #1607 session E: the page keeps the groupings this visit tried per signed-in person (`useGroupingsTried`).
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 1 } }) }))

class NoopResizeObserver { observe() {} unobserve() {} disconnect() {} }
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', NoopResizeObserver)
  spy.charts = { participantTableOutOfDate: false, isComputing: false }
  spy.crossTab.mockReset().mockImplementation(() => new Promise(() => {}))
  spy.compute.mockReset()
  spy.refresh.mockReset().mockResolvedValue({})
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const LINE = /^Out of date: this uses the participant table/
const settle = async () => { await act(async () => {}); await act(async () => {}) }
async function open(query: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TooltipProvider>
        <MemoryRouter initialEntries={[`/projects/1/analysis/quantitative?${query}`]}>
          <Routes><Route path="/projects/:projectId/analysis/quantitative" element={<AnalysisView />} /></Routes>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  )
  await settle()
}

describe('#2036 — the chart', () => {
  it('says it above the chart when the charts’ answer says so', async () => {
    spy.charts.participantTableOutOfDate = true
    await open('columns=5&groupBy=91')
    expect(screen.getByText('CHART')).toBeInTheDocument()
    expect(screen.getByText(LINE)).toBeInTheDocument()
  })

  it('says nothing when the answer does not (POSITIVE CONTROL above), nor while it is computed', async () => {
    await open('columns=5&groupBy=91')
    expect(screen.queryByText(LINE)).toBeNull()
    cleanup()
    spy.charts = { participantTableOutOfDate: true, isComputing: true }
    await open('columns=5&groupBy=91')
    expect(screen.queryByText(LINE)).toBeNull()
  })

  it('its refresh asks for the charts again', async () => {
    spy.charts.participantTableOutOfDate = true
    await open('columns=5&groupBy=91')
    const before = spy.compute.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Refresh the participant table' }))
    await waitFor(() => expect(spy.compute.mock.calls.length).toBe(before + 1))
    expect(spy.refresh).toHaveBeenCalledTimes(1)
  })
})

// The cross-tab's arm (`chartType === 'cross_tab'`) is checked in the drive: this harness loads no
// variable details, so the page never settles on a cross-tab here.
