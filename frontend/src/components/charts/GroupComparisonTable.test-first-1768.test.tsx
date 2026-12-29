/**
 * #1768 (the 2026-11-20 audit's CB-11) — with nine groups the comparison table put
 * each group's n, M and SD first (27 columns), so the statistic, the p and the effect
 * size started at x = 1688 in a 1440 px window, and the test's NAME was a footer line
 * below the fold (confirmed live 2026-11-20). The test's block now sits beside the
 * variable and the name heads the table, at every group count.
 *
 * The exported file keeps the report order (groups, then the test) — its values are
 * held to these cells by `lib/canvas-export-comparison-1423.test.tsx`.
 */
import { afterEach, describe, expect, it } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import type { ComparisonRow } from '@/lib/api'
import GroupComparisonTable from './GroupComparisonTable'

afterEach(cleanup)

const SIG = { show_05: true, show_01: true, show_001: true }
/** One variable tested, so nothing to adjust for (#1859). */
const ONE = { correction: 'holm', family_size: 1 }
const NINE = ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'G9']

function row(groups: string[], test: Record<string, unknown>): ComparisonRow {
  return {
    source_id: 1, source_type: 'column', label: 'Score', full_label: 'Score',
    group_stats: groups.map((g, i) => ({
      group: g, n: 10, mean: 2 + i, median: 2 + i, sd: 1, ci_lower: null, ci_upper: null, undefined_reason: null,
    })),
    test: {
      df: 8, df2: 81, effect_size: 0.4, effect_size_type: 'eta_squared', effect_size_label: 'large',
      omega_squared: 0.35, omega_squared_label: 'large', effect_size_ci_lower: null, effect_size_ci_upper: null,
      p: 0.0004, p_adjusted: 0.0004, post_hoc: null, statistic: 7.25, test_type: 'one_way_anova', ...test,
    },
    test_omitted_reason: null, untested_groups: [],
  } as unknown as ComparisonRow
}

/** The visible text of each cell of the first body row, in column order. */
function firstRowCells(container: HTMLElement): string[] {
  const tr = container.querySelector('tbody > tr')!
  return [...tr.querySelectorAll('td')].map(td => {
    const seen = td.cloneNode(true) as HTMLElement
    seen.querySelectorAll('.sr-only').forEach(s => s.remove())
    return (seen.textContent ?? '').trim()
  })
}

describe('#1768 — the test result is the first thing after the variable', () => {
  it('🔴 nine groups: F, p and the effect size are the first three cells, then the groups', () => {
    const { container } = render(<GroupComparisonTable groups={NINE} rows={[row(NINE, {})]} sigLevels={SIG} basis={ONE} />)
    const subHeaders = [...container.querySelectorAll('thead tr:nth-child(2) th')].map(th => th.textContent)
    expect(subHeaders.slice(0, 3)).toEqual(['F/t', 'p', 'ω²'])
    const colgroups = [...container.querySelectorAll('thead tr:first-child th[scope="colgroup"]')].map(th => th.textContent)
    expect(colgroups).toEqual(['Test', ...NINE])
    const cells = firstRowCells(container)
    expect(cells).toHaveLength(3 + 3 * NINE.length)
    expect(cells[0]).toBe('7.25')
    expect(cells[1]).toMatch(/^<\.001/)
    expect(cells[3]).toBe('10') // G1's n follows the test's three cells
  })

  it('🔴 the test\'s name heads the table, not the footer', () => {
    const { container } = render(<GroupComparisonTable groups={NINE} rows={[row(NINE, {})]} sigLevels={SIG} basis={ONE} />)
    const name = screen.getByTestId('comparison-test-name')
    expect(name).toHaveTextContent('One-way ANOVA')
    // above the table in document order
    const table = container.querySelector('table')!
    expect(name.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // and said once
    expect(screen.getAllByText('One-way ANOVA')).toHaveLength(1)
  })

  it('two groups: the Difference block (Δ, p, d) comes first too', () => {
    const groups = ['Men', 'Women']
    const { container } = render(
      <GroupComparisonTable
        groups={groups}
        rows={[row(groups, { test_type: 'independent_t_test', statistic: 3.85, df: 13.8, df2: null,
          effect_size: 1.89, effect_size_type: 'cohens_d', omega_squared: null, omega_squared_label: null })]}
        sigLevels={SIG} basis={ONE}
      />,
    )
    const colgroups = [...container.querySelectorAll('thead tr:first-child th[scope="colgroup"]')].map(th => th.textContent)
    expect(colgroups).toEqual(['Difference', 'Men', 'Women'])
    expect(screen.getByTestId('comparison-test-name')).toHaveTextContent("Welch's t-test (unequal variances)")
  })
})
