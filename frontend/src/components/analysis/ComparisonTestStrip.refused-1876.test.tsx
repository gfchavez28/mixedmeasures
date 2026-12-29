/**
 * #1876 (1.8.1) — the test strip under the dumbbell, grouped bar, box and Q–Q charts says a
 * REFUSED Welch's t-test (#1856's `more_than_two_groups`) as "—" with the server's sentence.
 *
 * It filtered every row without a test out, so on every comparison figure but the table the
 * refused row vanished with no word — while 1.8.1's note said each figure shows "—" with the
 * reason. The Canvas embeds mount the same strip (`ComparisonChartRouter`) inside the capture
 * root, so the PNG a Word, HTML or PDF export carries says it too.
 *
 * Scope (pinned below): ONLY this refusal. A test left out for another reason predates 1.8.1
 * and stays out of the strip, as before.
 */
import { describe, it, expect, afterEach } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, render } from '@testing-library/react'
import type { ComparisonRow } from '@/lib/api'
import ComparisonTestStrip from './ComparisonTestStrip'
import { describeUndefined, NO_VALUE } from '@/lib/stat-format'

afterEach(cleanup)

const sig = { show_05: true, show_01: true, show_001: true }
/** One variable tested, so nothing to adjust for (#1859). */
const ONE = { correction: 'holm', family_size: 1 }
const gs = (group: string, n: number) => ({
  group, n, mean: n ? 5 : null, sd: n > 1 ? 1 : null, median: n ? 5 : null,
  ci_lower: null, ci_upper: null, undefined_reason: null,
})

const REFUSAL = describeUndefined('more_than_two_groups')!

function row(over: Partial<ComparisonRow> & { label: string; source_id: number }): ComparisonRow {
  return {
    full_label: over.label, source_type: 'column',
    group_stats: [gs('School 10', 5), gs('School 11', 5), gs('School 12', 5)],
    test: null, test_omitted_reason: null, untested_groups: [],
    variance_homogeneity: null, qq: null,
    ...over,
  } as unknown as ComparisonRow
}

const refused = row({ label: 'Post_Score', source_id: 1, test_omitted_reason: 'more_than_two_groups' })
const tested = row({
  label: 'Other', source_id: 2,
  group_stats: [gs('School 10', 5), gs('School 11', 5), gs('School 12', 1)],
  untested_groups: ['School 12'],
  test: {
    test_type: 'independent_t_test', statistic: -4.6, p: 0.002, p_adjusted: 0.002, df: 7.9,
    effect_size: -2.9, effect_size_type: 'cohens_d', effect_size_label: 'large',
    effect_size_ci_lower: null, effect_size_ci_upper: null, df2: null, post_hoc: null,
    omega_squared: null, p_method: null, effect_size_basis: 'pooled_sd',
  } as unknown as ComparisonRow['test'],
})

describe('#1876 — a refused t-test on the figures that are not the table', () => {
  it('positive control: the server sends a sentence for the refusal', () => {
    expect(REFUSAL).toMatch(/compares two groups/)
  })

  it('a strip of one refused row names it, prints "—" and the reason', () => {
    const { container } = render(<ComparisonTestStrip rows={[refused]} sigLevels={sig} basis={ONE} />)
    expect(container.textContent).toContain('Post_Score')
    expect(container.textContent).toContain(NO_VALUE)
    expect(container.textContent).toContain(REFUSAL)
  })

  it('beside a tested row, both are there, each with its own line', () => {
    const { container } = render(<ComparisonTestStrip rows={[refused, tested]} sigLevels={sig} basis={ONE} />)
    const text = container.textContent ?? ''
    expect(text).toContain('Post_Score')
    expect(text).toContain(REFUSAL)
    expect(text).toContain('Other')
    expect(text).toMatch(/t\(7\.9\)/)
    // The refusal's sentence is said once, for its own row, not under the tested one.
    expect(text.split(REFUSAL)).toHaveLength(2)
  })

  it('the name carries its full label for a clipped variable', () => {
    const long = row({
      label: 'Post…', full_label: 'Post_Score_after_the_intervention', source_id: 3,
      test_omitted_reason: 'more_than_two_groups',
    })
    const { getByText } = render(<ComparisonTestStrip rows={[long]} sigLevels={sig} basis={ONE} />)
    expect(getByText('Post…')).toHaveAttribute('title', 'Post_Score_after_the_intervention')
  })
})

describe('#1876 scope — every other omitted test stays out of the strip, as before 1.8.1', () => {
  it('a row with no test for too few values renders nothing on its own', () => {
    const thin = row({ label: 'Thin', source_id: 4, test_omitted_reason: 'insufficient_n' })
    const { container } = render(<ComparisonTestStrip rows={[thin]} sigLevels={sig} basis={ONE} />)
    expect(container.textContent).toBe('')
  })

  it('…and beside a tested row it is absent while the tested row shows', () => {
    const flat = row({ label: 'Flat', source_id: 5, test_omitted_reason: 'no_variance' })
    const { container } = render(<ComparisonTestStrip rows={[flat, tested]} sigLevels={sig} basis={ONE} />)
    expect(container.textContent).not.toContain('Flat')
    expect(container.textContent).not.toContain(describeUndefined('no_variance')!)
    expect(container.textContent).toContain('Other')
  })

  it('a row with no test and no reason renders nothing', () => {
    const bare = row({ label: 'Bare', source_id: 6 })
    const { container } = render(<ComparisonTestStrip rows={[bare]} sigLevels={sig} basis={ONE} />)
    expect(container.textContent).toBe('')
  })
})
