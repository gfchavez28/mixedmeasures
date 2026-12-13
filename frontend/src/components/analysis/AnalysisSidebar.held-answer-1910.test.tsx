/**
 * #1910 (a), #1893 — while a NEW comparison loads, the Comparisons panel reads two things from
 * the last answer, each only while what decides it is unchanged; and #1910 (b), its two
 * captions name their groups.
 *
 * (a) Re-including a school changes the comparison's key, the query reads `undefined` until it
 *     answers, and the list rendered the excluded schools alone — the box just pressed unmounted
 *     and focus fell to `<body>` (the name sweep's run 20: a MutationObserver saw three labels go
 *     53 ms after the `focusout`). The list is held across an exclusion change, dropped when the
 *     grouping or the variables change.
 * #1893 *Welch's t-test*'s refusal (#1856) read "no rows yet" as "no claim", so after every
 *     uncached change the radio was offered for a moment (ArrowDown choosing ANOVA showed it).
 *     The verdict is held across a test-type change — never across an exclusion or the
 *     non-parametric switch (excluding groups is the remedy that changes it).
 * The panel is rerendered with the props AnalysisView passes, the payload `undefined` while the
 * new key loads, as the query does.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import type { GroupComparisonResponse } from '@/lib/api'

vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 2, username: 'Alice' } }) }))

import AnalysisSidebar from './AnalysisSidebar'
import { T_TEST_MORE_THAN_TWO_GROUPS } from '@/lib/untested-groups'

afterEach(cleanup)

type Props = React.ComponentProps<typeof AnalysisSidebar>

/** A comparison over `groups` (each testable), one row. */
function comparison(groups: string[]): GroupComparisonResponse {
  return {
    groups,
    group_column_label: 'School',
    rows: [{
      label: 'Score', full_label: 'Score', source_id: 1, source_type: 'column',
      group_stats: groups.map(group => ({ group, n: 5 })),
      test: null, test_omitted_reason: null, untested_groups: [],
    }],
    bonferroni_warning: false, bonferroni_threshold: null, unavailable_reason: null,
  } as unknown as GroupComparisonResponse
}

const base = {
  pid: 1, activeTab: 'rc', setUrlParam: vi.fn(), setSearchParams: vi.fn(), materials: [],
  activeMaterialId: null, selectedColumnIds: new Set<number>([5]), selectedDomainIds: new Set<number>(),
  domainsFull: [], metricsList: [], selectedMetrics: [], hasAnySelection: true,
  rcView: 'comparisons', rcChartType: 'comparison_table', corrType: 'pearson', sigLevelsRaw: '05',
  bonferroniOn: false, showScatter: false, showRegLine: true, showJitter: false,
  corrCellFormat: 'r_stars', corrColors: 'diverging_blue_red', compareBy: 7, compareBy2: null,
  testType: 'auto', nonparametric: false, excludeGroups: [] as string[], rcPalette: 'default',
  comparisonData: undefined as GroupComparisonResponse | undefined,
  analysisColumnsData: { datasets: [], domains: [], demographics: [] },
  hasComparisonSelection: true, hasRcSelection: true,
}

function mount(first: Partial<typeof base>) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const tree = (p: Partial<typeof base>) => (
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <AnalysisSidebar {...({ ...base, ...p } as unknown as Props)} />
      </MemoryRouter>
    </QueryClientProvider>
  )
  const r = render(tree(first))
  return (next: Partial<typeof base>) => r.rerender(tree(next))
}

const excludeList = () => screen.queryByRole('group', { name: 'Exclude Groups' })
const box = (school: string) => screen.getByRole('checkbox', { name: school })
const welch = () => screen.getByRole('radio', { name: /^Welch's t-test/ })
const SCHOOLS = ['Brookside', 'Franklin', 'Garfield', 'Lincoln']

describe('#1910 (b) — the two captions name their groups', () => {
  it('Exclude Groups is a group holding every school’s box', () => {
    mount({ comparisonData: comparison(SCHOOLS) })
    const list = excludeList()!
    expect(within(list).getAllByRole('checkbox').map(b => b.getAttribute('aria-label') ?? b.closest('label')?.textContent))
      .toEqual(SCHOOLS)
  })

  it('Test Type is a radio group holding the three test types and not the non-parametric switch', () => {
    mount({ comparisonData: comparison(SCHOOLS) })
    const group = screen.getByRole('radiogroup', { name: 'Test Type' })
    expect(within(group).getAllByRole('radio')).toHaveLength(3)
    expect(within(group).queryByRole('checkbox')).toBeNull()
    expect(group).not.toHaveAttribute('aria-disabled')
  })
})

describe('#1910 (a) — re-including a school while its comparison loads', () => {
  it('keeps the pressed box mounted and focused', () => {
    // Lincoln excluded: the answer's groups are the other three.
    const rerender = mount({ excludeGroups: ['Lincoln'], comparisonData: comparison(SCHOOLS.slice(0, 3)) })
    box('Lincoln').focus()
    expect(box('Lincoln')).toHaveFocus()
    // Re-included: a new key, no answer yet.
    rerender({ excludeGroups: [], comparisonData: undefined })
    expect(box('Lincoln')).toHaveFocus()
    expect(box('Lincoln')).not.toBeChecked()
    expect(within(excludeList()!).getAllByRole('checkbox')).toHaveLength(4)
  })

  it('control: with nothing held, only the excluded schools could be listed (the defect’s shape)', () => {
    const rerender = mount({ excludeGroups: ['Lincoln'], comparisonData: undefined })
    expect(within(excludeList()!).getAllByRole('checkbox')).toHaveLength(1)
    rerender({ excludeGroups: [], comparisonData: undefined })
    expect(excludeList()).toBeNull()
  })

  it.each([
    ['another grouping', { compareBy: 8 }],
    ['other variables', { selectedColumnIds: new Set([6]) }],
  ])('drops the held list for %s', (_what, change) => {
    const rerender = mount({ excludeGroups: ['Lincoln'], comparisonData: comparison(SCHOOLS.slice(0, 3)) })
    rerender({ ...change, excludeGroups: [], comparisonData: undefined })
    expect(excludeList()).toBeNull()
  })

  it('a new answer replaces the held list', () => {
    const rerender = mount({ excludeGroups: ['Lincoln'], comparisonData: comparison(SCHOOLS.slice(0, 3)) })
    rerender({ excludeGroups: [], comparisonData: undefined })
    rerender({ excludeGroups: [], comparisonData: comparison(['Brookside', 'Franklin']) })
    expect(within(excludeList()!).getAllByRole('checkbox')).toHaveLength(2)
  })
})

describe('#1893 — Welch’s refusal while a new comparison loads', () => {
  const THREE = comparison(SCHOOLS.slice(0, 3))

  it('is held across a test-type change', () => {
    const rerender = mount({ comparisonData: THREE })
    expect(welch()).toHaveAccessibleName(`Welch's t-test — ${T_TEST_MORE_THAN_TWO_GROUPS}`)
    rerender({ testType: 'anova', comparisonData: undefined })
    expect(welch()).toHaveAttribute('aria-disabled', 'true')
    expect(welch()).toHaveAccessibleName(`Welch's t-test — ${T_TEST_MORE_THAN_TWO_GROUPS}`)
  })

  it('is held across a Q–Q change (the chart shown is part of the key)', () => {
    const rerender = mount({ comparisonData: THREE })
    rerender({ rcChartType: 'comparison_qq', comparisonData: undefined })
    expect(welch()).toHaveAttribute('aria-disabled', 'true')
  })

  it.each([
    ['an exclusion (the remedy)', { excludeGroups: ['Garfield'] }],
    ['the non-parametric switch turned off', { nonparametric: false }],
  ])('is NOT held across %s', (_what, change) => {
    const start = 'nonparametric' in change ? { nonparametric: true } : {}
    const rerender = mount({ ...start, comparisonData: THREE })
    rerender({ ...start, ...change, comparisonData: undefined })
    expect(welch()).toHaveAccessibleName("Welch's t-test")
    expect(welch()).not.toHaveAttribute('aria-disabled')
  })

  it('a new answer decides it again', () => {
    const rerender = mount({ comparisonData: THREE })
    rerender({ testType: 'anova', comparisonData: undefined })
    rerender({ testType: 'anova', comparisonData: comparison(['Brookside', 'Franklin']) })
    expect(welch()).toHaveAccessibleName("Welch's t-test")
  })
})
