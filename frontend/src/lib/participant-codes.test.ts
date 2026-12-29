/** Row 63 (D420) — what the participant page says about one person's codes: facts, no verdict. */
import { describe, expect, it } from 'vitest'
import type { CodeGroupCounts, ParticipantCodeCounts, ParticipantCodes, PassageCounts } from '@/lib/api'
import * as P from './participant-codes'

const passages = (turns = 0, document_segments = 0, answers = 0): PassageCounts =>
  ({ turns, document_segments, answers })
const group = (over: Partial<CodeGroupCounts> = {}): CodeGroupCounts => ({
  role: 'Principal', people: 8, without_coding: 0,
  codes: [{ code_id: 1, people: 3 }, { code_id: 2, people: 4 }, { code_id: 3, people: 8 }], ...over,
})
const counts = (over: Partial<ParticipantCodeCounts> = {}): ParticipantCodeCounts => ({
  codes: [{ code_id: 1, code_name: 'Planning' }, { code_id: 2, code_name: 'Coaching' }, { code_id: 3, code_name: 'Training' }],
  everyone: group({ role: null, people: 24, codes: [{ code_id: 1, people: 12 }] }),
  roles: [group()], participant_table_out_of_date: false, ...over,
})
const person = (over: Partial<ParticipantCodes> = {}): ParticipantCodes => ({
  material: passages(16), coded: passages(15), role: 'Principal', finished_code_ids: [],
  codes: [{ code_id: 1, code_name: 'Planning', category_name: null, applied_to: passages(6) }], ...over,
})

describe('how much, in words', () => {
  it('names each kind there is, one or many, and leaves out the rest', () => {
    expect(P.passageWords(passages(6))).toBe('6 turns')
    expect(P.passageWords(passages(1, 0, 2))).toBe('1 turn and 2 answers')
    expect(P.passageWords(passages(1, 1, 1))).toBe('1 turn, 1 document segment and 1 answer')
  })

  it('counts coded over said, kind by kind, a kind with none coded included', () => {
    expect(P.codedSummary(person())).toBe('1 code, on 15 of 16 turns')
    expect(P.codedSummary(person({ material: passages(5, 0, 3), coded: passages(4, 0, 0) })))
      .toBe('1 code, on 4 of 5 turns and 0 of 3 answers')
  })
})

describe('who they are compared with', () => {
  it('their role first, and everyone when chosen', () => {
    const same = P.comparisonFor('Principal', counts(), 'role')!
    expect([same.value, same.group.people]).toEqual(['role', 8])
    expect(same.options.map(o => o.label)).toEqual(['Same role: Principal (8)', 'Everyone (24)'])
    expect(P.comparisonFor('Principal', counts(), 'everyone')!.group.people).toBe(24)
  })

  it('everyone when they have no role, or are the only one with it', () => {
    for (const role of [null, 'Superintendent']) {
      const c = P.comparisonFor(role, counts(), 'role')!
      expect([c.value, c.options.length]).toEqual(['everyone', 1])
    }
  })

  it('nobody: no group, nothing said, and nothing before the counts answer', () => {
    expect(P.comparisonFor('Principal', counts({ everyone: null, roles: [] }), 'role')).toBeNull()
    expect(P.comparisonFor('Principal', undefined, 'role')).toBeNull()
  })

  it('a code nobody in the group has is 0, not a gap', () => {
    expect(P.ofGroup(P.peopleWith(group(), 99), group())).toBe('0 of 8')
  })
})

describe('what at least half of them have and this person does not', () => {
  it('exactly half counts, less does not, and their own codes are never in it', () => {
    // Planning is theirs; Coaching is 4 of 8; Training 8 of 8, so it comes first.
    expect(P.commonButAbsent(person(), group(), counts()).map(c => [c.code_name, c.people]))
      .toEqual([['Training', 8], ['Coaching', 4]])
    // Theirs AND common: Training is on all 8, this person included.
    const theirs = [{ code_id: 3, code_name: 'Training', category_name: null, applied_to: passages(1) }]
    expect(P.commonButAbsent(person({ codes: theirs }), group(), counts()).map(c => c.code_name)).toEqual(['Coaching'])
    expect(P.commonButAbsent(person({ codes: [] }), group({ people: 9 }), counts()).map(c => c.code_name))
      .toEqual(['Training'])   // 4 of 9 and 3 of 9 are under half
  })

  it('says more may come until every one of them is marked, and whose mark while blind', () => {
    const absent = P.commonButAbsent(person(), group(), counts())
    expect(P.mayStillComeNote(person({ finished_code_ids: [3] }), absent, false))
      .toBe('Their material isn’t marked as fully coded, so some may still be to come.')
    expect(P.mayStillComeNote(person({ finished_code_ids: [3] }), absent, true)).toMatch(/^You haven’t marked/)
    expect(P.mayStillComeNote(person({ finished_code_ids: [2, 3] }), absent, false)).toBeNull()
  })

  it('#1626 — says how many of the group have nothing coded, and not when none', () => {
    expect(P.uncodedPeopleNote(group({ without_coding: 1 }), false)).toBe('1 of these 8 people has nothing coded yet.')
    expect(P.uncodedPeopleNote(group({ without_coding: 3 }), true)).toBe('3 of these 8 people have none of your coding yet.')
    expect(P.uncodedPeopleNote(group(), false)).toBeNull()
  })
})

describe('nothing to show', () => {
  it('nothing said, with what is here instead', () => {
    expect(P.nothingSaid({ interviewer: false, datasets: ['School Profiles'] }))
      .toBe('Nothing they said is in the project yet. They have one record, in School Profiles.')
    expect(P.nothingSaid({ interviewer: false, datasets: [] })).toBe('Nothing they said is in the project yet.')
  })

  it('an interviewer is not somebody who said nothing', () => {
    expect(P.nothingSaid({ interviewer: true, datasets: [] })).not.toMatch(/Nothing they said/)
  })

  it('said something, none of it coded: by anybody, or by the viewer alone', () => {
    expect(P.notCodedYet(passages(16), false)).toBe('None of their 16 turns are coded yet.')
    expect(P.notCodedYet(passages(16), true)).toBe('You haven’t coded any of their 16 turns yet.')
  })
})

it('D420 — no sentence calls anybody typical, or makes a plural of a role', () => {
  const c = P.comparisonFor('Teaching staff', counts({ roles: [group({ role: 'Teaching staff', without_coding: 2 })] }), 'role')!
  const all = [
    P.PEOPLE_WITH_CODE_HEADING, P.absentHeading(c), P.absentHeading({ ...c, value: 'everyone' }),
    P.uncodedPeopleNote(c.group, false), ...c.options.map(o => o.label), P.joinedTurnsNote(2),
  ].join(' ')
  expect(all).not.toMatch(/typical|unusual|common|rare|staffs/i)
})
