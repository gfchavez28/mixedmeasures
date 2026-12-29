/**
 * #1607 session E — what a saved chart's settings give the Canvas (and its Word export, which reads
 * the same extractors): the saved visit's line, and the groups the comparison leaves out.
 */
import { describe, it, expect } from 'vitest'
import { extractComparisonParams, extractQualComputeParams } from './inline-chart-params'

const SAVED = { groupings: ['Teacher_ID', 'School × Teacher_ID', 'School'], current: 'School', variables: 4 }

describe('a saved comparison on the Canvas', () => {
  it('prints the visit it was made in, and names the groups it leaves out', () => {
    const p = extractComparisonParams({ column_ids: [5], compare_by: 2, exclude_groups: ['Frankin'], groupings_tried: SAVED })
    expect(p.groupingsTried).toBe('Made in a visit that compared 4 variables by 3 groupings: Teacher_ID; School × Teacher_ID; School (this one).')
    expect(p.excludedGroups).toEqual(['Frankin'])
  })

  it('a chart saved before session E says neither, and a damaged record is none', () => {
    expect(extractComparisonParams({ column_ids: [5], compare_by: 2 }).groupingsTried).toBeNull()
    expect(extractComparisonParams({ column_ids: [5], compare_by: 2 }).excludedGroups).toEqual([])
    expect(extractComparisonParams({ column_ids: [5], compare_by: 2, groupings_tried: 'School' }).groupingsTried).toBeNull()
  })

  it('a comparison that cannot run names no excluded groups', () => {
    expect(extractComparisonParams({ column_ids: [], exclude_groups: ['Frankin'] }).excludedGroups).toEqual([])
  })

  it('a saved code comparison prints its visit too', () => {
    const p = extractQualComputeParams({
      tab: 'relationships', rel_view: 'comparisons', group_by: 'role', code_ids: [1],
      groupings_tried: { groupings: ['Role'], current: 'Role', variables: null },
    })
    expect(p.groupingsTried).toBe('Made in a visit that compared the codes by 1 grouping: Role.')
  })
})
