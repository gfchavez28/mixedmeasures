/**
 * #1757 AQ-17 / AQ-18 — the Quantitative R&C › Comparisons options.
 *
 * - AQ-17: *Bonferroni adjustment* sat under Comparisons' Annotations, but only the
 *   CORRELATION query reads it, so ticking it changed nothing on screen (it flipped
 *   a hidden Correlations setting). It is offered on Correlations alone.
 * - AQ-18: *Color Palette* is read by the dumbbell, box, Q–Q and grouped-bar outputs,
 *   never the Table (the default output) — and it is the Appearance section's only
 *   row, so with the Table the section is not offered.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'

vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 2, username: 'Alice' } }) }))

import AnalysisSidebar from './AnalysisSidebar'

afterEach(cleanup)

type Props = React.ComponentProps<typeof AnalysisSidebar>

function renderRc(over: Partial<Props>) {
  const base = {
    pid: 1,
    activeTab: 'rc',
    setUrlParam: vi.fn(),
    setSearchParams: vi.fn(),
    materials: [],
    activeMaterialId: null,
    selectedColumnIds: new Set<number>(),
    selectedDomainIds: new Set<number>(),
    domainsFull: [],
    metricsList: [],
    selectedMetrics: [],
    hasAnySelection: true,
    rcView: 'comparisons',
    rcChartType: 'comparison_table',
    corrType: 'pearson',
    sigLevelsRaw: '05',
    bonferroniOn: false,
    showScatter: false,
    showRegLine: true,
    showJitter: false,
    corrCellFormat: 'r_stars',
    corrColors: 'diverging_blue_red',
    compareBy: null,
    compareBy2: null,
    testType: 'auto',
    nonparametric: false,
    excludeGroups: [],
    rcPalette: 'default',
    comparisonData: undefined,
    analysisColumnsData: { datasets: [], domains: [], demographics: [] },
    hasComparisonSelection: true,
    hasRcSelection: true,
    ...over,
  }
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <AnalysisSidebar {...(base as unknown as Props)} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const sectionButton = (name: RegExp) => screen.queryByRole('button', { name })

describe('#1757 — R&C › Comparisons offers what its output reads', () => {
  it('AQ-18: no Appearance section (Color Palette) with the Table', () => {
    renderRc({ rcChartType: 'comparison_table' })
    expect(sectionButton(/^appearance/i)).not.toBeInTheDocument()
  })

  it('positive control: the box plot is drawn in the palette, so it is offered', () => {
    renderRc({ rcChartType: 'comparison_box' })
    fireEvent.click(sectionButton(/^appearance/i)!)
    expect(screen.getByRole('combobox', { name: 'Color Palette' })).toBeInTheDocument()
  })

  it('AQ-17: no Bonferroni adjustment under Comparisons', () => {
    renderRc({ rcView: 'comparisons' })
    fireEvent.click(sectionButton(/^annotations/i)!)
    expect(screen.getByText('p < .05')).toBeInTheDocument()   // the section did open
    expect(screen.queryByRole('checkbox', { name: /Bonferroni/ })).not.toBeInTheDocument()
  })
})
