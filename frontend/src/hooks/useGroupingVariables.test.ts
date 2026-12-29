/**
 * #1357 LIVE-07 — what the Qualitative page's grouping picker may offer: only the variables of a
 * dataset with a record linked to a participant. A dataset of unlinked records (the Ferncrest
 * example's students) groups nobody, so offering its variables was a dead end ("No comparison
 * data available."). Its columns stay NAMEABLE, so a held choice from it is still named.
 */
import { describe, it, expect } from 'vitest'
import type { AnalysisColumnsResponse } from '@/lib/api/metrics'
import { groupingColumn } from '@/test-support/grouping-variables'
import { groupingVariableLists } from './useGroupingVariables'

const STUDENTS = { id: 1, name: 'Student Assessments' }
const FIDELITY = { id: 2, name: 'Implementation Fidelity' }
const PROFILES = { id: 3, name: 'School Profiles' }

const payload = (linked: Record<number, boolean | undefined>): AnalysisColumnsResponse => ({
  datasets: [
    { ...STUDENTS, participant_linked: linked[1], columns: [
      groupingColumn(11, 'School', STUDENTS), groupingColumn(12, 'Pre_Score', STUDENTS, 'numeric')] },
    { ...FIDELITY, participant_linked: linked[2], columns: [
      groupingColumn(21, 'Outcome group', FIDELITY), groupingColumn(22, 'Fidelity_Score', FIDELITY, 'numeric')] },
    { ...PROFILES, participant_linked: linked[3], columns: [groupingColumn(31, 'Principal', PROFILES)] },
  ],
  domains: [],
  demographics: [],
} as unknown as AnalysisColumnsResponse)

const ids = (lists: { columns: { id: number }[] }[]) => lists.flatMap(ds => ds.columns.map(c => c.id))

describe('only linked datasets are offered', () => {
  it('a linked dataset’s variables are offered, an unlinked one’s are not — in the picker and the band list', () => {
    const lists = groupingVariableLists(payload({ 1: false, 2: true, 3: true }))
    expect(ids(lists.datasets)).toEqual([21, 31])
    expect(ids(lists.continuous)).toEqual([22])
  })

  it('a payload that does not say reads as NOT linked (fail closed: never a dead-end option)', () => {
    const lists = groupingVariableLists(payload({ 1: undefined, 2: true, 3: undefined }))
    expect(ids(lists.datasets)).toEqual([21])
  })

  it('every column stays nameable, linked or not, so a held choice is named', () => {
    const lists = groupingVariableLists(payload({ 1: false, 2: true, 3: true }))
    expect(lists.columnsById.get(11)?.column_name).toBe('School')
  })

  it('positive control: with every dataset linked, every categorical variable is offered', () => {
    expect(ids(groupingVariableLists(payload({ 1: true, 2: true, 3: true })).datasets)).toEqual([11, 21, 31])
  })
})
