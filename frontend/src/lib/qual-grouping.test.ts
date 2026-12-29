/**
 * #1357 LIVE-07 — the one reading of "what the comparison and the bar chart group by".
 * The server takes exactly one of `group_by_subtype` and `group_by_column_id` (D166); every
 * request, file, key and saved chart goes through these.
 */
import { describe, it, expect } from 'vitest'
import {
  groupingCsvParams, groupingFromToken, groupingRequestFields, groupingToken, isGroupedPayload, qualGroupingFrom,
} from './qual-grouping'

describe('qualGroupingFrom — the one reader of a URL or a saved chart', () => {
  it('a column id, an attribute, or nothing', () => {
    expect(qualGroupingFrom(null, 91)).toEqual({ kind: 'column', columnId: 91 })
    expect(qualGroupingFrom(null, '91')).toEqual({ kind: 'column', columnId: 91 })
    expect(qualGroupingFrom('role', null)).toEqual({ kind: 'attribute', subtype: 'role' })
    expect(qualGroupingFrom('', '')).toBeNull()
    expect(qualGroupingFrom(undefined, undefined)).toBeNull()
  })

  it('a column wins over an attribute (this build never writes both; the server refuses both)', () => {
    expect(qualGroupingFrom('role', 91)).toEqual({ kind: 'column', columnId: 91 })
  })

  it.each([['0'], ['-3'], ['2.5'], ['abc'], [' '], [true], [{}]])('an id that names nothing (%s) falls back to the attribute', id => {
    expect(qualGroupingFrom('role', id)).toEqual({ kind: 'attribute', subtype: 'role' })
    expect(qualGroupingFrom(null, id)).toBeNull()
  })
})

describe('the request, the file and the key name exactly one', () => {
  it('a column', () => {
    const g = { kind: 'column', columnId: 91 } as const
    expect(groupingRequestFields(g)).toEqual({ group_by_column_id: 91 })
    expect(groupingCsvParams(g)).toEqual({ group_by_column_id: '91' })
  })

  it('an attribute', () => {
    const g = { kind: 'attribute', subtype: 'role' } as const
    expect(groupingRequestFields(g)).toEqual({ group_by_subtype: 'role' })
    expect(groupingCsvParams(g)).toEqual({ group_by_subtype: 'role' })
  })

  it('none', () => {
    expect(groupingRequestFields(null)).toEqual({})
    expect(groupingCsvParams(null)).toEqual({})
  })

  it('a token round-trips, and keeps a column apart from an attribute spelled like its id', () => {
    for (const g of [
      { kind: 'column', columnId: 91 } as const,
      { kind: 'attribute', subtype: '91' } as const,
      { kind: 'attribute', subtype: 'c:91' } as const,   // a subtype holding the column prefix
      { kind: 'attribute', subtype: 'Age: banded' } as const,
    ]) {
      expect(groupingFromToken(groupingToken(g))).toEqual(g)
    }
    expect(groupingToken({ kind: 'column', columnId: 91 })).not.toBe(groupingToken({ kind: 'attribute', subtype: '91' }))
    expect(groupingToken(null)).toBe('')
    expect(groupingFromToken('')).toBeNull()
  })
})

describe('isGroupedPayload — the bar chart draws groups only from a grouped answer', () => {
  it.each([
    [{ group_by: 'role', group_by_column_id: null }, true],
    [{ group_by: null, group_by_column_id: 91 }, true],
    [{ group_by: null, group_by_column_id: null }, false],
    [{ group_by: null }, false],   // a server from before the column member
  ])('%o → %s', (payload, grouped) => {
    expect(isGroupedPayload(payload)).toBe(grouped)
  })
})
