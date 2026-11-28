/**
 * #1735 (audit F-9) — a Mann–Whitney result carries no degrees of freedom, so `df` is
 * optional on the wire, and the statistic's label never prints one that is not there.
 */
import { describe, it, expect } from 'vitest'
import type { TestResult } from '@/lib/api'
import { testStatisticLabel } from './group-comparison-display'

const result = (test_type: string, df?: number | null, df2: number | null = null) =>
  ({ test_type, statistic: 1, df, df2, p: 0.5, effect_size: 0, effect_size_type: 'x' }) as unknown as TestResult

describe('#1735 — testStatisticLabel and an optional df', () => {
  it('names each test with the df it carries', () => {
    expect(testStatisticLabel(result('mann_whitney_u'))).toBe('U')
    expect(testStatisticLabel(result('kruskal_wallis', 2))).toBe('H(2)')
    expect(testStatisticLabel(result('one_way_anova', 2, 15))).toBe('F(2, 15)')
    expect(testStatisticLabel(result('independent_t_test', 13.84))).toBe('t(13.8)')
  })

  it('prints the bare symbol, never "(undefined)", when a df is absent', () => {
    for (const df of [undefined, null]) {
      expect(testStatisticLabel(result('kruskal_wallis', df))).toBe('H')
      expect(testStatisticLabel(result('one_way_anova', df))).toBe('F')
      expect(testStatisticLabel(result('independent_t_test', df))).toBe('t')
    }
  })
})
