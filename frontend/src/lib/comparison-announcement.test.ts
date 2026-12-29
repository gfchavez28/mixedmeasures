/** Row 62 (3b) — the announcement reads a variable the app tests, not the one that forms the groups. */
import { describe, expect, it } from 'vitest'
import type { ComparisonRow } from '@/lib/api'
import { comparisonTestState } from './comparison-announcement'

const row = (test_type: string | null, test_omitted_reason: string | null = null) =>
  ({ test: test_type ? { test_type } : null, test_omitted_reason }) as unknown as ComparisonRow

describe('comparisonTestState', () => {
  it('passes over the variable that forms the groups, wherever it is listed', () => {
    const state = { kind: 'test', testType: 'one_way_anova' }
    expect(comparisonTestState({ rows: [row(null, 'forms_the_groups'), row('one_way_anova')] })).toEqual(state)
    expect(comparisonTestState({ rows: [row('one_way_anova'), row(null, 'forms_the_groups')] })).toEqual(state)
  })

  it('reads it when it is the only one, and any other refusal as before', () => {
    expect(comparisonTestState({ rows: [row(null, 'forms_the_groups')] })).toEqual({ kind: 'refused', reason: 'forms_the_groups' })
    expect(comparisonTestState({ rows: [row(null, 'more_than_two_groups'), row('one_way_anova')] }))
      .toEqual({ kind: 'refused', reason: 'more_than_two_groups' })
    expect(comparisonTestState({ rows: [] })).toBeNull()
  })
})
