/** #1329 (D51) — the sentence for groups a row shows and its tests leave out. */
import { describe, expect, it } from 'vitest'
import {
  T_TEST_MORE_THAN_TWO_GROUPS, testableGroupCount, tTestBlockedReason, untestedGroupsNote,
} from './untested-groups'

describe('untestedGroupsNote', () => {
  it('names one group', () => {
    expect(untestedGroupsNote(['C'])).toBe(
      'C has only one value, so it is shown without an SD and left out of the tests.')
  })

  it('names several, in the order the server sent', () => {
    expect(untestedGroupsNote(['West', 'North', 'East'])).toBe(
      'West, North and East have only one value each, so they are shown without an SD and left out of the tests.')
  })

  it('prefixes the variable when a table holds several rows', () => {
    expect(untestedGroupsNote(['C'], 'Wellbeing')).toMatch(/^Wellbeing: C has only one value/)
  })

  it('says nothing when nobody is left out or the payload predates the field', () => {
    expect(untestedGroupsNote([])).toBeNull()
    expect(untestedGroupsNote(undefined)).toBeNull()
    expect(untestedGroupsNote(null)).toBeNull()
  })
})

/** #1856 — whether the comparison panel offers *Welch's t-test*. */
describe('tTestBlockedReason', () => {
  const stats = (...ns: number[]) => ns.map((n, i) => ({ group: `G${i + 10}`, n }))
  const three = { group_stats: stats(5, 4, 6), untested_groups: [] }

  it('withholds it when every row has more than two testable groups', () => {
    expect(testableGroupCount(three)).toBe(3)
    expect(tTestBlockedReason([three])).toBe(T_TEST_MORE_THAN_TWO_GROUPS)
  })

  it('offers it with exactly two groups (the positive control)', () => {
    expect(tTestBlockedReason([{ group_stats: stats(5, 4), untested_groups: [] }])).toBeNull()
  })

  it('offers it when a third group is left out for holding one value (the server runs it)', () => {
    const row = { group_stats: stats(5, 4, 1), untested_groups: ['G12'] }
    expect(testableGroupCount(row)).toBe(2)
    expect(tTestBlockedReason([row])).toBeNull()
  })

  it('offers it when a third group holds no values for this variable', () => {
    expect(tTestBlockedReason([{ group_stats: stats(5, 4, 0), untested_groups: [] }])).toBeNull()
  })

  it('offers it while ANY row could run it — the table says why the others cannot', () => {
    const two = { group_stats: stats(5, 4, 0), untested_groups: [] }
    expect(tTestBlockedReason([three, two])).toBeNull()
    expect(tTestBlockedReason([three, three])).toBe(T_TEST_MORE_THAN_TWO_GROUPS)
  })

  it('makes no claim before a payload, or over one with no rows', () => {
    expect(tTestBlockedReason(undefined)).toBeNull()
    expect(tTestBlockedReason(null)).toBeNull()
    expect(tTestBlockedReason([])).toBeNull()
  })

  it('reads a payload that predates `untested_groups` as nobody left out', () => {
    expect(testableGroupCount({ group_stats: stats(5, 4, 6) })).toBe(3)
  })
})
