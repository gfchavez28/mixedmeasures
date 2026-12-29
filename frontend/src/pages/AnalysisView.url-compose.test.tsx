/**
 * #1146 — Quantitative's Group By auto-clear survives the invalid-params effect.
 *
 * Both run in one commit and both write the URL. On React Router's own setter the
 * invalid-params effect ran after EVERY URL change (the setter's identity changes
 * with the URL) and navigated to the LAST RENDER's URL even with nothing invalid —
 * dropping the auto-clear made earlier in that commit, so the grouping stayed in the
 * URL, kept being sent with every compute and was saved with the chart, under a
 * select that was disabled. All three clears failed on the shipped code (the
 * 2026-10-08 audit's probe, re-run by the auditor); confirmed live on a scratch
 * install the same day.
 *
 * The real `AnalysisView`; its APIs and heavy children are stubbed, and the grouping
 * verdict is taken from the URL the way the real derivation reaches it for a mixed
 * column + group selection once metrics are in hand.
 */
import { useEffect } from 'react'
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, cleanup, act, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
import { TooltipProvider } from '@/components/ui/tooltip'

const { LISTS } = vi.hoisted(() => {
  const col = (id: number, dataset_id: number, column_type: string) => ({
    id, dataset_id, dataset_name: `D${dataset_id}`, column_code: null, column_name: `V${id}`, column_text: `V${id}`,
    column_type, scale_labels: null, equivalence_group_id: null, domain_ids: dataset_id === 9 ? [] : [4],
  })
  const data = {
    datasets: [
      { id: 1, name: 'D1', participant_linked: true, columns: [col(5, 1, 'numeric'), col(7, 1, 'nominal'), col(8, 1, 'binary')] },
      { id: 2, name: 'D2', participant_linked: true, columns: [col(6, 2, 'numeric')] },
      { id: 9, name: 'D9', participant_linked: true, columns: [col(91, 9, 'binary')] },
    ],
    demographics: [], domains: [], people_dataset_id: 9,
  }
  const answers = {
    analysisColumns: () => Promise.resolve(data) as Promise<unknown>,
    allColumns: () => Promise.resolve({ columns: [] }) as Promise<unknown>,
  }
  return { LISTS: answers as Record<string, () => Promise<unknown>> }
})
// #1615 — the quantitative reads take the blind scope from this hook; every coder here.
vi.mock('@/hooks/useAnalysisScope', () => ({ useAnalysisScope: () => ({ coderIds: null, coderScope: undefined, scopeKey: 'every-coder', scopeReady: true }) }))
vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  const never = () => new Promise(() => {})
  const stub = new Proxy({}, { get: () => never })
  // The two lists a grouping is judged by: until both have answered, no grouping is cleared.
  const lists = new Proxy({}, { get: (_, name) => (name in LISTS ? () => LISTS[name as string]() : never) })
  return {
    ...actual,
    metricsApi: lists, domainsApi: stub, datasetsApi: lists, materialsApi: stub,
    statisticalTestsApi: stub, correlationsApi: stub, comparisonsApi: stub, dataQualityApi: stub,
  }
})
vi.mock('@/components/analysis/AnalysisSidebar', () => ({ default: () => null }))
vi.mock('@/components/analysis/AnalysisChartRenderer', () => ({ default: () => null }))
vi.mock('@/components/analysis/CorrelationsComparisonsContent', () => ({ default: () => null }))
vi.mock('@/components/analysis/DataQualityTab', () => ({ DataQualityContent: () => null }))
vi.mock('@/components/charts/ChartTypeToolbar', () => ({ default: () => null }))
// Answers what it is asked at once: nothing is cleared by an answer to another link (#2188).
vi.mock('@/hooks/useQuickCompute', async () => {
  const { useCallback, useState } = await import('react')
  return {
    useQuickCompute: () => {
      const [answeredFor, setAnsweredFor] = useState<string | null>(null)
      const compute = useCallback((asked: unknown) => setAnsweredFor(JSON.stringify(asked)), [])
      return { metrics: [], isComputing: false, error: null, answeredFor, compute, clear: () => {} }
    },
  }
})
vi.mock('@/hooks/useAnalysisDerived', async () => {
  const actual = await vi.importActual<typeof import('@/hooks/useAnalysisDerived')>('@/hooks/useAnalysisDerived')
  return {
    useAnalysisDerived: (args: Parameters<typeof actual.useAnalysisDerived>[0]) => {
      const real = actual.useAnalysisDerived(args)
      // A variable AND a group selected together → Group By unavailable; group 4 is
      // a multi-dataset domain (dataset grouping available).
      const mixed = args.selectedDomainIds.size > 0 && args.selectedColumnIds.size > 0
      const multi = args.selectedDomainIds.has(4)
      const groupByAvailability = mixed
        ? { enabled: false, datasetGroupingAvailable: false, reason: 'mixed' }
        : { enabled: true, datasetGroupingAvailable: multi, reason: '' }
      // What is charted comes from the metrics, which are stubbed: group 4 spans two datasets.
      const charted = { ...real.charted, datasetIds: new Set(multi ? [1, 2] : [1]) }
      return { ...real, charted, groupByAvailability, canGroupBy: groupByAvailability.enabled, chartType: 'horizontal_bar', activeChartType: 'horizontal_bar' }
    },
  }
})

import AnalysisView from './AnalysisView'
// #1607 session E: the page keeps the groupings this visit tried per signed-in person (`useGroupingsTried`).
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 1 } }) }))

class NoopResizeObserver { observe() {} unobserve() {} disconnect() {} }
beforeEach(() => { vi.stubGlobal('ResizeObserver', NoopResizeObserver) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const seen: {
  search: string
  keys: string[]
  navigate: ((to: string, o?: { replace?: boolean }) => void) | null
} = { search: '', keys: [], navigate: null }

function Spy() {
  const loc = useLocation()
  const nav = useNavigate()
  // Recorded after commit (an effect, not the render), once per location.
  useEffect(() => {
    seen.search = loc.search
    seen.keys.push(loc.key)
    seen.navigate = nav
  }, [loc, nav])
  return null
}

let qc: QueryClient
function renderAt(search: string) {
  seen.keys = []
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <MemoryRouter initialEntries={[`/projects/1/analysis/quantitative${search}`]}>
          <Spy />
          <Routes>
            <Route path="/projects/:projectId/analysis/quantitative" element={<AnalysisView />} />
          </Routes>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  )
}

/** Both lists a grouping is judged by are in, and what they decide has run. Waited for by what is in
 *  the cache, never by a number of ticks: too few, and "it stays" passes because nothing was judged. */
const judged = async () => {
  await waitFor(() => {
    expect(qc.getQueryData(['analysis-columns', 1, 'every-coder'])).toBeTruthy()
    expect(qc.getQueryData(['project-columns', 1])).toBeTruthy()
  })
  await settle()
}

const settle = async () => {
  await act(async () => { await new Promise(r => setTimeout(r, 0)) })
  await act(async () => {})
}

describe('AnalysisView — the Group By auto-clear lands', () => {
  it('a selection that disables Group By clears groupBy from the URL', async () => {
    renderAt('?columns=5&groupBy=7')
    await judged()
    expect(new URLSearchParams(seen.search).get('groupBy')).toBe('7') // valid at first
    await act(async () => { seen.navigate!('?columns=5&domains=3&groupBy=7', { replace: true }) })
    await judged()
    await waitFor(() => expect(new URLSearchParams(seen.search).get('groupBy')).toBeNull())
  })

  it('leaving a multi-dataset group clears groupMode=dataset', async () => {
    renderAt('?domains=4&groupMode=dataset')
    await judged()
    expect(new URLSearchParams(seen.search).get('groupMode')).toBe('dataset')
    await act(async () => { seen.navigate!('?domains=5&groupMode=dataset', { replace: true }) })
    await judged()
    await waitFor(() => expect(new URLSearchParams(seen.search).get('groupMode')).toBeNull())
  })

  it('one survey’s variable over a group of two goes, and the page says so until something changes', async () => {
    renderAt('?domains=4&groupBy=7&groupBy2=91')
    await judged()
    await waitFor(() => expect([...new URLSearchParams(seen.search).keys()]).toEqual(['domains']))
    expect(await screen.findByText(/Group By was cleared/)).toBeInTheDocument()
    await judged()
    expect(screen.getByText(/Group By was cleared/)).toBeInTheDocument()     // and it stands
    await act(async () => { seen.navigate!('?domains=4&groupBy=91', { replace: true }) })
    await judged()
    await waitFor(() => expect(screen.queryByText(/Group By was cleared/)).not.toBeInTheDocument())
  })

  it('a variable that answers for a person stays, over the group and as either of two', async () => {
    renderAt('?domains=4&groupBy=91')
    await judged()
    expect(new URLSearchParams(seen.search).get('groupBy')).toBe('91')
    expect(screen.queryByText(/Group By was cleared/)).not.toBeInTheDocument()
    // The second alone is the survey's own: it goes, and the first stays.
    await act(async () => { seen.navigate!('?domains=4&groupBy=91&groupBy2=7', { replace: true }) })
    await judged()
    await waitFor(() => expect(Object.fromEntries(new URLSearchParams(seen.search))).toEqual({ domains: '4', groupBy: '91' }))
    expect(await screen.findByText(/Group By was cleared/)).toBeInTheDocument()
  })

  it('nothing is cleared before the lists that judge a grouping have answered', async () => {
    const answer = LISTS.analysisColumns
    LISTS.analysisColumns = () => new Promise(() => {})
    try {
      renderAt('?domains=4&groupBy=7')
      await settle()
      expect(new URLSearchParams(seen.search).get('groupBy')).toBe('7')
      cleanup()
      // A link to a chart by dataset: until the lists say how many datasets the group covers, it
      // reads as covering one, and the grouping would go before the chart was drawn.
      renderAt('?domains=5&groupMode=dataset')
      await settle()
      expect(new URLSearchParams(seen.search).get('groupMode')).toBe('dataset')
    } finally { LISTS.analysisColumns = answer }
  })

  it('a stale groupBy2 with no groupBy (an old link) is cleared', async () => {
    renderAt('?columns=5&groupBy2=9')
    await judged()
    await waitFor(() => expect(new URLSearchParams(seen.search).get('groupBy2')).toBeNull())
  })

  it('a URL change with nothing invalid causes no navigation of its own', async () => {
    // The invalid-params effect re-runs on every URL change; it must decide first and
    // write only when something is invalid. It used to navigate every time.
    renderAt('?columns=5&groupBy=7')
    await judged()
    const before = seen.keys.length
    await act(async () => { seen.navigate!('?columns=5&groupBy=8', { replace: true }) })
    await judged()
    expect(new URLSearchParams(seen.search).get('groupBy')).toBe('8')
    expect(seen.keys.length - before).toBe(1) // ours, and nothing after it
  })
})
