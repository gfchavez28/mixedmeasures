/** #2026 — *Compare By* in the panel: its names, its search, what a choice writes to the link. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'

vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 2, username: 'Alice' } }) }))

import AnalysisSidebar from './AnalysisSidebar'

afterEach(cleanup)

const items = (n: number, dataset_id: number, type: string, name: string) => Array.from({ length: n }, (_, i) => ({
  id: dataset_id * 100 + i, dataset_id, dataset_name: `D${dataset_id}`, column_name: `${name} ${i + 1}`,
  column_text: '', column_type: type, domain_ids: [],
}))
const list = (ratings: number) => ({
  datasets: [
    { id: 1, name: 'Survey', participant_linked: true, columns: [...items(ratings, 1, 'ordinal', 'Item'), { ...items(1, 1, 'numeric', 'Score')[0], id: 199 }] },
    { id: 2, name: 'HR', participant_linked: false, columns: items(1, 2, 'nominal', 'Unit') },
  ],
  domains: [], demographics: [], people_dataset_id: null,
})

function mount(over: Record<string, unknown> = {}) {
  const setUrlParam = vi.fn()
  const props = {
    pid: 1, activeTab: 'rc', setUrlParam, setSearchParams: vi.fn(), materials: [], activeMaterialId: null,
    selectedColumnIds: new Set([199]), selectedDomainIds: new Set(), domainsFull: [], metricsList: [], selectedMetrics: [],
    hasAnySelection: true, rcView: 'comparisons', rcChartType: 'comparison_table', corrType: 'pearson', sigLevelsRaw: '05',
    correction: 'holm', showScatter: false, showRegLine: true, showJitter: false, corrCellFormat: 'r_stars',
    corrColors: 'diverging_blue_red', compareBy: null, compareBy2: null, testType: 'auto', nonparametric: false,
    excludeGroups: [], rcPalette: 'default', comparisonData: undefined, analysisColumnsData: list(3),
    hasComparisonSelection: true, hasRcSelection: true, ...over,
  }
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><AnalysisSidebar {...(props as unknown as React.ComponentProps<typeof AnalysisSidebar>)} /></MemoryRouter>
    </QueryClientProvider>,
  )
  return setUrlParam
}
const compareBy = () => screen.getByRole('combobox', { name: 'Compare By' })
const choices = (menu: HTMLElement) => within(menu).getAllByRole('option').map(o => o.textContent)

describe('#2026 — the Compare By menu', () => {
  it('lists the survey’s ratings, writes the chosen one, and disables a dataset that cannot group it', () => {
    const setUrlParam = mount()
    expect(compareBy()).toHaveDisplayValue('Choose a variable…')
    expect(within(compareBy()).getByRole('option', { name: 'Item 2' })).toBeEnabled()
    expect(within(compareBy()).getByRole('group', { name: 'HR — needs a variable from this dataset' })).toBeDisabled()
    fireEvent.change(compareBy(), { target: { value: '101' } })
    expect(setUrlParam).toHaveBeenCalledWith('compareBy', '101')
  })

  it('a short list has no search box; a long one is narrowed, and the choice stays', () => {
    mount()
    expect(screen.queryByRole('searchbox', { name: 'Find a variable to compare by' })).toBeNull()
    cleanup()
    mount({ analysisColumnsData: list(40), compareBy: 100 })
    const search = screen.getByRole('searchbox', { name: 'Find a variable to compare by' })
    fireEvent.change(search, { target: { value: 'item 39' } })
    expect(choices(compareBy())).toEqual(['Choose a variable…', 'Item 1', 'Item 39'])
    expect(compareBy()).toHaveDisplayValue('Item 1')
    // The other menu has a search of its own, and does not offer the first one's variable.
    const second = screen.getByRole('combobox', { name: 'Secondary Grouping' })
    expect(choices(second)).toHaveLength(1 + 39 + 1)
    expect(screen.getByRole('searchbox', { name: 'Find a second grouping variable' })).toHaveValue('')
  })

  it('says when nothing matches', () => {
    mount({ analysisColumnsData: list(40) })
    const search = screen.getByRole('searchbox', { name: 'Find a variable to compare by' })
    fireEvent.change(search, { target: { value: 'zzz' } })
    expect(search).toHaveAccessibleDescription('No grouping variable matches “zzz”.')
  })

  it('a second grouping is taken away again with None', () => {
    const setUrlParam = mount({ compareBy: 100, compareBy2: 101 })
    fireEvent.change(screen.getByRole('combobox', { name: 'Secondary Grouping' }), { target: { value: '' } })
    expect(setUrlParam).toHaveBeenCalledWith('compareBy2', '')
  })

  it('two datasets with one name are two headings', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const data = list(3)
    data.datasets[1].name = 'Survey'
    data.datasets[1].columns.forEach(c => { c.dataset_id = 1 })
    mount({ analysisColumnsData: { ...data, datasets: data.datasets.map(d => ({ ...d })) }, selectedColumnIds: new Set() })
    expect(within(compareBy()).getAllByRole('group', { name: 'Survey' })).toHaveLength(2)
    expect(errors).not.toHaveBeenCalled()
    errors.mockRestore()
  })
})
