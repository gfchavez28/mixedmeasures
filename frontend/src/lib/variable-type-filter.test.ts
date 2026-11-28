/**
 * #1762 (DW-4, DW-10) — the Variables view's type filter and its empty-list sentences.
 * The page has no jsdom harness; these are its rules, and the page was driven live.
 */
import { describe, it, expect } from 'vitest'
import { typeFilterOptions, variableListEmptyText } from './variable-type-filter'

describe('#1762 (DW-4) — the filter offers the types the dataset has, with counts', () => {
  it('only present types, in the app’s type order, each counted', () => {
    expect(typeFilterOptions(['numeric', 'nominal', 'numeric', 'identifier'], 'all')).toEqual([
      { type: 'nominal', count: 1 },
      { type: 'numeric', count: 2 },
      { type: 'identifier', count: 1 },
    ])
  })

  it('the type in force stays offered at zero (a retype emptied it)', () => {
    expect(typeFilterOptions(['nominal'], 'ordinal')).toEqual([
      { type: 'ordinal', count: 0 },
      { type: 'nominal', count: 1 },
    ])
  })

  it('an empty table offers nothing but All types', () => {
    expect(typeFilterOptions([], 'all')).toEqual([])
  })
})

describe('#1762 (DW-4, DW-10) — what an empty list says', () => {
  it('an empty TABLE says so and names the way in', () => {
    expect(variableListEmptyText(0, 0, 'all')).toBe('This table has no variables yet. Add one from the Add menu above.')
  })

  it('a filter matching nothing says which type, and the way back', () => {
    expect(variableListEmptyText(9, 0, 'ordinal')).toBe('No variables are ordinal. Choose All types to see every variable.')
  })

  it('positive: a list that shows something says nothing', () => {
    expect(variableListEmptyText(9, 3, 'numeric')).toBeNull()
  })
})
