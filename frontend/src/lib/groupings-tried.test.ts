/**
 * #1607 session E (D416) — the visit's record of the groupings a comparison page has shown, and the
 * line that says them. The record is the window's `sessionStorage`; jsdom provides one per file.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { AnalysisColumnsResponse } from '@/lib/api/metrics'
import {
  EMPTY_TRIED, excludedGroupsSentence, groupingsTriedSentence, pairName, readSavedGroupingsTried, readTried,
  recordTried, resetTriedCacheForTests, savedGroupingsTried, savedSentence, shownComparison, subscribeTried,
  triedStorageKey, visitSentence, withQualGroupingsTried, GROUPINGS_TRIED_KEY,
} from './groupings-tried'

const col = (id: number, dataset_id: number, column_type: string, column_name: string) => ({
  id, dataset_id, dataset_name: { 1: 'Before', 2: 'After' }[dataset_id]!, column_code: null,
  column_name, column_text: column_name, column_type, scale_labels: null, equivalence_group_id: null, domain_ids: [],
})
// School is in both surveys, so the menus (#1777) and the line call it "School — Before".
const COLUMNS = {
  datasets: [
    { id: 1, name: 'Before', participant_linked: true, columns: [
      col(11, 1, 'numeric', 'Score'), col(13, 1, 'binary', 'Returned'), col(14, 1, 'nominal', 'School'),
      col(15, 1, 'ordinal', 'Agreement'),
    ] },
    { id: 2, name: 'After', participant_linked: false, columns: [col(22, 2, 'nominal', 'School')] },
  ],
  domains: [],
  demographics: [],
  people_dataset_id: null,
} as unknown as AnalysisColumnsResponse

const KEY = triedStorageKey(1, 7, 'comparisons')
const shown = (token: string, name: string, variableKeys: string[] = []) => ({ token, name, variableKeys })

beforeEach(() => {
  sessionStorage.clear()
  resetTriedCacheForTests()
})

describe('the line on the page', () => {
  it('names every grouping in the order tried, marks the one on screen, and counts the variables', () => {
    expect(groupingsTriedSentence({ groupings: ['Teacher_ID', 'School × Teacher_ID', 'School'], variables: 5 }, 'School'))
      .toBe('In this visit you have compared 5 variables by 3 groupings: Teacher_ID; School × Teacher_ID; School (shown here).')
  })

  it('is said from the FIRST grouping, with nothing marked', () => {
    expect(groupingsTriedSentence({ groupings: ['School'], variables: 4 }, 'School'))
      .toBe('In this visit you have compared 4 variables by 1 grouping: School.')
    expect(groupingsTriedSentence({ groupings: ['School'], variables: 1 }, 'School'))
      .toBe('In this visit you have compared 1 variable by 1 grouping: School.')
  })

  it('says "the codes" where the list is every code (the qualitative page)', () => {
    expect(groupingsTriedSentence({ groupings: ['Role', 'School'], variables: null }, 'Role'))
      .toBe('In this visit you have compared the codes by 2 groupings: Role (shown here); School.')
  })

  it('says nothing when nothing has been shown', () => {
    expect(groupingsTriedSentence({ groupings: [], variables: 0 }, null)).toBeNull()
    expect(visitSentence(EMPTY_TRIED, '14', true)).toBeNull()
  })

  it('a saved chart speaks of the visit it was made in', () => {
    expect(groupingsTriedSentence({ groupings: ['Teacher_ID', 'School'], variables: 4 }, 'School', true))
      .toBe('Made in a visit that compared 4 variables by 2 groupings: Teacher_ID; School (this one).')
  })

  it('a grouping on screen that the visit has not recorded is marked nowhere', () => {
    const t = recordTried(KEY, shown('11', 'Score', ['column:1']))
    expect(visitSentence(t, '99', true)).toBe('In this visit you have compared 1 variable by 1 grouping: Score.')
  })
})

describe('the record', () => {
  it('keeps the order first shown, and the same grouping twice is one', () => {
    recordTried(KEY, shown('14', 'School', ['column:1']))
    recordTried(KEY, shown('13', 'Returned', ['column:1']))
    const t = recordTried(KEY, shown('14', 'School', ['column:1']))
    expect(t.groupings.map(g => g.name)).toEqual(['School', 'Returned'])
  })

  it('counts every variable tested in the visit, so a list narrowed after looking still says the first (D415)', () => {
    recordTried(KEY, shown('14', 'School', ['column:1', 'column:2', 'column:3', 'column:4', 'column:5']))
    const t = recordTried(KEY, shown('13', 'Returned', ['column:2', 'column:3']))
    expect(t.variables).toHaveLength(5)
    expect(visitSentence(t, '13', true)).toMatch(/^In this visit you have compared 5 variables by 2 groupings/)
  })

  it('a column and a variable group with the same id are two variables', () => {
    const t = recordTried(KEY, shown('14', 'School', ['column:3', 'domain:3']))
    expect(t.variables).toEqual(['column:3', 'domain:3'])
  })

  it('records nothing new for the same thing again: the same object, and no reader woken', () => {
    const first = recordTried(KEY, shown('14', 'School', ['column:1']))
    const woken = vi.fn()
    const off = subscribeTried(woken)
    const again = recordTried(KEY, shown('14', 'School', ['column:1']))
    off()
    expect(again).toBe(first)
    expect(woken).not.toHaveBeenCalled()
  })

  it('a grouping renamed during the visit keeps its place under its new name', () => {
    recordTried(KEY, shown('14', 'School', []))
    recordTried(KEY, shown('13', 'Returned', []))
    const t = recordTried(KEY, shown('14', 'Campus', []))
    expect(t.groupings.map(g => g.name)).toEqual(['Campus', 'Returned'])
  })

  it('survives a reload: the window keeps it', () => {
    recordTried(KEY, shown('14', 'School', ['column:1']))
    resetTriedCacheForTests()   // what a reload does to the module
    expect(readTried(KEY).groupings).toEqual([{ token: '14', name: 'School' }])
  })

  it('is per project, per person and per page: another coder starts with nothing', () => {
    recordTried(KEY, shown('14', 'School', ['column:1']))
    expect(readTried(triedStorageKey(1, 8, 'comparisons'))).toBe(EMPTY_TRIED)
    expect(readTried(triedStorageKey(2, 7, 'comparisons'))).toBe(EMPTY_TRIED)
    expect(readTried(triedStorageKey(1, 7, 'qualitative-comparison'))).toBe(EMPTY_TRIED)
  })

  it('reads a damaged record as none, never a crash', () => {
    sessionStorage.setItem(KEY, '{not json')
    expect(readTried(KEY)).toBe(EMPTY_TRIED)
    resetTriedCacheForTests()
    sessionStorage.setItem(KEY, JSON.stringify({ groupings: [{ token: 3 }, { token: '14', name: 'School' }], variables: [1, 'column:1'] }))
    expect(readTried(KEY)).toEqual({ groupings: [{ token: '14', name: 'School' }], variables: ['column:1'] })
  })
})

describe('what the Quantitative page counts as shown', () => {
  const answer = (rows: { test: unknown; source_type?: string; source_id: number }[]) =>
    ({ rows: rows.map(r => ({ source_type: 'column', ...r })) })

  it('a comparison whose tests ran, named as the menus name it', () => {
    expect(shownComparison(answer([{ test: {}, source_id: 11 }]), false, 14, null, COLUMNS))
      .toEqual({ token: '14', name: 'School — Before', variableKeys: 'column:11' })
  })

  it('two groupings at once are ONE grouping, named as the pair (#2041: the payload names the first)', () => {
    // One dataset: named once, wherever a name needs it.
    expect(shownComparison(answer([{ test: {}, source_id: 11 }]), false, 14, 13, COLUMNS))
      .toEqual({ token: '14|13', name: 'School × Returned — Before', variableKeys: 'column:11' })
    // One dataset, no name another dataset shares: no dataset at all, as the menus.
    expect(shownComparison(answer([{ test: {}, source_id: 11 }]), false, 13, 15, COLUMNS)?.name).toBe('Returned × Agreement')
    // Two datasets: each named as the menus name it.
    expect(shownComparison(answer([{ test: {}, source_id: 11 }]), false, 22, 13, COLUMNS)?.name)
      .toBe('School — After × Returned')
    expect(pairName('School', 'Teacher_ID')).toBe('School × Teacher_ID')
    expect(pairName('School', null)).toBe('School')
  })

  it('nothing while the answer is in flight, nothing with no test run, nothing with no grouping', () => {
    expect(shownComparison(answer([{ test: {}, source_id: 11 }]), true, 14, null, COLUMNS)).toBeNull()
    expect(shownComparison(answer([{ test: null, source_id: 11 }]), false, 14, null, COLUMNS)).toBeNull()
    expect(shownComparison(answer([{ test: {}, source_id: 11 }]), false, null, null, COLUMNS)).toBeNull()
    expect(shownComparison(undefined, false, 14, null, COLUMNS)).toBeNull()
  })

  it('counts only the variables whose test ran', () => {
    expect(shownComparison(answer([{ test: {}, source_id: 11 }, { test: null, source_id: 12 }]), false, 14, null, COLUMNS)?.variableKeys)
      .toBe('column:11')
  })

  it('nothing until the grouping can be named (the variables still loading)', () => {
    expect(shownComparison(answer([{ test: {}, source_id: 11 }]), false, 14, null, undefined)).toBeNull()
    expect(shownComparison(answer([{ test: {}, source_id: 11 }]), false, 14, 999, COLUMNS)).toBeNull()
  })
})

describe('what a saved chart keeps', () => {
  it('the names, the chart\'s own grouping, and the variables counted', () => {
    recordTried(KEY, shown('13', 'Returned', ['column:1', 'column:2']))
    const t = recordTried(KEY, shown('14', 'School', ['column:1']))
    expect(savedGroupingsTried(t, '14', true)).toEqual({ groupings: ['Returned', 'School'], current: 'School', variables: 2 })
    expect(savedGroupingsTried(t, '14', false)).toEqual({ groupings: ['Returned', 'School'], current: 'School', variables: null })
    expect(savedGroupingsTried(EMPTY_TRIED, '14', true)).toBeUndefined()
  })

  it('prints it in the past tense', () => {
    expect(savedSentence({ groupings: ['Returned', 'School'], current: 'School', variables: 2 }, 'variables'))
      .toBe('Made in a visit that compared 2 variables by 2 groupings: Returned; School (this one).')
    expect(savedSentence({ groupings: ['Role'], current: 'Role', variables: null }, 'codes'))
      .toBe('Made in a visit that compared the codes by 1 grouping: Role.')
    // A quantitative chart whose count is missing never claims it compared codes.
    expect(savedSentence({ groupings: ['Returned', 'School'], current: 'School', variables: ['5', '6'] }, 'variables'))
      .toBe('Made in a visit that compared these by 2 groupings: Returned; School (this one).')
  })

  it('reads anything malformed as no record', () => {
    for (const bad of [undefined, null, 'School', 3, {}, { groupings: 'School' }, { groupings: [] }, { groupings: [3] }]) {
      expect(readSavedGroupingsTried(bad)).toBeNull()
      expect(savedSentence(bad, 'variables')).toBeNull()
    }
    expect(readSavedGroupingsTried({ groupings: ['School'], current: 4, variables: -1 }))
      .toEqual({ groupings: ['School'], current: null, variables: null })
  })

  it('the Qualitative saver adds it to a code comparison only, read at save time', () => {
    const qkey = triedStorageKey(1, 7, 'qualitative-comparison')
    recordTried(qkey, shown('a:role', 'Role'))
    recordTried(qkey, shown('c:17', 'School'))
    const comparison = { tab: 'relationships', rel_view: 'comparisons', group_by: null, group_by_column_id: 17 }
    expect(withQualGroupingsTried(comparison, qkey)[GROUPINGS_TRIED_KEY])
      .toEqual({ groupings: ['Role', 'School'], current: 'School', variables: null })
    const cooccurrence = { tab: 'relationships', rel_view: 'cooccurrence' }
    expect(withQualGroupingsTried(cooccurrence, qkey)).toBe(cooccurrence)
    expect(withQualGroupingsTried(comparison, triedStorageKey(1, 8, 'qualitative-comparison'))).toBe(comparison)
    expect(withQualGroupingsTried(comparison, null)).toBe(comparison)
  })
})

describe('groups left out by choice', () => {
  it('names them, with semicolons since a name can hold a comma (#2023)', () => {
    expect(excludedGroupsSentence(['Frankin'])).toBe('Group left out by choice: Frankin.')
    expect(excludedGroupsSentence(['Lee, A', 'Frankin'])).toBe('Groups left out by choice: Lee, A; Frankin.')
    expect(excludedGroupsSentence([])).toBeNull()
    expect(excludedGroupsSentence(undefined)).toBeNull()
  })
})
