/**
 * #1757 AQ-17 / AQ-18 — the Quantitative R&C › Comparisons options.
 *
 * - AQ-17: *Bonferroni adjustment* sat under Comparisons' Annotations, but only the
 *   CORRELATION query reads it, so ticking it changed nothing on screen (it flipped
 *   a hidden Correlations setting). It is offered on Correlations alone.
 * - AQ-18: *Color Palette* is read by the dumbbell, box, Q–Q and grouped-bar outputs,
 *   never the Table (the default output) — and the section holds only it and *Patterns*,
 *   so with the Table the section is not offered.
 * - The *Patterns* option (2026-12-08): offered beside the palette where a legend keys the
 *   groups by colour — the grouped bars and the dumbbell — never on the one-colour box and
 *   Q–Q plots; on the dumbbell *With color* is greyed out with its reason.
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
    correction: 'holm',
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
    rcPatterns: 'off',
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

  it('Patterns: offered beside the palette on the grouped bars, and choosing one writes `rcPatterns`', () => {
    const setUrlParam = vi.fn()
    renderRc({ rcChartType: 'comparison_grouped_bar', setUrlParam })
    fireEvent.click(sectionButton(/^appearance/i)!)
    const trigger = screen.getByRole('combobox', { name: 'Patterns' })
    fireEvent.keyDown(trigger, { key: 'Enter' })
    fireEvent.click(screen.getByRole('option', { name: 'Black and white' }))
    expect(setUrlParam).toHaveBeenCalledWith('rcPatterns', 'bw')
  })

  it('Patterns: not on the box plot — it draws one colour, so there is nothing to tell apart', () => {
    renderRc({ rcChartType: 'comparison_box' })
    fireEvent.click(sectionButton(/^appearance/i)!)
    expect(screen.getByRole('combobox', { name: 'Color Palette' })).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Patterns' })).not.toBeInTheDocument()
  })

  it('Patterns on the dumbbell: With color greyed out, and said on the trigger while it is the value', () => {
    renderRc({ rcChartType: 'comparison_dumbbell', rcPatterns: 'color' })
    fireEvent.click(sectionButton(/^appearance/i)!)
    const trigger = screen.getByRole('combobox', { name: 'Patterns' })
    expect(trigger).toHaveAccessibleDescription(/draws nothing different on a dumbbell/)
    fireEvent.keyDown(trigger, { key: 'Enter' })
    expect(screen.getAllByRole('option').find(o => /With color/.test(o.textContent ?? ''))).toHaveAttribute('aria-disabled', 'true')
  })

  // AQ-17 took *Bonferroni adjustment* off this view because nothing here read it. The
  // comparison is corrected now (#1859), so the control is back, with what it can do.
  describe('AQ-17, turned round by #1859: *Correction* under Comparisons', () => {
    const open = (over: Partial<Props> = {}) => {
      const setUrlParam = vi.fn()
      renderRc({ rcView: 'comparisons', setUrlParam, ...over })
      fireEvent.click(sectionButton(/^annotations/i)!)
      return { setUrlParam, trigger: screen.getByRole('combobox', { name: 'Correction' }) }
    }

    it('counts variables, and offers Holm and None', () => {
      const { trigger } = open()
      expect(trigger).toHaveAccessibleDescription('Stars allow for how many variables are tested.')
      fireEvent.keyDown(trigger, { key: 'Enter' })
      expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual(['Holm', 'None'])
    })

    it('a Bonferroni held for a correlation is Holm here, and is not offered', () => {
      const { trigger } = open({ correction: 'bonferroni' })
      expect(trigger).toHaveTextContent('Holm')
      fireEvent.keyDown(trigger, { key: 'Enter' })
      expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual(['Holm', 'None'])
    })

    it('writes the setting the Correlations view reads', () => {
      const { trigger, setUrlParam } = open()
      fireEvent.keyDown(trigger, { key: 'Enter' })
      fireEvent.click(screen.getByRole('option', { name: 'None' }))
      expect(setUrlParam.mock.calls).toEqual([['bonferroni', ''], ['correction', 'none']])
    })
  })
})

describe('#1859 — R&C › Correlations says how its stars are corrected', () => {
  const open = (over: Partial<Props>) => {
    const setUrlParam = vi.fn()
    renderRc({ rcView: 'correlations', setUrlParam, ...over })
    return { setUrlParam, trigger: screen.getByRole('combobox', { name: 'Correction' }) }
  }
  const options = (trigger: HTMLElement) => {
    fireEvent.keyDown(trigger, { key: 'Enter' })
    return screen.getAllByRole('option').map(o => o.textContent)
  }

  it('Holm, with a line saying what it does', () => {
    const { trigger } = open({})
    expect(trigger).toHaveTextContent('Holm')
    expect(trigger).toHaveAccessibleDescription('Stars allow for how many pairs are tested.')
    expect(options(trigger)).toEqual(['Holm', 'None'])
  })

  it('Bonferroni is listed only while a saved chart or a link holds it', () => {
    const { trigger } = open({ correction: 'bonferroni' })
    expect(trigger).toHaveTextContent('Bonferroni')
    expect(options(trigger)).toEqual(['Holm', 'None', 'Bonferroni'])
  })

  it('choosing writes one setting and clears the other', () => {
    const { trigger, setUrlParam } = open({ correction: 'bonferroni' })
    fireEvent.keyDown(trigger, { key: 'Enter' })
    fireEvent.click(screen.getByRole('option', { name: 'None' }))
    expect(setUrlParam.mock.calls).toEqual([['bonferroni', ''], ['correction', 'none']])
  })
})
