import { describe, expect, it } from 'vitest'
import {
  COMPARISON_CORRECTIONS, DEFAULT_LIST_CORRECTION, LIST_CORRECTIONS, LIST_CORRECTION_CHOICE, comparisonCorrection,
  describeListP, isAdjusted, offeredCorrections, pairsMethodNote, readListCorrection, starredP, variablesMethodNote,
} from './list-correction'

const holm = (family_size: number) => ({ correction: 'holm', family_size })

describe('what a saved chart or a link means', () => {
  // The same table as `test_correlation_correction_2018.py::TestTheSavedSetting`.
  it.each([
    [undefined, undefined, 'holm'], [undefined, false, 'holm'], [undefined, true, 'bonferroni'],
    ['none', undefined, 'none'], ['none', true, 'none'], ['holm', true, 'holm'],
    ['bonferroni', undefined, 'bonferroni'], ['bh', undefined, 'holm'], [['none'], undefined, 'holm'],
    [null, undefined, 'holm'], ['', false, 'holm'],
  ])('%j with bonferroni %j is %s', (word, bonferroni, want) => {
    expect(readListCorrection(word, bonferroni)).toBe(want)
  })

  it('nobody has to ask for Holm', () => {
    expect(DEFAULT_LIST_CORRECTION).toBe('holm')
  })
})

describe('what the control offers', () => {
  it('Holm and None, and Bonferroni only while something saved holds it', () => {
    expect(offeredCorrections('holm')).toEqual(['holm', 'none'])
    expect(offeredCorrections('none')).toEqual(['holm', 'none'])
    expect(offeredCorrections('bonferroni')).toEqual(['holm', 'none', 'bonferroni'])
  })

  it('every choice has a name and a line saying what it does', () => {
    for (const c of LIST_CORRECTIONS) {
      expect(LIST_CORRECTION_CHOICE[c].label).not.toBe('')
      expect(LIST_CORRECTION_CHOICE[c].hint('pair')).toMatch(/^Stars .*how many pairs are tested/)
      expect(LIST_CORRECTION_CHOICE[c].hint('variable')).toMatch(/^Stars .*how many variables are tested/)
    }
  })
})

describe('the same setting on a group comparison', () => {
  // The same table as `test_comparison_correction_1859.py::test_what_a_saved_comparison_means`.
  it.each([[undefined, 'holm'], ['none', 'none'], ['holm', 'holm'], ['bonferroni', 'holm'], ['bh', 'holm'],
    [['none'], 'holm'], [null, 'holm']])('%j is %s: Bonferroni belongs to a saved correlation', (word, want) => {
    expect(comparisonCorrection(word)).toBe(want)
  })

  it('offers what the request takes', () => {
    expect([...COMPARISON_CORRECTIONS]).toEqual(['holm', 'none'])
  })
})

describe('which p is which', () => {
  it('a star reads the adjusted p and nothing else', () => {
    expect(starredP({ p: 0.001, p_adjusted: 0.2 })).toBe(0.2)
    expect(starredP({ p: 0.001, p_adjusted: 0 })).toBe(0)          // a real 0 is a value
    expect(starredP({ p: 0.001, p_adjusted: null })).toBeNull()
    expect(starredP({ p: 0.001 })).toBeNull()                      // an older server: no star
  })

  it('says both, or the one there is', () => {
    const t = { p: 0.003, p_adjusted: 0.009 }
    expect(describeListP(t, holm(3))).toBe('p = .003, adjusted p = .009')
    expect(describeListP({ p: 0.0001, p_adjusted: 0.0004 }, holm(3))).toBe('p < .001, adjusted p < .001')
    expect(describeListP({ p: 0.003, p_adjusted: 0.003 }, holm(1))).toBe('p = .003')
    expect(describeListP({ p: 0.003, p_adjusted: 0.003 }, { correction: 'none', family_size: 3 })).toBe('p = .003')
    expect(describeListP({ p: null, p_adjusted: null }, holm(3))).toBe('')
  })

  it('one test is never corrected', () => {
    expect(isAdjusted(holm(1))).toBe(false)
    expect(isAdjusted(holm(2))).toBe(true)
    expect(isAdjusted({ correction: 'none', family_size: 45 })).toBe(false)
  })
})

describe('the sentence under the table', () => {
  // #1607 session E (2026-12-18): D417's "These tests are exploratory: … read a star as something
  // to look into" was removed as advice a researcher does not need; nothing may bring it back.
  const NO_ADVICE = /exploratory|look into|confirmed result/

  it('names the method and the count the SERVER stated', () => {
    expect(pairsMethodNote(holm(45), 45, 'stars')).toBe(
      'p is adjusted across the 45 pairs tested (Holm); the stars read the adjusted p.')
    expect(pairsMethodNote({ correction: 'bonferroni', family_size: 3 }, 3, 'p')).toBe(
      'p is adjusted across the 3 pairs tested (Bonferroni); the p in brackets is the adjusted one.')
    expect(pairsMethodNote(holm(3), 3, 'none')).toBe('p is adjusted across the 3 pairs tested (Holm).')
  })

  it('says when nothing was corrected', () => {
    expect(pairsMethodNote({ correction: 'none', family_size: 45 }, 45, 'stars')).toBe(
      'p is not corrected for the 45 pairs tested, so some can fall below .05 by chance.')
  })

  it('gives no advice on how to read a star (session E)', () => {
    for (const cell of ['stars', 'p', 'column', 'none'] as const) {
      expect(pairsMethodNote(holm(45), 45, cell)).not.toMatch(NO_ADVICE)
      expect(pairsMethodNote({ correction: 'none', family_size: 45 }, 45, cell)).not.toMatch(NO_ADVICE)
    }
  })

  it('counts out the pairs that could not be tested', () => {
    expect(pairsMethodNote(holm(6), 10, 'none')).toBe(
      'p is adjusted across the 6 pairs tested (Holm). 4 more could not be tested and are not counted.')
    expect(pairsMethodNote(holm(2), 3, 'none')).toMatch(/1 more could not be tested and is not counted\.$/)
  })

  it('claims no correction for a single pair, and says nothing when none was tested', () => {
    expect(pairsMethodNote(holm(1), 1, 'stars')).toBe('1 pair was tested, so there is nothing to correct for.')
    expect(pairsMethodNote(holm(0), 3, 'stars')).toBeNull()
  })

  it('names a correction this build does not know rather than relabelling it', () => {
    expect(pairsMethodNote({ correction: 'sidak', family_size: 3 }, 3, 'none')).toContain('(sidak)')
  })
})

describe('the sentences under a group comparison', () => {

  it('names the method, the count, the interval that is not adjusted, and what could not be tested', () => {
    expect(variablesMethodNote(holm(5), 6, 'd')).toBe(
      'p is adjusted across the 5 variables tested (Holm); the stars read the adjusted p. The interval of d is not adjusted. 1 more could not be tested and is not counted.')
  })

  it('names an interval only where one is printed beside an adjusted p', () => {
    expect(variablesMethodNote(holm(5), 5, null)).not.toContain('interval')
    expect(variablesMethodNote({ correction: 'none', family_size: 5 }, 5, 'd')).toBe(
      'p is not corrected for the 5 variables tested, so some can fall below .05 by chance.')
  })

  it('splits between a panel and the page, and the two halves are the whole', () => {
    const halves = (['basis', 'rest'] as const).map(p => variablesMethodNote(holm(5), 6, 'd', p))
    expect(halves[0]).toBe('p is adjusted across the 5 variables tested (Holm); the stars read the adjusted p. The interval of d is not adjusted.')
    expect(halves.join(' ')).toBe(variablesMethodNote(holm(5), 6, 'd'))
  })

  it('one variable is not a list; one tested of several has nothing to correct for', () => {
    expect(variablesMethodNote(holm(1), 1, 'd')).toBeNull()
    expect(variablesMethodNote(holm(0), 4, 'd')).toBeNull()
    expect(variablesMethodNote(holm(1), 3, 'd')).toBe(
      '1 variable was tested, so there is nothing to correct for. 2 more could not be tested and are not counted.')
    expect(variablesMethodNote(holm(1), 1, null, 'rest')).toBeNull()
  })

  it('a file has no stars to speak of', () => {
    expect(variablesMethodNote(holm(3), 3, null, 'all', 'column')).toBe(
      'p is adjusted across the 3 variables tested (Holm).')
  })

  it('gives no advice on how to read a star (session E), in either half', () => {
    for (const part of ['all', 'basis', 'rest'] as const) {
      expect(variablesMethodNote(holm(5), 6, 'd', part) ?? '').not.toMatch(/exploratory|look into|confirmed result/)
    }
  })
})
