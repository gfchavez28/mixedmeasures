/**
 * #1607 session E-2 (D416) — the files say the visit's groupings. The page sends its visit
 * (`triedFileParam`), the server words it (`services/groupings_tried.py`), and both sides read
 * `groupings-tried.cases.json` so the file's words are `savedSentence`'s, case by case.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import cases from './groupings-tried.cases.json'
import {
  qualTriedFileParam, readSavedGroupingsTried, recordTried, resetTriedCacheForTests, savedSentence,
  triedFileParam, triedStorageKey, EMPTY_TRIED,
} from './groupings-tried'

beforeEach(() => {
  sessionStorage.clear()
  resetTriedCacheForTests()
})

describe('the words a file prints are savedSentence\'s (the server reads the same cases)', () => {
  it.each(cases.map((c, i) => [i, c] as const))('case %i', (_i, c) => {
    expect(savedSentence(c.value, c.what as 'variables' | 'codes')).toBe(c.sentence)
  })

  it('the cases reach every branch the server mirrors', () => {
    const sentences = cases.map(c => c.sentence)
    expect(sentences).toContain(null)
    expect(sentences.some(s => s?.includes('(this one)'))).toBe(true)
    expect(sentences.some(s => s?.includes('compared these by'))).toBe(true)
    expect(sentences.some(s => s?.includes('compared the codes by'))).toBe(true)
    expect(sentences.some(s => s?.includes('by 1 grouping:'))).toBe(true)
    expect(sentences.some(s => s?.includes(' 1 variable by'))).toBe(true)
  })
})

describe('triedFileParam — what a comparison CSV is sent', () => {
  const visit = {
    groupings: [{ token: '4', name: 'Teacher_ID' }, { token: '2|4', name: 'School × Teacher_ID' }],
    variables: ['column:3', 'column:5', 'column:6'],
  }

  it('is the saved record as JSON, the current grouping named and the variables counted', () => {
    const sent = triedFileParam(visit, '2|4', true)!
    expect(readSavedGroupingsTried(JSON.parse(sent))).toEqual({
      groupings: ['Teacher_ID', 'School × Teacher_ID'], current: 'School × Teacher_ID', variables: 3,
    })
    expect(savedSentence(JSON.parse(sent), 'variables')).toBe(
      'Made in a visit that compared 3 variables by 2 groupings: Teacher_ID; School × Teacher_ID (this one).')
  })

  it('counts no variables for the code comparison, and marks nothing it has not shown', () => {
    expect(JSON.parse(triedFileParam(visit, '9', false)!)).toEqual({
      groupings: ['Teacher_ID', 'School × Teacher_ID'], current: null, variables: null,
    })
  })

  it('sends nothing for a visit that has shown nothing, so the file has no line', () => {
    expect(triedFileParam(EMPTY_TRIED, '4', true)).toBeUndefined()
  })
})

describe('qualTriedFileParam — the code comparison\'s file reads the visit at the click', () => {
  const key = triedStorageKey(7, 1, 'qualitative-comparison')

  it('reads what the page recorded, the current grouping marked', () => {
    recordTried(key, { token: 'a:role', name: 'Role', variableKeys: [] })
    recordTried(key, { token: 'c:17', name: 'School', variableKeys: [] })
    const sent = qualTriedFileParam(key, { kind: 'column', columnId: 17 })!
    expect(JSON.parse(sent)).toEqual({ groupings: ['Role', 'School'], current: 'School', variables: null })
  })

  it('sends nothing without a visit', () => {
    expect(qualTriedFileParam(key, { kind: 'column', columnId: 17 })).toBeUndefined()
  })

  it('sends nothing without a key or a grouping, even when the visit has shown some', () => {
    recordTried(key, { token: 'c:17', name: 'School', variableKeys: [] })
    expect(qualTriedFileParam(key, { kind: 'column', columnId: 17 })).toBeDefined()   // control
    expect(qualTriedFileParam(null, { kind: 'column', columnId: 17 })).toBeUndefined()
    expect(qualTriedFileParam(key, null)).toBeUndefined()
  })
})
