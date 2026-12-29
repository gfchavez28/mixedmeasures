/**
 * #1890 — the comparison's test-change announcement, where comparisons render.
 *
 * #791 gave the comparison its own `role="status"` region, but mounted it inside the
 * Descriptives tab's branch, while comparisons render on Relationships & Comparisons —
 * so no comparison change was ever announced (the 2026-12-06e `/ux-audit`, P1 F2: the
 * element is absent from R&C › Comparisons). Its effect also keyed on the test TYPE, so a
 * refused test (no type) said nothing and reset the previous value, swallowing the next
 * real change.
 *
 * Driven on the real page (the `AnalysisView.materials-save.test.tsx` harness): the
 * comparison is answered, then answered again after an invalidation, as a changed
 * selection or test choice would. ⚠️ jsdom announces nothing: this pins the region's
 * STRUCTURE and its text; announcement sequencing is a screen reader's (no SR passes).
 */
import { useEffect } from 'react'
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { render, cleanup, act, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router'
import { TooltipProvider } from '@/components/ui/tooltip'

const api = vi.hoisted(() => ({ groupComparison: vi.fn() }))

vi.mock('@/hooks/useAnalysisScope', () => ({ useAnalysisScope: () => ({ coderIds: null, coderScope: undefined, scopeKey: 'every-coder', scopeReady: true }) }))
vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  const never = () => new Promise(() => {})
  const stub = new Proxy({}, { get: () => never })
  return {
    ...actual,
    metricsApi: stub,
    comparisonsApi: new Proxy({}, { get: (_t, key: string) => (key === 'groupComparison' ? api.groupComparison : never) }),
    materialsApi: stub, domainsApi: stub, datasetsApi: stub, statisticalTestsApi: stub,
    correlationsApi: stub, dataQualityApi: stub,
  }
})
vi.mock('@/components/analysis/AnalysisSidebar', () => ({ default: () => null }))
vi.mock('@/components/analysis/AnalysisChartRenderer', () => ({ default: () => null }))
vi.mock('@/components/analysis/CorrelationsComparisonsContent', () => ({ default: () => null }))
vi.mock('@/components/analysis/DataQualityTab', () => ({ DataQualityContent: () => null }))
vi.mock('@/components/charts/ChartTypeToolbar', () => ({ default: () => null }))
vi.mock('@/hooks/useQuickCompute', () => ({
  useQuickCompute: () => ({ metrics: [], isComputing: false, error: null, compute: () => {}, clear: () => {} }),
}))

import AnalysisView from './AnalysisView'
// #1607 session E: the page keeps the groupings this visit tried per signed-in person (`useGroupingsTried`).
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 1 } }) }))

class NoopResizeObserver { observe() {} unobserve() {} disconnect() {} }
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', NoopResizeObserver)
  api.groupComparison.mockReset()
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const testResult = (test_type: string) => ({
  test_type, statistic: 3.1, df: 2, df2: 30, p: 0.04, p_adjusted: 0.04, effect_size: 0.2,
  effect_size_type: 'eta_squared', effect_size_label: null, omega_squared: 0.15,
  omega_squared_label: null, post_hoc: null, effect_size_ci_lower: null, effect_size_ci_upper: null,
})
const answer = (row: { test: ReturnType<typeof testResult> | null; test_omitted_reason: string | null }) => ({
  groups: ['A', 'B', 'C'], group_column_label: 'School', correction: 'holm',
  family_size: 1, stale_domain_ids: [],
  rows: [{ label: 'Score', full_label: 'Score', source_id: 5, source_type: 'column', group_stats: [], ...row }],
})
const ANOVA = answer({ test: testResult('one_way_anova'), test_omitted_reason: null })
const WELCH = answer({ test: testResult('independent_t_test'), test_omitted_reason: null })
const REFUSED = answer({ test: null, test_omitted_reason: 'more_than_two_groups' })

const nav: { go: ((to: string) => void) | null } = { go: null }
function Nav() {
  const navigate = useNavigate()
  useEffect(() => { nav.go = to => navigate(to) }, [navigate])
  return null
}

const COMPARISONS = '/projects/1/analysis/quantitative?tab=rc&rcView=comparisons&compareBy=7&columns=5,6'

function renderComparisons() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <MemoryRouter initialEntries={[COMPARISONS]}>
          <Nav />
          <Routes>
            <Route path="/projects/:projectId/analysis/quantitative" element={<AnalysisView />} />
          </Routes>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  )
  return qc
}

const region = () => document.getElementById('comparison-announcements')

/** Wait until the page's cache holds `answer` for the comparison and its effects have run —
 *  each step's assertion is about a state the page has actually reached. */
async function landed(qc: QueryClient, answer: unknown) {
  await waitFor(() => expect(
    // By content: the cache keeps an equal answer's parts, not the object handed to it.
    qc.getQueriesData({ queryKey: ['group-comparison'] }).some(([, data]) => JSON.stringify(data) === JSON.stringify(answer)),
  ).toBe(true))
  await act(async () => {})
}

/** Answer the comparison again with `next`, as a changed selection or test choice would. */
async function reanswer(qc: QueryClient, next: unknown) {
  api.groupComparison.mockResolvedValue(next)
  await act(async () => { await qc.invalidateQueries({ queryKey: ['group-comparison'] }) })
  await landed(qc, next)
}

describe('#1890 — the comparison announces where comparisons render', () => {
  it('the region is in the page on Relationships & Comparisons › Comparisons', async () => {
    api.groupComparison.mockResolvedValue(ANOVA)
    const qc = renderComparisons()
    await waitFor(() => expect(api.groupComparison).toHaveBeenCalled())
    const el = region()
    expect(el).not.toBeNull()
    expect(el).toHaveAttribute('role', 'status')
    // The first answer is not a change, so it says nothing — asserted once the answer is
    // in the page's cache and its effects have run (before that, '' proves nothing).
    await landed(qc, ANOVA)
    expect(el!.textContent).toBe('')
  })

  it('a change of test is announced', async () => {
    api.groupComparison.mockResolvedValue(ANOVA)
    const qc = renderComparisons()
    await landed(qc, ANOVA)
    await reanswer(qc, WELCH)
    await waitFor(() => expect(region()!.textContent).toBe("Test changed to Welch's t-test"))
  })

  it('a refused test is announced, in the refusal’s own sentence', async () => {
    api.groupComparison.mockResolvedValue(ANOVA)
    const qc = renderComparisons()
    await landed(qc, ANOVA)
    await reanswer(qc, REFUSED)
    await waitFor(() => expect(region()!.textContent).toBe(
      'No test was run. A t-test compares two groups, and this comparison has more than two that can be tested. '
      + 'Choose Auto or One-way ANOVA, or exclude groups until two remain.',
    ))
  })

  it('choosing another test is announced — the new choice is a new request, with no answer in between', async () => {
    // The test choice is in the query KEY, so the page holds no answer while the new one
    // loads. The old effect read that gap as "no test" and the answer after it as a first
    // load: the researcher's own choice was never announced.
    api.groupComparison.mockResolvedValue(ANOVA)
    const qc = renderComparisons()
    await landed(qc, ANOVA)
    api.groupComparison.mockResolvedValue(WELCH)
    await act(async () => { nav.go!(`${COMPARISONS}&testType=t_test`) })
    await landed(qc, WELCH)
    expect(api.groupComparison).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(region()!.textContent).toBe("Test changed to Welch's t-test"))
  })

  it('a refusal does not swallow the next change', async () => {
    api.groupComparison.mockResolvedValue(WELCH)
    const qc = renderComparisons()
    await landed(qc, WELCH)
    await reanswer(qc, REFUSED)
    await waitFor(() => expect(region()!.textContent).toMatch(/^No test was run\./))
    await reanswer(qc, ANOVA)
    await waitFor(() => expect(region()!.textContent).toBe('Test changed to One-way ANOVA'))
  })
})
