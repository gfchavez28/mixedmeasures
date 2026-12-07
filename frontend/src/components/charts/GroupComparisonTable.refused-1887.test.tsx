/**
 * #1887 (1.8.1) — the TABLE chart says a refused Welch's t-test (#1856's `more_than_two_groups`)
 * as visible text below itself.
 *
 * The strip under the other four comparison figures says it since #1876; the table, the default
 * chart type, printed "— — —" and kept the sentence in the cells' hover `title` and `sr-only`
 * text — so the default view said nothing to a keyboard user, and the Canvas's Word image of the
 * table (captured from the same component) said nothing at all, while 1.8.1's note says the table
 * says why. Found by the 2026-12-06e `/ux-audit` on the example (Post_Score by School).
 *
 * Scope (pinned below): ONLY this refusal, decided by `lib/untested-groups.ts::isStatedRefusal`,
 * which the strip asks too. A test left out for another reason keeps the cells' hover text only.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'

import GroupComparisonTable from './GroupComparisonTable'
import type { ComparisonRow, TestResult } from '@/lib/api'
import { describeUndefined } from '@/lib/stat-format'

afterEach(cleanup)

const SIG = { show_05: true, show_01: true, show_001: true }
const GROUPS = ['School 10', 'School 11', 'School 12']
const REFUSAL = describeUndefined('more_than_two_groups')!

const gs = (group: string, n: number) => ({
  group, n, mean: 5, sd: n > 1 ? 1 : null, median: 5, ci_lower: null, ci_upper: null, undefined_reason: null,
})

function row(over: Partial<ComparisonRow> & { label: string; source_id: number }): ComparisonRow {
  return {
    full_label: over.label, source_type: 'column',
    group_stats: GROUPS.map(g => gs(g, 5)),
    test: null, test_omitted_reason: null, untested_groups: [],
    variance_homogeneity: null, qq: null,
    ...over,
  } as unknown as ComparisonRow
}

const anova: TestResult = {
  test_type: 'one_way_anova', statistic: 5.91, df: 2, df2: 12, p: 0.016,
  effect_size: 0.5, effect_size_type: 'eta_squared', effect_size_label: 'large',
  omega_squared: 0.4, omega_squared_label: 'large', post_hoc: null,
  effect_size_ci_lower: null, effect_size_ci_upper: null,
} as unknown as TestResult

const refusedA = row({ label: 'Post_Score', source_id: 1, test_omitted_reason: 'more_than_two_groups' })
const refusedB = row({ label: 'Pre_Score', source_id: 2, test_omitted_reason: 'more_than_two_groups' })
const tested = row({ label: 'Other', source_id: 3, test: anova })

function notesText(): string | null {
  return screen.queryByTestId('stated-refusal-notes')?.textContent ?? null
}

function renderTable(rows: ComparisonRow[]) {
  return render(<GroupComparisonTable groups={GROUPS} rows={rows} sigLevels={SIG} />)
}

describe('#1887 — the table says a refused t-test as visible text', () => {
  it('positive control: the server sends a sentence for the refusal', () => {
    expect(REFUSAL).toMatch(/compares two groups/)
  })

  it('one refused row: the sentence once, below the table, outside any sr-only span', () => {
    renderTable([refusedA])
    const notes = screen.getByTestId('stated-refusal-notes')
    expect(notes.textContent).toBe(REFUSAL)
    expect(notes.closest('.sr-only')).toBeNull()
    expect(notes.closest('table')).toBeNull()
  })

  it('every row refused: the sentence ONCE, unlabelled (it is about all of them)', () => {
    renderTable([refusedA, refusedB])
    const notes = screen.getByTestId('stated-refusal-notes')
    expect(notes.querySelectorAll('p')).toHaveLength(1)
    expect(notes.textContent).toBe(REFUSAL)
  })

  it('a refused row beside a tested one: the refused row is named, the tested one is not', () => {
    renderTable([tested, refusedA])
    const notes = screen.getByTestId('stated-refusal-notes')
    expect(notes.querySelectorAll('p')).toHaveLength(1)
    expect(notes.textContent).toBe(`Post_Score: ${REFUSAL}`)
    expect(notes.textContent).not.toContain('Other')
  })

  it('the cells keep their own reading: "—" with the sentence in the first cell\'s sr-only text', () => {
    renderTable([refusedA])
    const srOnly = Array.from(document.querySelectorAll('table .sr-only')).map(n => n.textContent?.trim())
    expect(srOnly).toContain(REFUSAL)
  })
})

describe('#1887 — scope: only the stated refusal is said below the table', () => {
  it.each(['insufficient_n', 'no_variance'])('a test omitted for %s adds no note', reason => {
    renderTable([row({ label: 'Post_Score', source_id: 1, test_omitted_reason: reason })])
    expect(notesText()).toBeNull()
  })

  it('a row with no reason adds no note', () => {
    renderTable([row({ label: 'Post_Score', source_id: 1 })])
    expect(notesText()).toBeNull()
  })

  it('a tested row adds no note', () => {
    renderTable([tested])
    expect(notesText()).toBeNull()
  })
})
