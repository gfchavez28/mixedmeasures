/**
 * #2267 — the Qualitative page's two grouping menus were both named *Variable that forms the groups*, under
 * the visible labels *Group by* and *Compare By*, so a voice command for the words on screen found nothing.
 * Each is held to the label of the row it stands in, on the real sidebar.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import type { ReactNode } from 'react'
import { DEFAULT_FORMATTING } from '@/lib/chart-data'
import { groupingColumn, groupingVariables } from '@/test-support/grouping-variables'
import { DescriptivesSidebar, type DescriptivesSidebarProps } from './DescriptivesPanel'
import { RelationshipsSidebar, type RelationshipsSidebarProps } from './RelationshipsPanel'

afterEach(cleanup)

const WAVE = { id: 1, name: 'Wave 1' }
const shared = {
  pid: 1, demoFilters: [], groupingVariables: groupingVariables([{ ...WAVE, columns: [groupingColumn(11, 'Track', WAVE)] }]),
}
const state = { grouping: null, setGrouping: vi.fn(), formatting: DEFAULT_FORMATTING, showChartN: false }

const SIDEBARS: [label: string, sidebar: () => ReactNode][] = [
  ['Group by', () => (
    <DescriptivesSidebar {...shared} axisEntities={[]} onValueModeChange={vi.fn()} onOrientationChange={vi.fn()} drawnAxis={undefined}
      qa={{
        ...state, chartType: 'bar', valueMode: 'count', denominatorMode: 'total', sortOrder: 'import', customOrder: [],
        codeMode: 'codes', orientation: 'codes-rows', descTitle: '', descSubtitle: '', descFootnote: '',
      } as unknown as DescriptivesSidebarProps['qa']} />)],
  ['Compare By', () => (
    <RelationshipsSidebar {...shared} setSrAnnouncement={vi.fn()}
      qa={{
        ...state, relView: 'comparisons', comparisonChartMode: 'table', comparisonPalette: 'default', comparisonPatterns: 'off',
        relTitle: '', relSubtitle: '', relFootnote: '', showEffectSize: true,
      } as unknown as RelationshipsSidebarProps['qa']} />)],
]

describe('#2267 — a grouping menu is called what is printed beside it', () => {
  it.each(SIDEBARS)('%s', (label, sidebar) => {
    render(<MemoryRouter>{sidebar()}</MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: /Chart Options/ }))
    const row = screen.getByRole('group', { name: label })
    expect(row).toHaveTextContent(label)
    expect(within(row).getByRole('option', { name: 'Track' })).toBeInTheDocument()  // the menu it is about
    expect(within(row).getByRole('combobox')).toHaveAccessibleName(label)
  })
})
