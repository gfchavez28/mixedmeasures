/**
 * #1859 (D413, D417) — a group comparison runs one test per chosen variable, so its stars read
 * a p adjusted for the list, in the table and in the strip under every other figure. The
 * variable's own p stays, unstarred, beside it: .022 with no star and no second number reads
 * as a mistake.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import type { ComparisonRow, TestResult } from '@/lib/api'
import ComparisonTestStrip from '@/components/analysis/ComparisonTestStrip'
import GroupComparisonTable from './GroupComparisonTable'

afterEach(cleanup)

const SIG = { show_05: true, show_01: true, show_001: true }
const GREEN = 'text-emerald-600'

const stats = (groups: string[]) => groups.map((group, i) => ({
  group, n: 12, mean: 3 + i, sd: 1, median: 3 + i, ci_lower: 2 + i, ci_upper: 4 + i, undefined_reason: null,
}))
const PAIRS = { post_hoc_method: 'tukey_hsd', comparisons: [
  { group_a: 'Lee, A', group_b: 'Moss', mean_diff: 1.67, p: 0.022, ci_lower: 0.21, ci_upper: 3.12 },
  { group_a: 'Lee, A', group_b: 'Okoro', mean_diff: 1.25, p: 0.103, ci_lower: -0.2, ci_upper: 2.7 },
] }
const anova = (p: number, p_adjusted: number): TestResult => ({
  test_type: 'one_way_anova', statistic: 4.28, df: 2, df2: 33, p, p_adjusted, effect_size: 0.2,
  effect_size_type: 'eta_squared', effect_size_label: 'large', omega_squared: 0.15, omega_squared_label: 'large',
  post_hoc: PAIRS, effect_size_ci_lower: null, effect_size_ci_upper: null, p_method: null,
})
const welch = (p: number, p_adjusted: number): TestResult => ({
  ...anova(p, p_adjusted), test_type: 'independent_t_test', statistic: -2.35, df: 27.7, df2: null, effect_size: -0.78,
  effect_size_type: 'cohens_d', effect_size_basis: 'pooled_sd', omega_squared: null, post_hoc: null,
  effect_size_ci_lower: -1.46, effect_size_ci_upper: -0.1,
})
const rank = (p: number, p_adjusted: number): TestResult => ({
  ...welch(p, p_adjusted), test_type: 'mann_whitney_u', statistic: 30, df: null, effect_size_type: 'rank_biserial_r',
  effect_size_basis: null, effect_size_ci_lower: null, effect_size_ci_upper: null, p_method: 'exact',
})
const row = (label: string, test: TestResult | null, groups: string[], reason: string | null = null): ComparisonRow => ({
  label, full_label: label, source_id: label.length, source_type: 'column', group_stats: stats(groups), test,
  test_omitted_reason: reason, untested_groups: [],
})

const THREE = ['Lee, A', 'Moss', 'Okoro']
const TWO = ['Permanent', 'Temporary']
const holm = (family_size: number) => ({ correction: 'holm', family_size })

/** One row's test cells, beside its name: the text and whether it is drawn as significant. */
function cells(name: string, count: number) {
  const tr = screen.getByRole('rowheader', { name }).closest('tr')!
  return within(tr).getAllByRole('cell').slice(0, count).map(td => ({ text: td.textContent, green: td.className.includes(GREEN) }))
}
const subHeads = () => [...document.querySelectorAll('thead tr:nth-child(2) th')].map(t => t.textContent)
const table = (groups: string[], rows: ComparisonRow[], basis: { correction: string; family_size: number }, nonparametric = false) =>
  render(<GroupComparisonTable groups={groups} rows={rows} sigLevels={SIG} basis={basis} nonparametric={nonparametric} postHocExpanded />)

describe('the table', () => {
  it.each([
    ['an ANOVA', THREE, anova, false, ['F/t', 'p', 'adjusted p', 'ω²']],
    ['a t-test', TWO, welch, false, ['Δ', 'p', 'adjusted p', 'd']],
    ['a rank test', TWO, rank, true, ['U', 'p', 'adjusted p', 'r']],
  ] as const)('%s: the star and its colour sit on the adjusted p, in a column of its own', (_n, groups, make, np, heads) => {
    table([...groups], [row('Kept', make(0.0004, 0.0012), [...groups]), row('Lost', make(0.022, 0.067), [...groups])], holm(3), np)
    expect(subHeads().slice(0, 4)).toEqual(heads)
    const method = np ? ' (exact p)' : ''
    expect(cells('Kept', 4).slice(1, 3)).toEqual([{ text: `<.001${method}`, green: false }, { text: '.001**', green: true }])
    expect(cells('Lost', 4).slice(1, 3)).toEqual([{ text: `.022${method}`, green: false }, { text: '.067', green: false }])
    expect(screen.getByText('* adjusted p < .05')).toBeDefined()
  })

  it.each([['one variable', holm(1)], ['no correction', { correction: 'none', family_size: 2 }]])(
    '%s: one p, starred, as it was', (_n, basis) => {
      table(THREE, [row('Only', anova(0.022, 0.022), THREE)], basis)
      expect(subHeads().slice(0, 4)).toEqual(['F/t', 'p', 'ω²', 'n'])
      expect(cells('Only', 2)[1]).toEqual({ text: '.022*', green: true })
      expect(screen.getByText('* p < .05')).toBeDefined()
    })

  it('every row is as wide as the heading: a test that did not run, and the Tukey block', () => {
    table(THREE, [row('Lost', anova(0.022, 0.067), THREE), row('Alike', null, THREE, 'no_variance')], holm(2))
    const wide = subHeads().length + 1
    expect(wide).toBe(1 + 4 + 9)
    const widths = [...document.querySelectorAll('table[aria-label="Group comparison statistics"] > tbody > tr')]
      .map(tr => [...tr.children].reduce((n, c) => n + (c as HTMLTableCellElement).colSpan, 0))
    expect(widths).toEqual([wide, wide, wide])
    expect(cells('Alike', 4).map(c => c.text?.slice(0, 1))).toEqual(['—', '—', '—', '—'])
    const top = [...document.querySelectorAll('thead tr:first-child th')].slice(1, 2).map(t => (t as HTMLTableCellElement).colSpan)
    expect(top).toEqual([4])
  })

  it('the pairs stay open under a variable that lost its star, and say what their p allows for', () => {
    table(THREE, [row('Lost', anova(0.022, 0.067), THREE), row('Never', anova(0.2, 0.2), THREE)], holm(2))
    expect(screen.getAllByRole('button', { name: /Tukey HSD post-hoc \(1 of 2 pairs significant\)/ })).toHaveLength(1)
    expect(screen.getByText(/p adjusted for this variable.s pairs only/)).toBeDefined()
  })

  it('says once, under the table, what was done, counting what could not be tested', () => {
    table(TWO, [row('A', welch(0.01, 0.02), TWO), row('B', welch(0.2, 0.2), TWO), row('C', null, TWO, 'no_variance')], holm(2))
    const note = screen.getAllByTestId('comparison-method-note')
    expect(note).toHaveLength(1)
    expect(note[0].textContent).toMatch(/^p is adjusted across the 2 variables tested \(Holm\).*The interval of d is not adjusted\. 1 more could not be tested/)
  })
})
describe('the interval in the sentence', () => {
  it('is named only where the effect size has one: ω² carries none', () => {
    table(THREE, [row('A', anova(0.01, 0.02), THREE), row('B', anova(0.2, 0.2), THREE)], holm(2))
    const note = screen.getByTestId('comparison-method-note').textContent
    expect(note).toMatch(/^p is adjusted across the 2/)
    expect(note).not.toContain('interval')
  })
})

describe('the strip under every other figure', () => {
  const strip = (rows: ComparisonRow[], basis: { correction: string; family_size: number }) =>
    render(<ComparisonTestStrip rows={rows} sigLevels={SIG} basis={basis} />).container

  it('one of five variables on its own still reads the list it belongs to', () => {
    // A box or Q–Q plot hands the strip ONE row; the count is the payload's.
    const c = strip([row('Belonging', welch(0.026, 0.104), TWO)], holm(5))
    expect(c.textContent).toContain('p = .026adjusted p = .104d (pooled SD)')
    expect(c.querySelector(`.${GREEN}`)).toBeNull()
  })

  it('the star sits on the adjusted p', () => {
    const c = strip([row('Trust', welch(0.0001, 0.0005), TWO)], holm(5))
    expect(c.querySelector(`.${GREEN}`)?.textContent).toBe('adjusted p < .001***')
    expect(c.textContent).toContain('p < .001adjusted')          // and none on the variable's own
  })

  it('one test has one p, and it keeps its star', () => {
    const c = strip([row('Trust', welch(0.026, 0.026), TWO)], holm(1))
    expect(c.querySelector(`.${GREEN}`)?.textContent).toBe('p = .026*')
    expect(c.textContent).not.toContain('adjusted')
  })

  it('counts significant pairs only under a variable that has its star', () => {
    expect(strip([row('Kept', anova(0.001, 0.004), THREE)], holm(3)).textContent).toContain('1 of 2 pairs significant')
    cleanup()
    expect(strip([row('Lost', anova(0.022, 0.067), THREE)], holm(3)).textContent).not.toContain('pairs significant')
  })

  it('wraps between figures, never inside one (the Canvas is 618 px wide)', () => {
    const line = strip([row('Trust', welch(0.026, 0.104), TWO)], holm(5)).querySelector('.font-mono')!
    expect(line.className).toContain('flex-wrap')
    expect([...line.children].slice(1, 4).every(s => s.className.includes('whitespace-nowrap'))).toBe(true)
  })
})
