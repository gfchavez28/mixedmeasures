/**
 * Row 62 (3b) — the sentence saying who a comparison leaves out. `records-left-out.cases.json` is
 * read here and by `backend/tests/test_people_grouping_d410.py`, so the screen, the CSV and the R
 * script say the same words about the same count.
 */
import { describe, expect, it } from 'vitest'
import { describeUnavailable, unavailableLine } from './comparison-unavailable'
import { CODE_BLANK_NOTE, recordsLeftOutAcross, recordsLeftOutNote } from './records-left-out'
import cases from './records-left-out.cases.json'

describe('recordsLeftOutNote', () => {
  it.each(cases.map(c => [c.note, c.left_out] as const))('%s', (note, leftOut) => {
    expect(recordsLeftOutNote(leftOut)).toBe(note)
  })

  it('says nothing when the server sent nothing', () => {
    expect(recordsLeftOutNote(undefined)).toBeNull()
  })
})

describe('recordsLeftOutAcross — a chart’s variables each have their own count', () => {
  const out = (not_linked: number, no_value: number, of = 33, by_code = true) =>
    ({ records: not_linked + no_value, of, not_linked, no_value, variables: ['Trust (code)'], by_code })

  it('the one sentence where they agree, however many there are', () => {
    const one = out(3, 11)
    expect(recordsLeftOutAcross([one])).toBe(recordsLeftOutNote(one))
    expect(recordsLeftOutAcross([one, { ...one }, { ...one }])).toBe(recordsLeftOutNote(one))
  })

  it('the range where they do not', () => {
    expect(recordsLeftOutAcross([out(3, 11), out(0, 11, 20)])).toBe(
      'Between 11 and 14 records of each variable are in no group and left out: not linked to a participant, '
      + `or with no value for Trust (code). ${CODE_BLANK_NOTE}`)
    // As many left out of each, over different numbers of answers.
    expect(recordsLeftOutAcross([out(3, 0), out(3, 0, 30)])).toBe(
      '3 records of each variable are in no group and left out: not linked to a participant.')
    expect(recordsLeftOutAcross([out(1, 0), out(0, 0)])).toBe(
      'Up to 1 record of each variable is in no group and left out: not linked to a participant.')
  })

  it('the code’s note only where a code leaves a blank', () => {
    expect(recordsLeftOutAcross([out(0, 4, 33, false), out(0, 5, 33, false)])).not.toContain(CODE_BLANK_NOTE)
    expect(recordsLeftOutAcross([out(4, 0), out(5, 0)])).not.toContain(CODE_BLANK_NOTE)
  })

  it('nothing when nobody is left out, or the groups are the records’ own', () => {
    expect(recordsLeftOutAcross([out(0, 0), out(0, 0, 20)])).toBeNull()
    expect(recordsLeftOutAcross([])).toBeNull()
  })
})

const NOBODY_FINISHED = { records: 20, of: 20, not_linked: 0, no_value: 20, variables: ['Trust (code)'], by_code: true }
const WHO = recordsLeftOutNote(NOBODY_FINISHED)!

describe('an empty comparison by a person’s answer gives the true reason', () => {
  it('who was left out replaces "pick a variable from the same dataset"', () => {
    expect(describeUnavailable('no_group_values')!.detail).toMatch(/from the same dataset/)   // control
    const copy = describeUnavailable('no_group_values', NOBODY_FINISHED)!
    expect(copy.detail).toBe(WHO)
    expect(unavailableLine('no_group_values', NOBODY_FINISHED)).toBe(`${copy.title} ${WHO}`)
  })

  it('joins the reason where one group is left', () => {
    const plain = describeUnavailable('insufficient_groups')!
    expect(describeUnavailable('insufficient_groups', NOBODY_FINISHED)!.detail).toBe(`${plain.detail} ${WHO}`)
  })

  it('changes no other reason, and nothing when nobody was left out', () => {
    expect(describeUnavailable('rating_withheld_blind', NOBODY_FINISHED)).toEqual(describeUnavailable('rating_withheld_blind'))
    const everyone = { ...NOBODY_FINISHED, records: 0, no_value: 0 }
    expect(describeUnavailable('no_group_values', everyone)).toEqual(describeUnavailable('no_group_values'))
    expect(unavailableLine('no_group_values', everyone)).toBe(describeUnavailable('no_group_values')!.title)
    expect(unavailableLine(null, NOBODY_FINISHED)).toBeNull()
  })
})
