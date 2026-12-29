/**
 * #1757 AL-13 / AL-14 — the qualitative Comparisons options offered *Color Palette*
 * and *Effect Size* whatever the Chart Mode, though only the Bar Chart reads the
 * palette (`QualComparisonBar`) and only the Table shows the effect size
 * (`QualComparisonTable`). Each is offered in its own mode only.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { MemoryRouter } from 'react-router'
import { RelationshipsSidebar, type RelationshipsSidebarProps } from './RelationshipsPanel'
import { DEFAULT_FORMATTING } from '@/lib/chart-data'
import { groupingVariables } from '@/test-support/grouping-variables'

afterEach(cleanup)

function renderSidebar(comparisonChartMode: 'table' | 'bar', setComparisonPatterns = vi.fn()) {
  const qa = {
    relView: 'comparisons', setRelView: vi.fn(),
    grouping: null, setGrouping: vi.fn(),
    comparisonChartMode, setComparisonChartMode: vi.fn(),
    comparisonPalette: 'default', setComparisonPalette: vi.fn(),
    comparisonPatterns: 'off', setComparisonPatterns,
    relTitle: '', setRelTitle: vi.fn(), relSubtitle: '', setRelSubtitle: vi.fn(),
    relFootnote: '', setRelFootnote: vi.fn(),
    showChartN: false, setShowChartN: vi.fn(),
    showEffectSize: true, setShowEffectSize: vi.fn(),
    formatting: DEFAULT_FORMATTING,
  } as unknown as RelationshipsSidebarProps['qa']
  render(<RelationshipsSidebar pid={1} qa={qa} demoFilters={[]} groupingVariables={groupingVariables()}
    setSrAnnouncement={vi.fn()} />, { wrapper: MemoryRouter })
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

  it('Patterns (2026-12-08): beside the palette with the Bar Chart, not the Table; choosing one sets it', () => {
    Element.prototype.scrollIntoView ??= vi.fn()
    const set = vi.fn()
    renderSidebar('bar', set)
    open(/appearance/i)
    const trigger = screen.getByRole('combobox', { name: 'Patterns' })
    fireEvent.keyDown(trigger, { key: 'Enter' })
    fireEvent.click(screen.getByRole('option', { name: 'With color' }))
    expect(set).toHaveBeenCalledWith('color')
    cleanup()
    renderSidebar('table')
    open(/appearance/i)
    expect(screen.queryByRole('combobox', { name: 'Patterns' })).not.toBeInTheDocument()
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
