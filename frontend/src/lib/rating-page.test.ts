/** The Ratings page's address, counts and words (`rating-choices`, `rating-tally`, `rating-words`; #1949). */
import { describe, it, expect } from 'vitest'
import { ratingEntry } from '@/test-support/rating-server'
import { filterKey, ratingChoices, ratingFilter } from './rating-choices'
import { afterSave, takeAnswer, viewCounts, type RatingAnswer, type RatingTally } from './rating-tally'
import { clock, closedWords, ratingsInWords, secondLookSentences, sourceLink, whyNotRatable } from './rating-words'

describe('the address', () => {
  it('reads what it can and leaves out what is not a view or a code', () => {
    const read = (s: string) => ratingChoices(new URLSearchParams(s))
    expect(read('view=rated&code=9&search=a b&second=1')).toEqual({ view: 'rated', codeId: 9, search: 'a b', secondLook: true })
    expect(read('view=done&code=9x&second=yes')).toEqual({ view: null, codeId: null, search: '', secondLook: false })
    expect(read('code=0').codeId).toBeNull()
  })

  it('a space typed after a word is the same question', () => {
    const asked = (search: string) => filterKey(ratingFilter({ view: 'all', codeId: null, search, secondLook: false }, 'all'))
    expect(asked('refresher ')).toBe(asked('refresher'))
    expect(asked('refresher s')).not.toBe(asked('refresher'))
  })

  it('🔴 every part of the question is in its key, or a late answer to one is taken for another', () => {
    const one = { view: 'rated', codeId: 7, search: 'a', secondLook: false } as const
    const keys = [one, { ...one, view: 'all' as const }, { ...one, codeId: 9 }, { ...one, search: 'b' }, { ...one, secondLook: true }]
      .map(filterKey)
    expect(new Set(keys).size).toBe(5)
  })

  it('the walk is never narrowed to a second look, nor is a page that has not opened on a view', () => {
    const choices = { view: null, codeId: null, search: '', secondLook: true }
    expect(ratingFilter(choices, 'unrated').secondLook).toBe(false)
    expect(ratingFilter(choices, null)).toEqual({ view: 'unrated', codeId: null, search: '', secondLook: false })
    expect(ratingFilter(choices, 'rated').secondLook).toBe(true)
  })
})

describe('the counts', () => {
  const answer = (over: Partial<RatingAnswer> = {}): RatingAnswer => ({
    asked: 10, codeId: null, search: '', entries: [], total: 0, truncated: false, next_after: null,
    per_code: [{ code_id: 7, code_name: 'A', outstanding: 3, rated: 2 }, { code_id: 9, code_name: 'B', outstanding: 1, rated: 0 }],
    second_looks: { unrated: 1, rated: 2, all: 3 }, not_ratable: [], ...over,
  })

  it('one code’s, or everybody’s, and the two add up', () => {
    expect(viewCounts(answer().per_code, 7)).toEqual({ unrated: 3, rated: 2, all: 5 })
    expect(viewCounts(answer().per_code, null)).toEqual({ unrated: 4, rated: 2, all: 6 })
    expect(viewCounts(answer().per_code, 12)).toEqual({ unrated: 0, rated: 0, all: 0 })
  })

  it('🔴 the later answer to one question wins; an answer to another question always does', () => {
    const tally = takeAnswer(null, answer({ asked: 20 }))
    expect(takeAnswer(tally, answer({ asked: 10 }))).toBe(tally)
    expect(takeAnswer(tally, answer({ asked: 20 }))).toBe(tally)       // or a rating counted since is lost
    expect(takeAnswer(tally, answer({ asked: 30 })).asked).toBe(30)
    expect(takeAnswer(tally, answer({ asked: 10, search: 'x' })).search).toBe('x')
    expect(takeAnswer(tally, answer({ asked: 10, codeId: 9 })).codeId).toBe(9)
  })

  it.each([
    ['rated for the first time', { wasRated: false, isRated: true, hadSecondLook: false }, [2, 3], [1, 2, 3]],
    ['changed', { wasRated: true, isRated: true, hadSecondLook: false }, [3, 2], [1, 2, 3]],
    ['cleared', { wasRated: true, isRated: false, hadSecondLook: false }, [4, 1], [1, 2, 3]],
    ['a rated one settled', { wasRated: true, isRated: true, hadSecondLook: true }, [3, 2], [1, 1, 2]],
    ['a waiting one settled', { wasRated: false, isRated: true, hadSecondLook: true }, [2, 3], [0, 2, 2]],
  ])('one %s', (_name, change, [outstanding, rated], [unrated, second, all]) => {
    const after: RatingTally = afterSave(takeAnswer(null, answer()), { codeId: 7, ...change })
    expect(after.perCode).toEqual([
      { code_id: 7, code_name: 'A', outstanding, rated }, { code_id: 9, code_name: 'B', outstanding: 1, rated: 0 },
    ])
    expect(after.secondLooks).toEqual({ unrated, rated: second, all })
  })
})

describe('the words', () => {
  it('numbers', () => {
    expect([[], [0], [-1, 1], [1, 2, 3]].map(ratingsInWords)).toEqual(['', '0', '−1 and 1', '1, 2 and 3'])
    expect([0, 12.9, 134, 3725].map(clock)).toEqual(['0:00', '0:12', '2:14', '1:02:05'])
  })

  it('why an entry needs a second look; both reasons can hold', () => {
    expect(secondLookSentences(ratingEntry({ rating: 1 }))).toEqual([])
    const both = secondLookSentences(ratingEntry({ group_ratings: [-1, 0, 1], other_copy_ratings: [0] }))
    expect(both).toHaveLength(2)
    expect(both[0]).toMatch(/hold 3 of your ratings, −1, 0 and 1\./)
    expect(both[1]).toBe('A merged copy of your coding rated this 0. Yours was kept: choose a number to settle it.')
    expect(secondLookSentences(ratingEntry({ other_copy_ratings: [0] }))[0]).not.toMatch(/kept/)
  })

  it('why a kept rating cannot be rated now', () => {
    expect(whyNotRatable({ is_active: true, has_scale: false })).toBe('has no rating scale')
    expect(whyNotRatable({ is_active: false, has_scale: true })).toBe('is inactive')
    expect(whyNotRatable({ is_active: false, has_scale: false })).toBe('is inactive and has no rating scale')
  })

  it('a closed entry starts near a match that is far in, and is left alone otherwise', () => {
    const long = `${'before '.repeat(40)}needle ${'after '.repeat(10)}`
    expect(closedWords(long, 'needle')).toMatch(/^\.\.\.before .*needle/)
    expect(closedWords(long, 'needle').indexOf('needle')).toBeLessThan(80)
    expect(closedWords(`needle ${long}`, 'needle')).toBe(`needle ${long}`)
    expect(closedWords(long, '')).toBe(long)
    expect(closedWords(long, 'nowhere')).toBe(long)
  })

  it('a link to where each kind is coded', () => {
    const link = (over: Parameters<typeof ratingEntry>[0]) => sourceLink(1, ratingEntry({ source_id: 3, segment_id: 51, ...over }))
    expect(link({ source_type: 'conversation' })).toEqual({ to: '/projects/1/conversations/3?segment=51', label: 'Open in the conversation' })
    expect(link({ source_type: 'document' })).toEqual({ to: '/projects/1/documents/3?segment=51', label: 'Open in the document' })
    expect(link({ source_type: 'observation' })).toEqual({ to: '/projects/1/observations/3?clip=51', label: 'Open in the observation' })
    expect(link({ source_type: 'column', segment_id: null, dataset_value_id: 8 }))
      .toEqual({ to: '/projects/1/datasets/text-coding?columns=3', label: 'Open in Text Coding' })
  })
})
