/** #1608 — the line a blind coder reads where the participant table's rating columns were left out. */
import { describe, it, expect } from 'vitest'
import * as words from '@/lib/blind-rating-columns'
import { withheldRatingColumnsNotice } from '@/lib/blind-rating-columns'
import { describeUnavailable } from '@/lib/comparison-unavailable'

/** Row 62 — these sentences now stand beside a code variable, which may hold one colleague's
 *  coding: "combines every coder's ratings" would be false of it twice over. */
describe('every sentence is true of a code variable too (row 62)', () => {
  it('names no score or rating, and no "every coder"', () => {
    const said = Object.entries(words).flatMap(([name, w]) =>
      typeof w === 'string' ? [w]
        : name === 'withheldAttributionNote' ? [words.withheldAttributionNote('Band')]
        : /Notice$/.test(name) ? [1, 2].map(n => (w as (n: number, m?: number) => string | null)(n, 0))
        : []).filter((s): s is string => typeof s === 'string')
    said.push(...Object.values(describeUnavailable('rating_withheld_blind')!) as string[])
    expect(said.length).toBeGreaterThanOrEqual(10)
    // A variable GROUP's score is its own (the mean of its members), so that word stays there.
    expect(said.filter(s => /every coder|rating|participant score/.test(s))).toEqual([])
  })
})

describe('withheldRatingColumnsNotice (#1608)', () => {
  it('says nothing when nothing was withheld (a real 0, and an absent field)', () => {
    expect(withheldRatingColumnsNotice(0)).toBeNull()
  })
  it('counts what it hid and says why, singular and plural', () => {
    expect(withheldRatingColumnsNotice(1)).toBe(
      "1 column worked out from coding is hidden while blind. It includes your colleagues' work, so it would show their judgements.")
    expect(withheldRatingColumnsNotice(2)).toMatch(/^2 columns worked out from coding are hidden while blind\. They include/)
  })
})
