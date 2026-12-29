import { describe, expect, it } from 'vitest'
import type { CodingMark } from '@/lib/api/coding-marks'
import {
  buttonSummary, countSentence, finishedQuestion, markDate, markState, markedSentence,
  showUncodedLabel, toCheckLabel, toCheckReason,
} from './fully-coded'

const mark = (over: Partial<CodingMark> = {}): CodingMark => ({
  source_type: 'conversation', source_id: 1, marked_at: '2026-12-15T15:00:00+00:00', code_count: 30,
  codes_to_check: [], new_answers: 0, ...over,
})
const code = (id: number) => ({ id, name: `Code ${id}`, color: null })

describe('#1629 — what the button says about the count', () => {
  it('names the unit, and whose coding it is', () => {
    expect(countSentence('conversation', { coded: 26, total: 27, scope: 'all' })).toBe('26 of 27 participant segments have a code')
    expect(countSentence('conversation', { coded: 26, total: 27, scope: 'blind' })).toBe('26 of 27 participant segments have a code (colleagues hidden)')
    expect(countSentence('document', { coded: 8, total: 12, scope: 'filtered' })).toBe('8 of 12 segments have a code from the coders shown')
    expect(countSentence('dataset_column', { coded: 0, total: 1, scope: 'all' })).toBe('0 of 1 answer has a code')
    expect(countSentence('dataset_column', { coded: 1, total: 9, scope: 'all' })).toBe('1 of 9 answers has a code')
  })

  it('never says "by you" while blind: an archived colleague still counts (#503)', () => {
    expect(countSentence('document', { coded: 3, total: 4, scope: 'blind' })).not.toMatch(/you/)
  })

  it('offers the jump only while something has no code', () => {
    expect(showUncodedLabel('conversation', { coded: 26, total: 27, scope: 'all' })).toBe('Show the segment without one')
    expect(showUncodedLabel('conversation', { coded: 20, total: 27, scope: 'all' })).toBe('Show the next segment without one')
    expect(showUncodedLabel('dataset_column', { coded: 5, total: 5, scope: 'all' })).toBeNull()
    expect(showUncodedLabel('document', { coded: 0, total: 0, scope: 'all' })).toBeNull()
  })
})

describe('#1629 — what the button says about the mark', () => {
  it.each([
    [undefined, 'unmarked'],
    [mark(), 'marked'],
    [mark({ codes_to_check: [code(2)] }), 'check'],
    [mark({ new_answers: 1 }), 'check'],
  ] as const)('%#: the state', (m, state) => expect(markState(m)).toBe(state))

  it('counts what is to check, in its own words', () => {
    expect(toCheckLabel(mark({ codes_to_check: [code(2)] }))).toBe('1 code to check')
    expect(toCheckLabel(mark({ new_answers: 3 }))).toBe('3 answers to check')
    expect(toCheckLabel(mark({ codes_to_check: [code(2), code(3)], new_answers: 1 }))).toBe('2 codes and 1 answer to check')
  })

  it('does not say a code was only ADDED: it may have been brought back, or merged into', () => {
    expect(toCheckReason(mark({ codes_to_check: [code(2), code(3)] }))).toBe(
      'They were added, brought back or merged since you marked this. People here stay blank for them until you check.')
    expect(toCheckReason(mark({ codes_to_check: [code(2)], new_answers: 1 }))).toBe(
      'It was added, brought back or merged since you marked this. People here stay blank for it until you check.')
  })

  it('nor an answer: its words may have been taken off the no-response list (#2175)', () => {
    expect(toCheckReason(mark({ new_answers: 2 }))).toBe(
      'Added, or newly counted as answers, since you marked this. The people who gave them stay blank until you read them.')
    expect(toCheckReason(mark({ new_answers: 1 }))).toBe(
      'Added, or newly counted as an answer, since you marked this. The person who gave it stays blank until you read it.')
  })

  it('dates a mark, with the year once it is another one', () => {
    const iso = '2026-12-15T15:00:00+00:00'
    expect(markDate(iso, new Date('2026-12-20'))).not.toMatch(/2026/)
    expect(markDate(iso, new Date('2027-01-05T12:00:00'))).toMatch(/2026/)
    expect(markedSentence(mark({ code_count: 1 }), new Date('2026-12-20'))).toMatch(/^You marked this on .+, with 1 code in the codebook\.$/)
  })

  it('asks about the source by its name', () => {
    expect(finishedQuestion('document', 1)).toBe('Have you finished coding this document?')
    expect(finishedQuestion('dataset_column', 3)).toBe('Have you finished coding these questions?')
  })
})

describe('#1629 — several questions behind one button', () => {
  it('is finished only when every one is', () => {
    expect(buttonSummary([mark(), mark()])).toEqual({ state: 'marked', label: 'Fully coded' })
    expect(buttonSummary([mark(), undefined])).toEqual({ state: 'unmarked', label: null })
    expect(buttonSummary([])).toEqual({ state: 'unmarked', label: null })
  })

  it('something to check outranks what is finished and what is not', () => {
    const stale = mark({ new_answers: 4 })
    expect(buttonSummary([stale])).toEqual({ state: 'check', label: '4 answers to check' })
    expect(buttonSummary([mark(), undefined, stale])).toEqual({ state: 'check', label: '1 question to check' })
  })
})
