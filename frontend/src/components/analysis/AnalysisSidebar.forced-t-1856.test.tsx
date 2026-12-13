/**
 * #1856 (1.8.1) — the comparison panel's *Welch's t-test* when no row could run it.
 *
 * The server refuses a chosen t-test over more than two testable groups (the
 * load-bearing half; `backend/tests/test_forced_t_test_1856.py`). This is the
 * control's half: the radio stays focusable, says why in its name
 * (`lib/mode-disabled.ts`, #754), and choosing it does nothing — while two groups,
 * or a third left out for holding one value, leave it offered.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import type { GroupComparisonResponse } from '@/lib/api'

vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 2, username: 'Alice' } }) }))

import AnalysisSidebar from './AnalysisSidebar'
import { NONPARAMETRIC_BLOCKS_TEST_TYPE, T_TEST_MORE_THAN_TWO_GROUPS } from '@/lib/untested-groups'

afterEach(cleanup)

type Props = React.ComponentProps<typeof AnalysisSidebar>

function comparison(ns: number[], untested: string[] = []): GroupComparisonResponse {
  const groups = ns.map((_, i) => `School ${i + 10}`)
  return {
    groups,
    group_column_label: 'School',
    rows: [{
      label: 'Score', full_label: 'Score', source_id: 1, source_type: 'column',
      group_stats: groups.map((group, i) => ({ group, n: ns[i] })),
      test: null, test_omitted_reason: null, untested_groups: untested,
    }],
    bonferroni_warning: false,
    bonferroni_threshold: null,
    unavailable_reason: null,
  } as unknown as GroupComparisonResponse
}

function renderSidebar(over: Partial<Props>) {
  const setUrlParam = vi.fn()
  const base = {
    pid: 1, activeTab: 'rc', setUrlParam, setSearchParams: vi.fn(), materials: [],
    activeMaterialId: null, selectedColumnIds: new Set<number>(), selectedDomainIds: new Set<number>(),
    domainsFull: [], metricsList: [], selectedMetrics: [], hasAnySelection: true,
    rcView: 'comparisons', rcChartType: 'comparison_table', corrType: 'pearson', sigLevelsRaw: '05',
    bonferroniOn: false, showScatter: false, showRegLine: true, showJitter: false,
    corrCellFormat: 'r_stars', corrColors: 'diverging_blue_red', compareBy: null, compareBy2: null,
    testType: 'auto', nonparametric: false, excludeGroups: [], rcPalette: 'default',
    comparisonData: undefined, analysisColumnsData: { datasets: [], domains: [], demographics: [] },
    hasComparisonSelection: true, hasRcSelection: true,
    ...over,
  }
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <AnalysisSidebar {...(base as unknown as Props)} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return setUrlParam
}

const welch = () => screen.getByRole('radio', { name: /^Welch's t-test/ })

describe('#1856 — Welch’s t-test over more than two testable groups', () => {
  it('stays focusable, says why in its name, and choosing it does nothing', () => {
    const setUrlParam = renderSidebar({ comparisonData: comparison([5, 4, 6]) })
    const radio = welch()
    expect(radio).toHaveAccessibleName(`Welch's t-test — ${T_TEST_MORE_THAN_TWO_GROUPS}`)
    expect(radio).toHaveAttribute('aria-disabled', 'true')
    expect(radio).not.toBeDisabled()                 // the tab stop is the disclosure
    fireEvent.click(radio)
    expect(setUrlParam).not.toHaveBeenCalled()
    expect(radio).not.toBeChecked()
  })

  it('positive control: with two groups it is offered and choosing it sets the test', () => {
    const setUrlParam = renderSidebar({ comparisonData: comparison([5, 4]) })
    const radio = welch()
    expect(radio).toHaveAccessibleName("Welch's t-test")
    expect(radio).not.toHaveAttribute('aria-disabled')
    fireEvent.click(radio)
    expect(setUrlParam).toHaveBeenCalledWith('testType', 't_test')
  })

  it('is offered when the third group is left out for holding one value', () => {
    renderSidebar({ comparisonData: comparison([5, 4, 1], ['School 12']) })
    expect(welch()).toHaveAccessibleName("Welch's t-test")
  })

  // #1885 (a): the refusal's sentence names Auto and One-way ANOVA as the remedy, so
  // blocking the t-test must leave them choosable. A mutant that dropped the
  // `opt.value === 't_test'` clause greyed all three out and every test above passed.
  it.each([
    ['auto', 'Auto (t-test / ANOVA)'],
    ['anova', 'One-way ANOVA'],
  ] as const)('while the t-test is blocked, %s stays choosable (the remedy it names)', (value, name) => {
    const setUrlParam = renderSidebar({ comparisonData: comparison([5, 4, 6]), testType: 't_test' })
    expect(welch()).toHaveAttribute('aria-disabled', 'true')   // the blocked state is reached
    const radio = screen.getByRole('radio', { name })
    expect(radio).toHaveAccessibleName(name)
    expect(radio).not.toHaveAttribute('aria-disabled')
    expect(radio).not.toBeDisabled()
    fireEvent.click(radio)
    expect(setUrlParam).toHaveBeenCalledWith('testType', value)
  })

  it('a saved choice over three groups shows as chosen and unavailable', () => {
    renderSidebar({ comparisonData: comparison([5, 4, 6]), testType: 't_test' })
    expect(welch()).toBeChecked()
    expect(welch()).toHaveAttribute('aria-disabled', 'true')
  })

  // #1910 (c): the non-parametric switch is a MODE the researcher chose, its remedy one control
  // below — so every test type takes the mode arm: focusable, the reason in its name, and
  // choosing it does nothing. Natively disabled (until 1.9.0) they left the Tab order and the
  // reason was a hover title on the label's text. A radio acts through `onChange` too (#1856),
  // so a mutant dropping that check chooses — the click below kills it.
  it.each([
    ['auto', 'Auto (t-test / ANOVA)'],
    ['t_test', "Welch's t-test"],
    ['anova', 'One-way ANOVA'],
  ] as const)('with the non-parametric test on, %s is focusable, says why, and cannot be chosen', (_value, label) => {
    const setUrlParam = renderSidebar({ comparisonData: comparison([5, 4]), nonparametric: true })
    const radio = screen.getByRole('radio', { name: `${label} — ${NONPARAMETRIC_BLOCKS_TEST_TYPE}` })
    expect(radio).toHaveAttribute('aria-disabled', 'true')
    expect(radio).not.toBeDisabled()                 // in the Tab order: the tab stop is the disclosure
    expect(radio).not.toBeChecked()
    fireEvent.click(radio)
    expect(setUrlParam).not.toHaveBeenCalled()
    expect(radio).not.toBeChecked()
  })

  it('with the non-parametric test on, the t-test’s own reason gives way to the mode’s', () => {
    renderSidebar({ comparisonData: comparison([5, 4, 6]), nonparametric: true })
    expect(welch()).toHaveAccessibleName(`Welch's t-test — ${NONPARAMETRIC_BLOCKS_TEST_TYPE}`)
  })

  it('positive control: the switch itself stays an ordinary checkbox', () => {
    const setUrlParam = renderSidebar({ comparisonData: comparison([5, 4]), nonparametric: true })
    const box = screen.getByRole('checkbox', { name: 'Use non-parametric test' })
    expect(box).not.toHaveAttribute('aria-disabled')
    fireEvent.click(box)
    expect(setUrlParam).toHaveBeenCalledWith('nonparametric', '')
  })
})
