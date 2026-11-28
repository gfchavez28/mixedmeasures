/**
 * #1757 AL-13 / AL-14 — the qualitative Comparisons options offered *Color Palette*
 * and *Effect Size* whatever the Chart Mode, though only the Bar Chart reads the
 * palette (`QualComparisonBar`) and only the Table shows the effect size
 * (`QualComparisonTable`). Each is offered in its own mode only.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { RelationshipsSidebar, type RelationshipsSidebarProps } from './RelationshipsPanel'
import { DEFAULT_FORMATTING } from '@/lib/chart-data'

afterEach(cleanup)

function renderSidebar(comparisonChartMode: 'table' | 'bar') {
  const qa = {
    relView: 'comparisons', setRelView: vi.fn(),
    groupBy: null, setGroupBy: vi.fn(),
    comparisonChartMode, setComparisonChartMode: vi.fn(),
    comparisonPalette: 'default', setComparisonPalette: vi.fn(),
    relTitle: '', setRelTitle: vi.fn(), relSubtitle: '', setRelSubtitle: vi.fn(),
    relFootnote: '', setRelFootnote: vi.fn(),
    showChartN: false, setShowChartN: vi.fn(),
    showEffectSize: true, setShowEffectSize: vi.fn(),
    formatting: DEFAULT_FORMATTING,
  } as unknown as RelationshipsSidebarProps['qa']
  render(<RelationshipsSidebar qa={qa} demoFilters={[]} setSrAnnouncement={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: /Chart Options/ }))
}

const open = (section: RegExp) => fireEvent.click(screen.getByRole('button', { name: section }))

describe('#1757 — each Comparisons option in the mode that reads it', () => {
  it('AL-13: Color Palette with the Bar Chart, not the Table', () => {
    renderSidebar('bar')
    open(/appearance/i)
    expect(screen.getByRole('combobox', { name: 'Color Palette' })).toBeInTheDocument()
    cleanup()
    renderSidebar('table')
    open(/appearance/i)
    expect(screen.queryByRole('combobox', { name: 'Color Palette' })).not.toBeInTheDocument()
  })

  it('AL-14: Effect Size with the Table, not the Bar Chart', () => {
    renderSidebar('table')
    open(/annotations/i)
    expect(screen.getByRole('checkbox', { name: /Effect Size/ })).toBeInTheDocument()
    cleanup()
    renderSidebar('bar')
    open(/annotations/i)
    expect(screen.queryByRole('checkbox', { name: /Effect Size/ })).not.toBeInTheDocument()
    // …and Chart N stays: both modes draw it.
    expect(screen.getByRole('checkbox', { name: /Chart N/ })).toBeInTheDocument()
  })
})
