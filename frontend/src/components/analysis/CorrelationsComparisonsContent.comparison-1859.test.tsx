/**
 * #1859 — every PICTURE of a comparison says what its stars read. A box or Q–Q plot is exported
 * one variable at a time, so each panel carries the sentence and the page says the rest once;
 * the other three figures are one picture. And the CSV is asked for what the page shows.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import type { GroupComparisonResponse } from '@/lib/api'
import { COMPARISON_CHART_TYPES } from '@/lib/comparison-chart-types'
import { recordsLeftOutNote } from '@/lib/records-left-out'

const csv = vi.hoisted(() => vi.fn())
vi.mock('@/hooks/useAnalysisScope', () => ({ useAnalysisScope: () => ({ coderIds: null, coderScope: undefined, scopeKey: 'every-coder', scopeReady: true }) }))
vi.mock('@/lib/api', () => ({
  correlationsApi: {}, comparisonsApi: { groupComparisonCsv: csv }, domainsApi: {},
  downloadBlob: vi.fn(), extractApiError: (_e: unknown, f: string) => f,
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/components/charts/ChartExportWrapper', () => ({
  default: ({ title, children }: { title: string; children: ReactNode }) => <section aria-label={title}>{children}</section>,
}))
vi.mock('./ScoreChooser', () => ({
  default: ({ onChoose }: { onChoose: (id: number) => void }) => <button onClick={() => onChoose(7)}>A score</button>,
}))
vi.mock('@/components/charts/DumbbellChart', () => ({ default: () => null }))
vi.mock('@/components/charts/GroupedScalarBarChart', () => ({ default: () => null }))
vi.mock('@/components/charts/BoxPlotChart', () => ({ default: () => <i data-testid="plot" /> }))
vi.mock('@/components/charts/QQPlotChart', () => ({ default: () => <i data-testid="plot" /> }))

import CorrelationsComparisonsContent, { type CorrelationsComparisonsContentProps } from './CorrelationsComparisonsContent'

afterEach(() => { cleanup(); csv.mockReset() })

const GROUPS = ['Lee, A', 'Moss']
const test = (p: number, p_adjusted: number) => ({
  test_type: 'independent_t_test', statistic: 2, df: 20, df2: null, p, p_adjusted, effect_size: 0.8,
  effect_size_type: 'cohens_d', effect_size_label: 'large', omega_squared: null, omega_squared_label: null,
  post_hoc: null, effect_size_ci_lower: 0.1, effect_size_ci_upper: 1.5,
})
const data = (over: Partial<GroupComparisonResponse> = {}) => ({
  groups: GROUPS, group_column_label: 'Manager', correction: 'holm', family_size: 2, unavailable_reason: null, stale_domain_ids: [],
  rows: [['Trust', test(0.01, 0.02)], ['Workload', test(0.04, 0.04)], ['Alike', null]].map(([label, t], i) => ({
    label, full_label: label, source_id: i + 1, source_type: 'column', test: t, untested_groups: [],
    test_omitted_reason: t ? null : 'no_variance',
    group_stats: GROUPS.map(group => ({ group, n: 11, mean: 3, sd: 1, median: 3, ci_lower: 2, ci_upper: 4, undefined_reason: null })),
  })),
  ...over,
}) as unknown as GroupComparisonResponse

function base(over: Partial<CorrelationsComparisonsContentProps>): CorrelationsComparisonsContentProps {
  return {
    pid: 3, rcView: 'comparisons', hasRcSelection: true, rcColumnIds: [1, 2, 3], rcDomainIds: [],
    corrType: 'pearson', corrMatrixData: undefined, isCorrFetching: false, showScatter: false,
    scatterMatrixData: undefined, isScatterFetching: false, showRegLine: false, showJitter: false,
    corrCellFormat: 'r_stars', corrColors: 'default', sigLevels: { show_05: true, show_01: true, show_001: true },
    correction: 'holm', hasComparisonSelection: true, compareBy: 9, compareBy2: null, testType: 'auto',
    nonparametric: false, rcChartType: 'comparison_table', comparisonData: data(), isComparisonFetching: false,
    excludeGroups: [], rcFormatting: {}, postHocExpanded: false, onPostHocToggle: () => {}, domains: [], setUrlParam: () => {}, onChooseScore: () => {},
    ...over,
  }
}
function mount(over: Partial<CorrelationsComparisonsContentProps> = {}) {
  const props = base(over)
  render(<QueryClientProvider client={new QueryClient()}><CorrelationsComparisonsContent {...props} /></QueryClientProvider>)
}
const BASIS = 'p is adjusted across the 2 variables tested (Holm); the stars read the adjusted p. The interval of d is not adjusted.'
const notes = (root: HTMLElement) => within(root).queryAllByTestId('comparison-method-note').map(n => n.textContent ?? '')

describe('what each exported picture carries', () => {
  it.each(COMPARISON_CHART_TYPES.map(t => [t]))('%s: a picture with a star says what the star read', type => {
    mount({ rcChartType: type })
    const pictures = screen.getAllByRole('region')
    const perVariable = type === 'comparison_box' || type === 'comparison_qq'
    expect(pictures).toHaveLength(perVariable ? 3 : 1)
    for (const picture of pictures) {
      const starred = /adjusted p/.test(picture.textContent ?? '')
      expect(notes(picture)).toHaveLength(starred ? 1 : 0)
      if (starred) expect(notes(picture)[0].startsWith(BASIS)).toBe(true)
    }
    // What is true of the whole list is said once, wherever it is said.
    const all = notes(document.body).join(' ')
    expect(all.match(/1 more could not be tested/g)).toHaveLength(1)
  })

  it('a variable that could not be tested has no star to explain', () => {
    mount({ rcChartType: 'comparison_box' })
    expect(notes(screen.getByRole('region', { name: 'Alike by Manager' }))).toEqual([])
  })

  it('one variable says nothing about a list, on any figure', () => {
    const one = data({ rows: data().rows.slice(0, 1), family_size: 1 })
    for (const type of COMPARISON_CHART_TYPES) {
      mount({ rcChartType: type, comparisonData: one })
      expect(notes(document.body)).toEqual([])
      cleanup()
    }
  })
})

describe('the CSV', () => {
  it.each([['holm', 'holm'], ['none', 'none'], ['bonferroni', 'holm']] as const)(
    'with %s on the page, asks for %s, and for the groups by name', async (correction, want) => {
      csv.mockResolvedValue({ blob: new Blob(), filename: 'x.csv' })
      mount({ correction, excludeGroups: ['Lee, A'] })
      fireEvent.click(screen.getByRole('button', { name: /CSV/ }))
      await waitFor(() => expect(csv).toHaveBeenCalledTimes(1))
      expect(csv.mock.calls[0][1]).toMatchObject({ correction: want, exclude_groups: ['Lee, A'] })
    })

  it('#1607 E-2: sends the visit the page was given, as it was given', async () => {
    const visit = JSON.stringify({ groupings: ['Role', 'Manager'], current: 'Manager', variables: 2 })
    csv.mockResolvedValue({ blob: new Blob(), filename: 'x.csv' })
    mount({ groupingsTriedFile: visit })
    fireEvent.click(screen.getByRole('button', { name: /CSV/ }))
    await waitFor(() => expect(csv).toHaveBeenCalledTimes(1))
    expect(csv.mock.calls[0][1].groupingsTried).toBe(visit)
  })
})

describe('row 62 (3b) — who is in no group is in every picture', () => {
  const left_out = { records: 7, of: 23, not_linked: 3, no_value: 4, variables: ['Trust (code)'], by_code: true }
  const said = (root: HTMLElement) => within(root).queryAllByTestId('records-left-out').map(n => n.textContent)
  const SENTENCE = recordsLeftOutNote(left_out)

  it.each(COMPARISON_CHART_TYPES.map(t => [t]))('%s: once in each picture, a panel with no test included', type => {
    mount({ rcChartType: type, comparisonData: data({ left_out }) })
    for (const picture of screen.getAllByRole('region')) expect(said(picture)).toEqual([SENTENCE])
    // …and nowhere outside one.
    expect(said(document.body)).toHaveLength(screen.getAllByRole('region').length)
  })

  it('nothing is said when every record is in a group', () => {
    mount({ comparisonData: data({ left_out: null }) })
    expect(said(document.body)).toEqual([])
  })

  it('with nobody in a group, the page says who was left out, not "pick another dataset"', () => {
    mount({ comparisonData: data({ rows: [], family_size: 0, unavailable_reason: 'no_group_values', left_out }) })
    expect(screen.getByText(SENTENCE!)).toBeTruthy()
    expect(screen.queryByText(/from the same dataset/)).toBeNull()
  })
})

describe('row 62 (3b) — a variable this grouping cannot compare draws no plot', () => {
  it.each(['comparison_box', 'comparison_qq'] as const)('%s: its panel holds the reason alone', type => {
    const rows = data().rows.map((r, i) => (i === 2 ? { ...r, test_omitted_reason: 'forms_the_groups' } : r))
    mount({ rcChartType: type, comparisonData: data({ rows }) })
    expect(screen.getAllByTestId('plot')).toHaveLength(2)
    const own = screen.getAllByRole('region')[2]
    expect(within(own).queryByTestId('plot')).toBeNull()
    expect(own.textContent).toContain('This variable forms the groups, so it is not compared across them.')
  })

  it('a variable that could not be tested for its VALUES keeps its plot', () => {
    mount({ rcChartType: 'comparison_box' })
    expect(screen.getAllByTestId('plot')).toHaveLength(3)
  })
})

// Row 62, D407: choosing a score takes the chooser away with the button that was pressed.
describe('choosing a score', () => {
  const pick = (over: Partial<CorrelationsComparisonsContentProps>) => {
    const client = new QueryClient()
    const page = (chosen: boolean) => (
      <QueryClientProvider client={client}>
        <CorrelationsComparisonsContent {...base({ ...over, hasComparisonSelection: chosen })} />
      </QueryClientProvider>)
    const { rerender } = render(page(false))
    return () => rerender(page(true))
  }
  it('lands the keyboard on the toolbar over the result', () => {
    const onChooseScore = vi.fn()
    const answer = pick({ onChooseScore })
    const score = screen.getByRole('button', { name: 'A score' })
    score.focus()
    fireEvent.click(score)
    expect(onChooseScore).toHaveBeenCalledWith(7)
    answer()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Table' }))
  })
  it('moves nothing when the selection came from the list on the left', () => {
    pick({})()
    expect(document.activeElement).toBe(document.body)
  })
})
