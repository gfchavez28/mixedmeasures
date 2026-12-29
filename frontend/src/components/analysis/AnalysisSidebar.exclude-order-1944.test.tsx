/**
 * #1944 — the Comparisons panel's *Exclude Groups* list is in the comparison table's order.
 *
 * The table and its charts take the server's `order_value_labels` order (#406): labels that
 * read as numbers first, numerically, then the rest. The list beside them was a bare
 * `[...groups].sort()`, a text comparison, so grades 9–12 read 10, 11, 12, 9 (driven on a
 * scratch install, 2026-12-12c, beside a table reading 9, 10, 11, 12). It now sorts by
 * `compareValueLabels`, the rule's client copy. Fixtures hold values ≥ 10, as #406 requires
 * of any ordering test — a 1–5 set passes either way.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import type { GroupComparisonResponse } from '@/lib/api'

vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 2, username: 'Alice' } }) }))

import AnalysisSidebar from './AnalysisSidebar'
import { splitTextList } from '@/lib/url-text-list'

afterEach(cleanup)

type Props = React.ComponentProps<typeof AnalysisSidebar>

/** A comparison over `groups`, in the order the server sends them. */
function comparison(groups: string[]): GroupComparisonResponse {
  return {
    groups,
    group_column_label: 'Grade',
    rows: [{
      label: 'Score', full_label: 'Score', source_id: 1, source_type: 'column',
      group_stats: groups.map(group => ({ group, n: 6 })),
      test: null, test_omitted_reason: null, untested_groups: [],
    }],
    correction: 'holm', family_size: 1, unavailable_reason: null,
  } as unknown as GroupComparisonResponse
}

const base = {
  pid: 1, activeTab: 'rc', setUrlParam: vi.fn(), setSearchParams: vi.fn(), materials: [],
  activeMaterialId: null, selectedColumnIds: new Set<number>([5]), selectedDomainIds: new Set<number>(),
  domainsFull: [], metricsList: [], selectedMetrics: [], hasAnySelection: true,
  rcView: 'comparisons', rcChartType: 'comparison_table', corrType: 'pearson', sigLevelsRaw: '05',
  correction: 'holm', showScatter: false, showRegLine: true, showJitter: false,
  corrCellFormat: 'r_stars', corrColors: 'diverging_blue_red', compareBy: 7, compareBy2: null,
  testType: 'auto', nonparametric: false, excludeGroups: [] as string[], rcPalette: 'default',
  comparisonData: undefined as GroupComparisonResponse | undefined,
  analysisColumnsData: { datasets: [], domains: [], demographics: [] },
  hasComparisonSelection: true, hasRcSelection: true,
}

function mount(p: Partial<typeof base>) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <AnalysisSidebar {...({ ...base, ...p } as unknown as Props)} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

/** The list's boxes, by the name each one carries, top to bottom. */
const listed = () => within(screen.getByRole('group', { name: 'Exclude Groups' }))
  .getAllByRole('checkbox')
  .map(b => b.getAttribute('aria-label') ?? b.closest('label')?.textContent)

describe('#1944 — Exclude Groups lists its groups in the table’s order', () => {
  it('grades 9–12 read 9, 10, 11, 12 (a text sort gave 10, 11, 12, 9)', () => {
    mount({ comparisonData: comparison(['9', '10', '11', '12']) })
    expect(listed()).toEqual(['9', '10', '11', '12'])
  })

  it('an excluded group, which the answer no longer holds, takes its place in that order', () => {
    // Grade 10 excluded: the server answers the other three, and the panel adds 10 back.
    mount({ excludeGroups: ['10'], comparisonData: comparison(['9', '11', '12']) })
    expect(listed()).toEqual(['9', '10', '11', '12'])
  })

  it('labels that read as numbers come first, numerically, then the rest — the server’s rule', () => {
    mount({ comparisonData: comparison(['2', '12', 'Ungraded']) })
    expect(listed()).toEqual(['2', '12', 'Ungraded'])
  })

  it('control: text labels keep their alphabetical order', () => {
    mount({ comparisonData: comparison(['Lincoln', 'Brookside', 'Garfield']) })
    expect(listed()).toEqual(['Brookside', 'Garfield', 'Lincoln'])
  })
})

describe('#2023 — a group whose name holds a comma', () => {
  it('ticking it writes one name, and the box then shows as ticked', () => {
    const setUrlParam = vi.fn()
    mount({ comparisonData: comparison(['Lee, A', 'Moss', 'Okoro']), setUrlParam })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Lee, A' }))
    const [key, written] = setUrlParam.mock.calls[0]
    expect(key).toBe('excludeGroups')
    cleanup()
    mount({ comparisonData: comparison(['Moss', 'Okoro']), excludeGroups: splitTextList(written) })
    expect(screen.getByRole('checkbox', { name: 'Lee, A' })).toBeChecked()
    expect(within(screen.getByRole('group', { name: 'Exclude Groups' })).getAllByRole('checkbox')).toHaveLength(3)
  })
})
