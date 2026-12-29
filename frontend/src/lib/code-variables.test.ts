/** ROADMAP row 62, session 2b — the setup window's rules and words. */
import { describe, it, expect } from 'vitest'
import type { CodeVariableSource, CodeVariablesState, CodingMark, CodingMarkSourceType } from '@/lib/api'
import {
  blankReasons, choiceOf, filledInWords, isChanged, openingDraft, ownMarkFinishes, press, progressSentence, saveLabel,
  savedSentence, savingSentence, sourceKey, tickState, type Draft,
} from '@/lib/code-variables'
import {
  MANAGED_SPEC_KIND_CODE_APPLIED, MANAGED_SPEC_KIND_FULLY_CODED, MANAGED_SPEC_KIND_SCORE,
  blankCodeCells, describeRefresh, fullyCodedCaption, refreshToastText,
} from '@/lib/magnitude-rollup-basis'

const source = (type: CodingMarkSourceType, id: number, over: Partial<CodeVariableSource> = {}): CodeVariableSource => ({
  source_type: type, source_id: id, name: `${type} ${id}`, dataset_name: null, participants: 2,
  counted: type !== 'dataset_column', has_coding: type === 'dataset_column' ? false : null, ...over,
})
const TALK = source('conversation', 1, { name: 'Talk' })
const OLD = source('conversation', 2, { name: 'Old' })
const PART = source('document', 1, { name: 'Part' })
const ASKED = source('dataset_column', 5, { name: 'Why?', has_coding: true })
const NOTES = source('dataset_column', 6, { name: 'Notes' })

const state = (over: Partial<CodeVariablesState> = {}): CodeVariablesState => ({
  code_ids: [], basis: 'team_decision', coder_id: null, coder_hidden: false,
  sources: [TALK, OLD, PART, ASKED, NOTES], synonyms: [], room_for: null, progress: null, ...over,
})
const mark = (s: CodeVariableSource, check = 0): CodingMark => ({
  source_type: s.source_type, source_id: s.source_id, marked_at: '2026-12-15T10:00:00Z', code_count: 3,
  codes_to_check: Array.from({ length: check }, (_, i) => ({ id: i, name: `c${i}`, color: null })), new_answers: 0,
})
/** Old: fully marked. Part: marked, with a code added since. Talk: not marked. */
const MARKS = new Map([mark(OLD), mark(PART, 1)].map(m => [sourceKey(m), m]))

describe('what the window opens on', () => {
  it('before anything is chosen, a question that holds coding counts and one nobody coded does not', () => {
    expect([...openingDraft(state()).questions]).toEqual([5])
  })
  it('🔴 afterwards only what was saved: coding made since does not bring a left-out question back', () => {
    const saved = state({ code_ids: [9], sources: [ASKED, { ...NOTES, counted: true }] })
    expect([...openingDraft(saved).questions]).toEqual([6])
  })
  it('while blind, not knowing whether a question holds coding is not "it does"', () => {
    expect([...openingDraft(state({ sources: [{ ...ASKED, has_coding: null }] })).questions]).toEqual([])
  })
  it.each([
    [{}, 'team'],
    [{ basis: 'one_coder', coder_id: 4 }, 4],
    [{ basis: 'one_coder', coder_hidden: true }, 'unnamed'],
    [{ basis: 'one_coder' }, 'gone'],   // did not come with the project's file: nobody is hidden
  ] as const)('whose coding: %o → %s', (over, whose) => {
    expect(openingDraft(state(over)).whose).toBe(whose)
  })
})

describe('while colleagues’ work is hidden, the viewer’s own mark finishes a source (#2233)', () => {
  const [TRUST, WORKLOAD, FAITH] = [10, 11, 12]
  const older = (check: number[], new_answers = 0): CodingMark => ({
    ...mark(PART), codes_to_check: check.map(id => ({ id, name: `c${id}`, color: null })), new_answers })
  it.each([
    ['a code nobody chose was added since', older([WORKLOAD]), [TRUST], [], true],
    // Merging a code into Trust takes Trust off the mark (`coding_marks.apply_code_merge`), so it is one to check.
    ['another code was merged into the chosen one', older([TRUST]), [TRUST], [], false],
    ['one of two chosen codes was added since', older([WORKLOAD]), [TRUST, WORKLOAD], [], false],
    ['a synonym of the chosen code was never looked for', older([FAITH]), [TRUST], [[TRUST, FAITH]], false],
    ['a synonym of a code nobody chose was never looked for', older([FAITH]), [TRUST], [[WORKLOAD, FAITH]], true],
    ['an answer is new', older([], 2), [TRUST], [], false],
    ['no code is chosen, so nothing can be finished for it', older([WORKLOAD]), [], [], false],
    ['there is no mark', undefined, [TRUST], [], false],
  ] as const)('%s', (_why, own, chosen, synonyms, finished) => {
    expect(ownMarkFinishes(own, new Set(chosen), synonyms.map(g => [...g]))).toBe(finished)
  })
})

describe('a tick is a draft, and only a touched source is written', () => {
  const opened = openingDraft(state())
  const ticks = (d: Draft) => Object.fromEntries(d.ticks)

  it('shows the stored mark until it is pressed', () => {
    expect([TALK, OLD, PART].map(s => tickState(s, opened, MARKS))).toEqual([false, true, 'indeterminate'])
    expect(choiceOf(opened)).toMatchObject({ mark: [], unmark: [] })
  })
  it('each kind of source, pressed and pressed back', () => {
    const on = press(opened, [TALK, PART], MARKS, true)
    expect(ticks(on)).toEqual({ 'conversation:1': true, 'document:1': true })
    const off = press(on, [OLD], MARKS, false)
    expect(choiceOf(off)).toMatchObject({
      mark: [{ source_type: 'conversation', source_id: 1 }, { source_type: 'document', source_id: 1 }],
      unmark: [{ source_type: 'conversation', source_id: 2 }],
    })
    // Back to where each started: nothing left to write, and the part-covering mark stands.
    const back = press(press(off, [TALK, PART], MARKS, false), [OLD], MARKS, true)
    expect(ticks(back)).toEqual({})
    expect(tickState(PART, back, MARKS)).toBe('indeterminate')
  })
  it('🔴 a question and a conversation with the same number are two sources', () => {
    const both = new Map([mark(source('dataset_column', 1))].map(m => [sourceKey(m), m]))
    expect(tickState(TALK, opened, both)).toBe(false)
  })
})

describe('the request', () => {
  it('the same choice made in another order is the same request', () => {
    const draft = (codes: number[]): Draft => ({ ...openingDraft(state()), codes: new Set(codes) })
    expect(choiceOf(draft([12, 3]))).toEqual(choiceOf(draft([3, 12])))
    expect(choiceOf(draft([12, 3])).code_ids).toEqual([3, 12])
  })
  it('names a coder only when one is known: the server keeps the one already chosen', () => {
    const draft = openingDraft(state({ basis: 'one_coder', coder_hidden: true }))
    expect(choiceOf(draft)).toMatchObject({ basis: 'one_coder' })
    expect(choiceOf(draft)).not.toHaveProperty('coder_id')
    expect(choiceOf({ ...draft, whose: 4 })).toMatchObject({ basis: 'one_coder', coder_id: 4 })
    expect(choiceOf({ ...draft, whose: 'team' })).toMatchObject({ basis: 'team_decision' })
  })
  it('knows when nothing has changed', () => {
    const opened = openingDraft(state({ code_ids: [1] }))
    expect(isChanged(opened, opened)).toBe(false)
    expect(isChanged({ ...opened, codes: new Set([1]) }, opened)).toBe(false)
    for (const over of [{ codes: new Set([2]) }, { codes: new Set([1, 2]) }, { questions: new Set([6]) },
      { whose: 3 }, { ticks: new Map([['conversation:1', true]]) }]) {
      expect(isChanged({ ...opened, ...over }, opened)).toBe(true)
    }
  })
  it('with no code chosen, how the variables would be worked out is nothing to save', () => {
    const none = openingDraft(state())
    expect(isChanged({ ...none, questions: new Set([6]), whose: 3 }, none)).toBe(false)
    expect(isChanged({ ...none, ticks: new Map([['conversation:1', true]]) }, none)).toBe(true)
  })
})

describe('who is filled in, in words', () => {
  const p = (fully_coded: number, partly: number, unfinished: number, no_material: number) =>
    ({ fully_coded, partly, unfinished, no_material })

  it.each([
    [p(24, 0, 6, 0), '24 of 30 participants are fully coded. The other 6 are blank.'],
    [p(29, 0, 0, 1), '29 of 30 participants are fully coded. The other one is blank.'],
    [p(30, 0, 0, 0), '30 of 30 participants are fully coded.'],
    [p(0, 24, 6, 0), '0 of 30 participants are fully coded. 24 are filled in for some codes only. The other 6 are blank.'],
    [p(0, 0, 29, 1), '0 of 30 participants are fully coded. Everyone is blank.'],
    [{ ...p(29, 1, 0, 0), on_a_joined_turn: 1 }, '29 of 30 participants are fully coded. 1 is filled in for some codes only. '
      + '1 has a code on a turn joined with someone else’s, so that answer is blank.'],
    [{ ...p(28, 0, 2, 0), on_a_joined_turn: 2 }, '28 of 30 participants are fully coded. The other 2 are blank. '
      + '2 have a code on a turn joined with someone else’s, so those answers are blank.'],
    [{ ...p(30, 0, 0, 0), on_a_joined_turn: 0 }, '30 of 30 participants are fully coded.'],
  ])('%o', (progress, said) => { expect(progressSentence(progress)).toBe(said) })

  it('names what is unfinished, and does not blame a mark that only misses a new code', () => {
    const preview = { progress: p(0, 24, 6, 1), unfinished: [TALK], partly_finished: [OLD, PART] }
    expect(blankReasons(preview, state().sources)).toEqual([
      '6 stay blank: Talk isn’t finished.',
      '24 are filled in for some of these codes only: Old and Part have codes to check.',
      '1 has nothing to code, so that person stays blank.',
    ])
    expect(filledInWords(preview.progress)).toBe('filled in for every code')
    expect(filledInWords(p(24, 0, 6, 0))).toBe('filled in')
  })
  it('says nothing when the server did not say', () => {
    expect(blankReasons({ progress: null, unfinished: null, partly_finished: null }, [TALK])).toEqual([])
  })
})

describe('the footer and the button', () => {
  const opened = openingDraft(state())
  it('says everything the save does', () => {
    const draft = { ...opened, ticks: new Map([['conversation:1', true], ['conversation:2', false]]) }
    expect(savingSentence({ columns_added: 4, columns_removed: 0 }, opened)).toBe('Adds 4 variables to the participant table')
    expect(savingSentence({ columns_added: 0, columns_removed: 1 }, opened)).toBe('Removes 1 variable from the participant table')
    expect(savingSentence({ columns_added: 1, columns_removed: 2 }, draft)).toBe(
      'Adds 1 variable to the participant table · removes 2 · marks 1 source as fully coded · removes your mark from 1 source')
    expect(savingSentence(undefined, draft)).toBe('Marks 1 source as fully coded · removes your mark from 1 source')
    // Only the questions, or whose coding: said once the server has answered, never guessed.
    expect(savingSentence({ columns_added: 0, columns_removed: 0 }, opened)).toBe('Changes how these variables are worked out')
    expect(savingSentence(undefined, opened)).toBe('')
  })
  it.each([
    [[], [], 0, 'Add variables'], [[], [1], 0, 'Add variables'], [[], [], 1, 'Save changes'],
    [[1], [1, 2], 0, 'Save changes'], [[1], [], 0, 'Remove variables'],
  ])('held %o, chosen %o, %i ticks: %s', (held, chosen, ticked, label) => {
    const ticks = new Map(ticked ? [['conversation:1', true]] : [])
    expect(saveLabel(state({ code_ids: held }), { ...opened, codes: new Set(chosen), ticks })).toBe(label)
  })
  it('the toast says what was done, and who is filled in only if the server said', () => {
    expect(savedSentence({ columns_added: 2, columns_removed: 1, progress: null })).toBe('Added 2 variables. Removed 1 variable.')
    expect(savedSentence({ columns_added: 0, columns_removed: 0, progress: p0 })).toBe('Saved. 1 of 1 participant is fully coded.')
  })
  const p0 = { fully_coded: 1, partly: 0, unfinished: 0, no_material: 0 }
})

describe('the Data view (mockup 3 A)', () => {
  const FLAG = { id: 1, managed_spec: { kind: MANAGED_SPEC_KIND_FULLY_CODED, basis: 'team_decision' } }
  const TRUST = { id: 2, managed_spec: { kind: MANAGED_SPEC_KIND_CODE_APPLIED } }
  const NEWER = { id: 3, managed_spec: { kind: MANAGED_SPEC_KIND_CODE_APPLIED } }
  const SCORE = { id: 4, managed_spec: { kind: MANAGED_SPEC_KIND_SCORE } }
  const columns = [FLAG, TRUST, NEWER, SCORE, { id: 5 }]
  const read = (values: Record<number, string | null>, of = columns) =>
    Object.fromEntries(blankCodeCells(of, id => values[id]))

  it('an empty code cell says "not finished" only where Fully coded says No', () => {
    expect(read({ 1: 'No' })).toEqual({ 2: 'not finished', 3: 'not finished' })
    expect(read({ 1: 'No', 2: 'Applied' })).toEqual({ 3: 'not finished' })
    expect(read({ 1: 'Yes', 2: 'Applied', 3: 'Not applied' })).toEqual({})
    expect(read({})).toEqual({})   // no material: nothing to finish, so nothing is claimed
  })
  it('🔴 a cell that is there and holds no answer is another blank (#2164)', () => {
    expect(read({ 1: 'No', 2: null })).toEqual({ 2: 'on a joined turn', 3: 'not finished' })
    expect(read({ 1: 'No', 2: null, 3: 'Not applied' })).toEqual({ 2: 'on a joined turn' })
    // Somebody whose only words are in the joined turn has no material of their own.
    expect(read({ 2: null })).toEqual({ 2: 'on a joined turn' })
    // A score's empty cell, and an ordinary variable's, are no code's.
    expect(read({ 1: 'Yes', 2: 'Applied', 3: 'Applied', 4: null, 5: null })).toEqual({})
    expect(read({ 5: null }, [{ id: 5 }])).toEqual({})
  })
  it('the caption counts the table’s own cells and states whose coding', () => {
    const answer = { frequencies: [{ value_text: 'No', count: 4 }, { value_text: 'Yes', count: 24 }] }
    expect(fullyCodedCaption(FLAG, answer, 30)).toBe('24 of 30 participants are fully coded. Based on the team’s coding.')
    expect(fullyCodedCaption({ managed_spec: { ...FLAG.managed_spec, basis: 'one_coder' } }, { frequencies: [] }, 30))
      .toBe('0 of 30 participants are fully coded. Based on one coder’s own coding.')
    expect(fullyCodedCaption(FLAG, { ...answer, withheld_while_blind: true }, 30)).toBeNull()
    expect(fullyCodedCaption(undefined, answer, 30)).toBeNull()
    expect(fullyCodedCaption(FLAG, undefined, 30)).toBeNull()
  })
})

describe('the refresh says it every time (D402)', () => {
  const report = { participants_scored: 0, participants_coded_unrated: 0, excluded_ratings: {},
    code_progress: { fully_coded: 24, partly: 0, unfinished: 6, no_material: 0 } }
  it('a table of code variables alone is not "Scored 0 participants"', () => {
    expect(describeRefresh(report)).toBe('24 of 30 participants are fully coded. The other 6 are blank.')
  })
  it('both kinds are said where both are kept', () => {
    expect(describeRefresh({ ...report, participants_scored: 3, participants_coded_unrated: 1 })).toBe(
      '24 of 30 participants are fully coded. The other 6 are blank. Scored 3 participants · 1 coded but not yet rated.')
  })
  it('a table of scores alone reads as before, zero included', () => {
    expect(describeRefresh({ ...report, code_progress: null })).toBe('Scored 0 participants.')
  })
  it('🔴 while withholding, none of it', () => {
    expect(refreshToastText(report, true)).toBe('Participant table refreshed.')
  })
})
