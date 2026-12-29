import { describe, expect, it } from 'vitest'
import type { ComparableDataset } from '@/lib/api'
import { groupSizes, notComparableLines, tooSmallNote } from './comparable-scores'

const ds = (dataset_id: number, over: Partial<ComparableDataset> = {}): ComparableDataset => ({
  dataset_id, score_ids: [dataset_id * 10], reason: null, groups: [], group_count: 0, single: [], ...over,
})
const name = (id: number) => `Survey ${id}`

describe('what the score chooser says (row 62, D407)', () => {
  it('gives each group its size, and counts the ones it does not name', () => {
    const groups = [{ name: 'Applied', records: 1600 }, { name: 'Not applied', records: 6 }]
    expect(groupSizes({ groups, group_count: 2 })).toBe('Applied 1,600 · Not applied 6')
    expect(groupSizes({ groups, group_count: 3 })).toBe('Applied 1,600 · Not applied 6 · 1 more group')
  })
  it('says when a group of one leaves no test to run, and nothing otherwise', () => {
    expect(tooSmallNote({ single: [] })).toBeNull()
    expect(tooSmallNote({ single: ['Applied'] })).toBe('Applied has one record, so there is no t-test.')
    expect(tooSmallNote({ single: ['9', '10'] })).toBe('9 and 10 have one record, so there is no t-test.')
  })
  it('says each reason once, over the datasets it is true of', () => {
    expect(notComparableLines([
      ds(1), ds(2, { reason: 'not_linked' }), ds(3, { reason: 'not_linked' }), ds(4, { reason: 'other_dataset' }),
      ds(5, { reason: 'no_answer' }), ds(6, { reason: 'one_group', groups: [{ name: 'Applied', records: 8 }], group_count: 1 }),
      ds(7, { reason: 'one_group', groups: [{ name: 'Applied', records: 1 }], group_count: 1 }),
    ], name)).toEqual([
      'Survey 6: all 8 records are “Applied”, so there is nothing to compare.',
      'Survey 7: the one record is “Applied”, so there is nothing to compare.',
      'Survey 5: nobody in it has a value yet.',
      'Survey 2 and Survey 3 have no records linked to participants.',
      'Survey 4 needs a grouping variable of its own.',
    ])
  })
  it('stays short over many datasets', () => {
    const many = (reason: 'one_group' | 'not_linked') => Array.from({ length: 40 }, (_, i) =>
      ds(i + 1, { reason, groups: [{ name: 'No', records: 5 }], group_count: 1 }))
    expect(notComparableLines(many('one_group'), name)).toHaveLength(4)
    expect(notComparableLines(many('one_group'), name)[3]).toBe('37 more datasets have one group only.')
    expect(notComparableLines(many('not_linked'), name)).toEqual([
      'Survey 1, Survey 2, Survey 3 and 37 more have no records linked to participants.'])
  })
})
