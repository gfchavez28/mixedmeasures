/**
 * #2169 — what the qualitative bar chart says of its groups, from its own answer: 206 segments of
 * which 40 are in a group is what the audit saw on the bundled example, with four interviews marked.
 */
import { describe, expect, it } from 'vitest'
import type { SourceFrequenciesResponse } from '@/lib/api'
import { noGroupsLine, qualBarGroupsSaid, qualGroupCodeCount, qualGroupNames } from './qual-chart-groups'
import { CODE_BLANK_NOTE } from './records-left-out'

const PAY = 5
const group = (total: number, coded: number, count = 1) => ({
  total_segments: total, total_word_count: total, coded_segments: coded, code_counts: { [PAY]: { count, word_count: count } },
})
const source = (source_type: string, total: number, groups: Record<string, ReturnType<typeof group>> | null) =>
  ({ source_type, source_id: 1, source_label: 'S', total_segments: total, coded_segments: total, code_counts: {}, groups })
const answer = (sources: ReturnType<typeof source>[], over: Partial<SourceFrequenciesResponse> = {}) => ({
  codes: [], sources, totals: {}, group_by: null, group_by_column_id: 26, group_by_name: 'Pay (code)', group_by_code: true, ...over,
}) as unknown as SourceFrequenciesResponse

const SOME = answer([
  source('conversation', 150, { Applied: group(30, 12, 4) }),
  source('conversation', 50, { 'Not applied': group(10, 3, 0) }),
  source('observation', 6, null),                       // a clip has no person, so it is always left out
])

describe('some of it is in a group', () => {
  it('names the grouping and counts what is left out, whoever it is by', () => {
    expect(qualBarGroupsSaid(SOME, true)).toEqual({
      by: 'Grouped by Pay (code)',
      notes: ['166 of 206 segments are in no group and left out: not linked to a participant, '
        + `or with no value for Pay (code). ${CODE_BLANK_NOTE}`],
      unavailable: null,
      n: 15,                                            // the coded segments the bars count, not all 206
    })
  })

  it('answers are counted as answers, beside the segments', () => {
    const both = answer([source('conversation', 9, { A: group(8, 2) }), source('text_column', 7, { A: group(2, 1) })])
    expect(qualBarGroupsSaid(both, true).notes[0]).toMatch(/^1 of 9 segments and 5 of 7 answers are in no group/)
    const one = answer([source('text_column', 7, { A: group(7, 1) }), source('conversation', 9, { A: group(8, 2) })])
    expect(qualBarGroupsSaid(one, true).notes[0]).toMatch(/^1 of 9 segments is in no group/)
  })

  it('a grouping that is no code says nothing about marks (the control)', () => {
    const role = answer(SOME.sources as never, { group_by: 'role', group_by_column_id: null, group_by_name: 'Role', group_by_code: false })
    const said = qualBarGroupsSaid(role, true)
    expect(said.by).toBe('Grouped by Role')
    expect(said.notes[0]).toMatch(/no value for Role\.$/)
  })

  it('with everything in a group there is nothing to say under it', () => {
    expect(qualBarGroupsSaid(answer([source('conversation', 40, { A: group(30, 1), B: group(10, 1) })]), true).notes).toEqual([])
  })

  it('the groups and their counts are over every source', () => {
    const twice = answer([source('conversation', 9, { 10: group(1, 1, 2), 9: group(1, 1, 1) }), source('document', 9, { 10: group(1, 1, 3) })])
    expect(qualGroupNames(twice)).toEqual(['9', '10'])  // the label order, never the string's (#406)
    expect(qualGroupCodeCount(twice, PAY, '10')).toBe(5)
    expect(qualGroupCodeCount(twice, 99, '10')).toBe(0)
  })
})

describe('nothing is in a group', () => {
  it('🔴 a reason, never everyone’s bars', () => {
    const { unavailable, n } = qualBarGroupsSaid(answer([source('conversation', 6, null)]), true)
    expect(noGroupsLine(unavailable!)).toBe('None of these segments has a value for the grouping variable. '
      + `6 of 6 segments are in no group and left out: not linked to a participant, or with no value for Pay (code). ${CODE_BLANK_NOTE}`)
    expect(n).toBe(0)
  })

  it('names answers where there are only answers, and both where there are both', () => {
    const title = (...kinds: string[]) => qualBarGroupsSaid(answer(kinds.map(k => source(k, 3, null))), true).unavailable!.title
    expect(title('text_column')).toBe('None of these answers has a value for the grouping variable.')
    expect(title('document', 'text_column')).toBe('None of these segments or answers has a value for the grouping variable.')
  })
})

describe('nothing is said', () => {
  const nothing = { by: null, notes: [], unavailable: null, n: null }
  it('of a chart nobody grouped, of an earlier question’s answer, or before an answer', () => {
    expect(qualBarGroupsSaid(SOME, false)).toEqual(nothing)
    expect(qualBarGroupsSaid(answer(SOME.sources as never, { group_by_column_id: null }), true)).toEqual(nothing)
    expect(qualBarGroupsSaid(undefined, true)).toEqual(nothing)
  })

  it('an answer from before the server named its grouping still counts who is left out', () => {
    const said = qualBarGroupsSaid(answer(SOME.sources as never, { group_by_name: undefined, group_by_code: undefined }), true)
    expect(said.by).toBeNull()
    expect(said.notes[0]).toMatch(/no value for the grouping variable\.$/)
  })
})
