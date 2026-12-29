/**
 * #1910 (d) — an omitted test's cells say the reason ONCE.
 *
 * `OmittedTestCells` put the sentence in each of the three cells' `title` and in the first
 * cell's `sr-only` text, so Chrome's tree carried it as the first cell's NAME and its
 * DESCRIPTION, the other two cells' descriptions, and — for #1856's refusal — #1887's note below
 * the table: five times (name-sweep run 20). The hover words now sit on an `aria-hidden` span
 * around each "—" (#1261's shape): a sighted reader still hovers the dash, the tree carries the
 * sentence in the first cell only.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'

import GroupComparisonTable from './GroupComparisonTable'
import type { ComparisonRow } from '@/lib/api'
import { NO_VALUE, describeUndefined } from '@/lib/stat-format'

afterEach(cleanup)

const SIG = { show_05: true, show_01: true, show_001: true }
/** One variable tested, so nothing to adjust for (#1859). */
const ONE = { correction: 'holm', family_size: 1 }
const GROUPS = ['School 10', 'School 11', 'School 12']
const gs = (group: string) => ({ group, n: 5, mean: 5, sd: 1, median: 5, ci_lower: null, ci_upper: null, undefined_reason: null })

const omitted = (reason: string) => ({
  label: 'Post_Score', full_label: 'Post_Score', source_id: 1, source_type: 'column',
  group_stats: GROUPS.map(gs), test: null, test_omitted_reason: reason, untested_groups: [],
  variance_homogeneity: null, qq: null,
}) as unknown as ComparisonRow

/** The cells whose drawn text is the dash: the omitted test's three. */
function dashCells(): HTMLTableCellElement[] {
  return Array.from(document.querySelectorAll('tbody td')).filter(
    td => td.querySelector('span[aria-hidden="true"]')?.textContent === NO_VALUE,
  ) as HTMLTableCellElement[]
}

describe.each(['more_than_two_groups', 'insufficient_n'])('#1910 (d) — a test omitted for %s', reason => {
  const sentence = describeUndefined(reason)!

  it('draws three dashes, each hovering the sentence, none a description', () => {
    render(<GroupComparisonTable groups={GROUPS} rows={[omitted(reason)]} sigLevels={SIG} basis={ONE} />)
    const cells = dashCells()
    expect(cells).toHaveLength(3)                     // population: the three test cells
    for (const td of cells) {
      expect(td).not.toHaveAttribute('title')
      expect(td.querySelector('span[aria-hidden="true"]')).toHaveAttribute('title', sentence)
      expect(td).toHaveAccessibleDescription('')
    }
  })

  it('the sentence is in the tree once among the cells — the first cell’s own text', () => {
    render(<GroupComparisonTable groups={GROUPS} rows={[omitted(reason)]} sigLevels={SIG} basis={ONE} />)
    const cells = dashCells()
    const exposed = cells.filter(td => (td.querySelector('.sr-only')?.textContent ?? '').includes(sentence))
    expect(exposed).toEqual([cells[0]])
  })
})
