/**
 * What the audit-trail page says of an entry (ROADMAP row 65, D423, D425).
 *
 * That every kind HAS a sentence is `backend/tests/test_audit_trail_sentences.py`'s. Here: that a sentence
 * reads whatever the entry is missing, that nothing shows which the page did not decide to show, and the
 * sentences the developer accepted in the pictures.
 */
import { describe, expect, it } from 'vitest'
import type { AuditTrailLine, TrailThing, TrailThingType } from '@/lib/api/audit-trail'
import { ACTS, SENTENCES, sentenceText, trailSentence } from './audit-trail-sentences'

const thing = (type: TrailThingType, name: string | null, id = 4): TrailThing => ({ type, id, name })
const line = (kind: string, over: Partial<AuditTrailLine> = {}): AuditTrailLine => {
  const [entity_type, action] = kind.split('.')
  return {
    newest_id: 9, oldest_id: 9, at: '2026-12-23T15:00:00+00:00', since: '2026-12-23T15:00:00+00:00', count: 1,
    codings: null, user_id: 1, user_name: 'Dana', kind: null, entity_type, action, act: null, things: {}, details: null, ...over,
  }
}
const say = (kind: string, over: Partial<AuditTrailLine> = {}) => sentenceText(trailSentence(line(kind, over)).parts)
const notes = (kind: string, details: Record<string, unknown>) => trailSentence(line(kind, { details })).notes

const interview = thing('conversation', 'Interview with P01')
const survey = { dataset: thing('dataset', 'Wellness survey'), column: thing('dataset_column', 'Q4') }

describe('every sentence', () => {
  it('reads with nothing known: an old entry, a run, a thing that is not certain', () => {
    const kinds = Object.keys(SENTENCES)
    expect(kinds.length).toBeGreaterThan(160)
    for (const kind of kinds) {
      for (const act of [null, ...Object.keys(ACTS[kind] ?? {})]) {
        const name = `${kind} ${act}`
        for (const text of [say(kind, { act }), say(kind, { act, count: 5 }), say(kind, { act, details: {} })]) {
          expect(text, name).toMatch(/^[A-Z][^{}[\]|]*[^\s,›]$/)
          expect(text, name).not.toMatch(/ {2}|undefined|null|NaN/)
        }
        expect(trailSentence(line(kind, { act, details: {} })).notes.join(' '), name).not.toMatch(/undefined|null|NaN|\{|: \./)
      }
    }
  })

  it('no two acts of one action are said alike, neither one of them nor a run (#2235)', () => {
    expect(Object.keys(ACTS).length).toBeGreaterThan(12)
    for (const [kind, acts] of Object.entries(ACTS)) {
      for (const count of [1, 5]) {
        const said = [null, ...Object.keys(acts)].map(act => say(kind, { act, count }))
        expect(new Set(said).size, `${kind}: ${said.join(' / ')}`).toBe(said.length)
      }
    }
  })

  it('prints no detail the page did not choose: a new key, or prose, stays unsaid', () => {
    const PROSE = 'Maria said she would leave'
    const details = Object.fromEntries(['description', 'content', 'title', 'old_text', 'new_text', 'old_value', 'reason', 'text', 'a_new_key'].map(key => [key, PROSE]))
    for (const kind of Object.keys(SENTENCES)) {
      for (const act of [null, ...Object.keys(ACTS[kind] ?? {})]) {
        const said = trailSentence(line(kind, { act, details }))
        expect(sentenceText(said.parts) + said.notes.join(' '), `${kind} ${act}`).not.toContain(PROSE)
      }
    }
  })
})

describe('the accepted sentences', () => {
  it.each([
    ['code.merged', { things: { subject: thing('code', 'Burnout') }, details: { source_name: 'Tired', merged: 18, skipped: 2 } },
      'Merged the code Tired into Burnout', ['18 codings moved, 2 already there']],
    ['segment.segment_updated', { things: { source: interview }, details: { old_length: 18, new_length: 17 } },
      'Edited a turn in Interview with P01', ['From 18 to 17 characters. The earlier wording is not shown.']],
    ['dataset_column.set_missing_values', { things: { dataset: survey.dataset, subject: survey.column }, details: { nulled_rows: 31 } },
      'Declared missing values for Wellness survey › Q4', ['31 cells no longer count as answers']],
    ['dataset.imported', { things: { subject: survey.dataset }, details: { rows_created: 160, columns_created: 24, participants_linked: 152 } },
      'Imported the dataset Wellness survey', ['160 records, 24 variables, 152 linked to participants']],
    ['conversation.deleted', { details: { name: 'Pilot interview' } }, 'Deleted the conversation Pilot interview', []],
    ['memo.deleted', {}, 'Deleted a memo for good', []],
    ['blind_mode.reveal_codes', {}, 'Showed colleagues’ coding, ending blind mode for this visit', []],
  ] as const)('%s', (kind, over, sentence, under) => {
    const said = trailSentence(line(kind, over as Partial<AuditTrailLine>))
    expect([sentenceText(said.parts), said.notes]).toEqual([sentence, under])
  })

  it('a run counts codings, not entries, and says what all of it shares', () => {
    expect(say('code_application.code_applied', { count: 97, codings: 1142, things: { source: interview } }))
      .toBe(`Applied codes ${(1142).toLocaleString()} times in Interview with P01`)
    expect(say('code_application.code_applied', { count: 5, codings: 5, things: { source: interview, code: thing('code', 'Burnout') } }))
      .toBe('Applied Burnout 5 times in Interview with P01')
  })
})

describe('coding by what was coded (#2106)', () => {
  const code = thing('code', 'Burnout')
  it.each([
    [{ source: interview }, { segment_count: 6, bulk: true }, 'Applied Burnout to 6 turns in Interview with P01'],
    [{ source: thing('document', 'Report') }, {}, 'Applied Burnout to a paragraph in Report'],
    [{ source: thing('observation', 'Lesson') }, {}, 'Applied Burnout to a clip in Lesson'],
    [survey, {}, 'Applied Burnout to an answer in Wellness survey › Q4'],
    [survey, { dataset_value_count: 12 }, 'Applied Burnout to 12 answers in Wellness survey › Q4'],
    [{ dataset: survey.dataset }, { dataset_value_count: 12, column_count: 2 }, 'Applied Burnout to 12 answers in Wellness survey'],
    [{}, { dataset_value_count: 12 }, 'Applied Burnout to 12 answers'],
    [{}, {}, 'Applied Burnout to a passage'],
  ])('%#', (things, details, sentence) => {
    expect(say('code_application.code_applied', { things: { ...things, code }, details })).toBe(sentence)
  })

  it('a swap in a code set says so', () => {
    expect(notes('code_application.code_applied', { replaced_code_count: 1 })).toEqual(['In place of another code of the same set.'])
    expect(notes('code_application.code_applied', { replaced_code_ids_by_value_count: 3 }))
      .toEqual(['In place of another code of the same set on 3 of them.'])
  })
})

describe('the act that was done, one of it and a run of it (#2235)', () => {
  const letter = thing('document', 'Letter'), ana = thing('participant', 'Ana'), talk = thing('conversation', 'Talk')
  it.each([
    ['segment.segment_updated', 'speaker', { source: talk }, 'Changed who said a turn in Talk', 'Changed who said 3 turns in Talk'],
    ['document.updated', 'linked', { subject: letter, participant: ana }, 'Linked Letter to Ana', 'Linked Letter to Ana 3 times'],
    ['document.updated', 'linked', {}, 'Linked a document to a participant', 'Linked documents to participants 3 times'],
    ['document.updated', 'unlinked', { subject: letter }, 'Unlinked Letter from its participant', 'Unlinked Letter from participants 3 times'],
    ['project.project_import', 'merged', {}, 'Merged a copy of the project into this one', 'Merged copies of the project into this one 3 times'],
    ['project.project_import', 'replaced', {}, 'Replaced the project with a project file', 'Replaced the project with a project file 3 times'],
    ['project.project_import', null, {}, 'Imported the project from a file', 'Imported project files 3 times'],
    ['dataset_column.set_missing_values', 'automatic', survey, 'Set the missing values of Wellness survey › Q4 back to Automatic', 'Set missing values back to Automatic 3 times in Wellness survey'],
    ['dataset_column.set_missing_values', 'none', survey, 'Declared nothing missing for Wellness survey › Q4', 'Declared nothing missing 3 times in Wellness survey'],
    ['memo.updated', 'restored', {}, 'Restored a memo', 'Restored 3 memos'],
  ] as const)('%s, %s: %#', (kind, act, things, one, run) => {
    expect([say(kind, { act, things }), say(kind, { act, things, count: 3 })]).toEqual([one, run])
  })

  it('an act this version has no words for is said by the action’s plain sentence', () => {
    expect(say('memo.updated', { act: 'a_new_act' })).toBe('Edited a memo')
  })
})

describe('what is not a claim', () => {
  it('a rating of zero is said, and an unrated one is not made up', () => {
    expect(notes('code_application.code_magnitude_set', { magnitude: 0 })).toEqual(['Rating: 0.'])
    expect(notes('code_application.code_magnitude_set', { magnitude: -1 })).toEqual(['Rating: −1.'])
    expect(notes('code_application.code_magnitude_set', {})).toEqual([])
  })

  it('a dataset alone is never called a variable', () => {
    expect(say('dataset_column.updated_header', { things: { dataset: survey.dataset } }))
      .toBe('Edited the name or wording of a variable in Wellness survey')
  })

  it('a rename is said only when the server says the name was all that was sent', () => {
    const things = { subject: interview }, act = 'renamed'
    expect(say('conversation.updated', { act, things, details: { name: 'Interview with P01' } })).toBe('Renamed a conversation to Interview with P01')
    // Renamed again since: an old act must not be given the name a later one gave.
    expect(trailSentence(line('conversation.updated', { act, things, details: { not_shown: ['name'] } })))
      .toEqual({ parts: ['Renamed a conversation, now ', { thing: interview }], notes: ['What it was called then is not shown.'] })
    expect(trailSentence(line('code.updated', { act, things: { subject: thing('code', 'Burnout') }, details: { name: 'Tired' } })).parts)
      .toEqual(['Renamed a code to ', { name: 'Tired' }])
    expect(trailSentence(line('code.updated', { act, things: { subject: thing('code', 'Burnout') }, details: { name: 'Burnout' } })).parts)
      .toEqual(['Renamed a code to ', { thing: thing('code', 'Burnout') }])
    expect(trailSentence(line('conversation.updated', { things, details: { name: 'x', conversation_date: '2026-01-01' } })).notes)
      .toEqual(['Changed: name and date.'])
  })

  it('a changed field with no word of ours is left out, never spelled as its key', () => {
    expect(notes('code.updated', { color: '#112233', a_new_field: 1 })).toEqual(['Changed: color.'])
    expect(notes('code.updated', { a_new_field: 1 })).toEqual([])
  })

  it('words that were removed say why', () => {
    expect(notes('segment.segment_updated', { old_text: null, redacted: 'withdrawal' })).toEqual(['The words were removed when a participant was withdrawn.'])
    expect(notes('segment.segment_updated', { redacted: 'source_deleted' })).toEqual(['The words were removed when their source was deleted.'])
  })

  it('a kind this version does not know is said in plain words', () => {
    expect(say('conversation.audio_upload')).toBe('Audio upload (conversation)')
    expect(say('conversation.audio_upload', { count: 3 })).toBe('Audio upload (conversation), 3 times')
  })
})
