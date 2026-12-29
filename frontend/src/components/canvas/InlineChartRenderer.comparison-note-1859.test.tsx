/**
 * #1859 — a Canvas comparison reads its saved *Correction* and says what its stars read, once,
 * INSIDE the part of the embed that is captured: a Word file prints the picture and no note.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { TooltipProvider } from '@/components/ui/tooltip'
import { COMPARISON_CHART_TYPES } from '@/lib/comparison-chart-types'

vi.mock('@/hooks/useAnalysisScope', () => ({ useAnalysisScope: () => ({ coderIds: null, coderScope: undefined, scopeKey: 'every-coder', scopeReady: true }) }))
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 1, username: 'a' } }) }))
vi.mock('@/lib/api', async importActual => {
  const actual = await importActual<typeof import('@/lib/api')>()
  return { ...actual, comparisonsApi: { groupComparison: vi.fn() } }
})
for (const chart of ['DumbbellChart', 'GroupedScalarBarChart', 'BoxPlotChart', 'QQPlotChart'])
  vi.doMock(`@/components/charts/${chart}`, () => ({ default: () => null }))

import { comparisonsApi } from '@/lib/api'
import { extractComparisonParams } from './inline-chart-params'
import { stubChartGlobals } from '@/test-support/recharts-render'

const GROUPS = ['A', 'B']
const answer = (correction = 'holm') => ({
  groups: GROUPS, group_column_label: 'Manager', correction, family_size: 2, unavailable_reason: null, stale_domain_ids: [],
  rows: ['Trust', 'Workload'].map((label, i) => ({
    label, full_label: label, source_id: i + 1, source_type: 'column', test_omitted_reason: null, untested_groups: [],
    group_stats: GROUPS.map(group => ({ group, n: 11, mean: 3, sd: 1, median: 3, ci_lower: 2, ci_upper: 4, undefined_reason: null })),
    test: { test_type: 'independent_t_test', statistic: 2, df: 20, df2: null, p: 0.03, p_adjusted: correction === 'none' ? 0.03 : 0.06, effect_size: 0.8,
      effect_size_type: 'cohens_d', effect_size_label: 'large', omega_squared: null, omega_squared_label: null, post_hoc: null,
      effect_size_ci_lower: 0.1, effect_size_ci_upper: 1.5 },
  })),
})
const config = (over: Record<string, unknown> = {}) => ({
  column_ids: [1, 2], domain_ids: [], compare_by: 2, rc_view: 'comparisons', nonparametric: false, ...over,
})

beforeEach(() => { stubChartGlobals(); vi.mocked(comparisonsApi.groupComparison).mockReset() })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

async function embed(content: Record<string, unknown>) {
  const { default: InlineChartRenderer } = await import('./InlineChartRenderer')
  const { container } = render(
    <TooltipProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <InlineChartRenderer projectId={1} materialId={9} content={content} onFigure={() => {}} />
      </QueryClientProvider>
    </TooltipProvider>,
  )
  await waitFor(() => expect(container.textContent).toContain('Trust'))
  return container
}

describe('the embed', () => {
  it.each(COMPARISON_CHART_TYPES.map(t => [t]))('%s: says it once, inside the captured part', async type => {
    vi.mocked(comparisonsApi.groupComparison).mockResolvedValue(answer() as never)
    const root = (await embed(config({ rc_chart_type: type }))).querySelector('[data-chart-capture-root]')!
    const notes = root.querySelectorAll('[data-testid=comparison-method-note]')
    expect(notes).toHaveLength(1)
    expect(notes[0].textContent).toMatch(/^p is adjusted across the 2 variables tested \(Holm\)/)
    expect(notes[0].textContent).not.toMatch(/exploratory/)
    expect(root.querySelector('.text-emerald-600')).toBeNull()     // .03 alone, .06 for two: no star
  })
})

describe('#1607 session E — the saved visit and the groups left out', () => {
  it.each(COMPARISON_CHART_TYPES.map(t => [t]))('%s: said once, inside the captured part', async type => {
    vi.mocked(comparisonsApi.groupComparison).mockResolvedValue(answer() as never)
    const root = (await embed(config({
      rc_chart_type: type, exclude_groups: ['Other'],
      groupings_tried: { groupings: ['Role', 'g'], current: 'g', variables: 2 },
    }))).querySelector('[data-chart-capture-root]')!
    const tried = root.querySelectorAll('[data-testid=groupings-tried]')
    expect(tried).toHaveLength(1)
    expect(tried[0].textContent).toBe('Made in a visit that compared 2 variables by 2 groupings: Role; g (this one).')
    expect(root.querySelector('[data-testid=groups-left-out]')?.textContent).toBe('Group left out by choice: Other.')
  })
})

describe('what a saved comparison asks for', () => {
  it.each([[{}, 'holm'], [{ correction: 'none' }, 'none'], [{ bonferroni: true }, 'holm'], [{ correction: 'bonferroni' }, 'holm']])(
    '%j asks for %s', (saved, want) => {
      expect(extractComparisonParams(config(saved)).request!.correction).toBe(want)
    })

  it('and the request carries it', async () => {
    vi.mocked(comparisonsApi.groupComparison).mockResolvedValue(answer('none') as never)
    const container = await embed(config({ correction: 'none' }))
    expect(vi.mocked(comparisonsApi.groupComparison).mock.calls[0][1].correction).toBe('none')
    expect(container.textContent).toContain('p is not corrected for the 2 variables tested')
    expect(container.querySelectorAll('sup')).toHaveLength(2)
  })
})
