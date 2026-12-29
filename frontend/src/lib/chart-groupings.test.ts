/** #2026 / row 62 (3c-2) — what a chart's *Group by* offers, over a payload shaped as the server sends it. */
import { describe, expect, it } from 'vitest'
import type { AnalysisColumnsResponse } from '@/lib/api/metrics'
import { WITHHELD_OPTION_NOTE } from '@/lib/analysis-scope'
import {
  BY_DATASET, canGroupAcrossDatasets, chartGroupingOptions, firstGroupingVariable, groupingLeavesADatasetOut,
  groupingNameOf, type ChartedSelection, type SharedGrouping,
} from './chart-groupings'

const NAMES = { 1: 'Before', 2: 'After', 3: 'HR list', 9: 'Participants' } as Record<number, string>
const col = (id: number, dataset_id: number, column_type: string, column_name: string, over = {}) => ({
  id, dataset_id, dataset_name: NAMES[dataset_id], column_code: null, column_name, column_text: column_name,
  column_type, scale_labels: null, equivalence_group_id: null, domain_ids: [], ...over,
})
const DATA = {
  datasets: [
    { id: 1, name: 'Before', participant_linked: true, columns: [
      col(11, 1, 'numeric', 'Score'), col(12, 1, 'ordinal', 'Agreement'), col(13, 1, 'binary', 'Returned'), col(14, 1, 'nominal', 'School'),
    ] },
    { id: 2, name: 'After', participant_linked: true, columns: [col(21, 2, 'numeric', 'Score'), col(22, 2, 'nominal', 'School')] },
    { id: 3, name: 'HR list', participant_linked: false, columns: [col(31, 3, 'numeric', 'Score'), col(32, 3, 'nominal', 'Team')] },
    { id: 9, name: 'Participants', participant_linked: true, columns: [col(91, 9, 'binary', 'Trust (code)'), col(92, 9, 'numeric', 'Age')] },
  ],
  domains: [], demographics: [], people_dataset_id: 9,
} as unknown as AnalysisColumnsResponse

const charted = (datasets: number[], columns: number[] = [101, 102], domains: number[] = []): ChartedSelection =>
  ({ datasetIds: new Set(datasets), columnIds: new Set(columns), domainIds: new Set(domains) })
const SHARED: SharedGrouping[] = [{
  anchor: { id: 14, column_name: 'School', column_text: 'School', dataset_id: 1, dataset_name: 'Before', subtype: null } as SharedGrouping['anchor'],
  label: 'School', datasetNames: ['Before', 'After'],
}]
const offer = (sel: ChartedSelection, over: Partial<Parameters<typeof chartGroupingOptions>[2]> = {}, data = DATA) =>
  chartGroupingOptions(data, sel, { value: null, shared: [], byDataset: false, ...over })
const shape = (m: ReturnType<typeof offer>) =>
  m.groups.map(g => [g.label, !!g.disabled, g.options.map(o => `${o.label}${o.disabled ? ' [off]' : ''}`)])

describe('one survey charted', () => {
  it('its own variables and the participant table’s, yes/no and ratings among them; the rest say why not', () => {
    expect(shape(offer(charted([1])))).toEqual([
      ['Before', false, ['Agreement', 'Returned', 'School — Before']],
      ['Participants', false, ['Trust (code)']],
      ['After — needs a variable from this dataset', true, ['School — After']],
      ['HR list — needs a variable from this dataset', true, ['Team']],
    ])
  })

  it('an unlinked list cannot be grouped by a person’s answer, and says what it needs', () => {
    expect(shape(offer(charted([3]))).map(g => g.slice(0, 2))).toEqual([
      ['HR list', false], ['Before — needs a variable from this dataset', true],
      ['After — needs a variable from this dataset', true], ['Participants — needs records linked to participants', true],
    ])
  })

  it('a variable charted alone cannot group itself, and can beside another or through a group', () => {
    const self = (sel: ChartedSelection) => offer(sel).groups[0].options.find(o => o.token === '14')!
    expect(self(charted([1], [14]))).toMatchObject({ disabled: true, label: 'School — Before — is the variable charted' })
    expect(self(charted([1], [14, 12])).disabled).toBe(false)
    expect(self(charted([1], [14], [5])).disabled).toBe(false)
  })
})

describe('several datasets charted', () => {
  it('a variable group: by dataset, what they share, and a person’s answer', () => {
    expect(shape(offer(charted([1, 2], [], [5]), { shared: SHARED, byDataset: true }))).toEqual([
      ['Across these datasets', false, ['By Dataset', 'School']],
      ['Participants', false, ['Trust (code)']],
      ['Before — needs a variable the datasets share', true, ['Agreement', 'Returned']],
      ['After — needs a variable the datasets share', true, ['School']],
      ['HR list — needs a variable the datasets share', true, ['Team']],
    ])
  })

  it('variables side by side: a person’s answer alone', () => {
    const m = offer(charted([1, 2], [11, 21]))
    expect(shape(m).filter(g => !g[1])).toEqual([['Participants', false, ['Trust (code)']]])
    expect(m.groups[1].label).toBe('Before — needs variables from one dataset')
  })

  it('a shared variable hidden while blind is named and cannot be chosen', () => {
    const hidden = [{ ...SHARED[0], anchor: { ...SHARED[0].anchor, withheld_while_blind: true } }]
    expect(offer(charted([1, 2], [], [5]), { shared: hidden, byDataset: false }).groups[0].options)
      .toMatchObject([{ label: `School — ${WITHHELD_OPTION_NOTE}`, disabled: true }])
  })
})

describe('the chosen variable, and the second menu', () => {
  it('is always named, wherever it is listed', () => {
    expect(offer(charted([1]), { value: 91 }).held).toBeNull()
    expect(offer(charted([1]), { value: 22 }).held).toBeNull()               // listed, disabled: still an option
    expect(offer(charted([1, 2], [], [5]), { value: 14, shared: SHARED }).held).toBeNull()
    expect(offer(charted([1]), { value: 92 }).held!.label).toBe('Age — Participants (cannot form groups)')
    expect(offer(charted([1]), { value: 999 }).held!.label).toBe('A variable no longer in this project')
  })

  it('never offers the first again', () => {
    const second = offer(charted([1, 2], [], [5]), { value: null, taken: 14, shared: SHARED })
    expect(second.groups.flatMap(g => g.options.map(o => o.token))).not.toContain('14')
  })

  it('*Add dimension* takes the first that can be chosen, never *By Dataset*', () => {
    expect(firstGroupingVariable(offer(charted([1])))).toBe(12)
    expect(firstGroupingVariable(offer(charted([1, 2], [], [5]), { shared: SHARED, byDataset: true }))).toBe(14)
    expect(firstGroupingVariable(offer(charted([1, 2], [], [5]), { byDataset: true }))).toBe(91)
    expect(firstGroupingVariable(offer(charted([3], [32]), {}, { ...DATA, people_dataset_id: null }))).toBeNull()
  })
})

describe('whether several datasets can be grouped at all', () => {
  it('only through participants: a table with a category in it, and a charted record linked', () => {
    expect(canGroupAcrossDatasets(DATA, new Set([1, 2]))).toBe(true)
    expect(canGroupAcrossDatasets(DATA, new Set([1, 3]))).toBe(true)
    expect(canGroupAcrossDatasets({ ...DATA, people_dataset_id: null }, new Set([1, 2]))).toBe(false)
    expect(canGroupAcrossDatasets(undefined, new Set([1, 2]))).toBe(false)
    const unlinked = structuredClone(DATA)
    for (const ds of unlinked.datasets) ds.participant_linked = false
    expect(canGroupAcrossDatasets(unlinked, new Set([1, 2]))).toBe(false)
    const noCategory = structuredClone(DATA)
    noCategory.datasets[3].columns = noCategory.datasets[3].columns.filter(c => c.column_type === 'numeric')
    expect(canGroupAcrossDatasets(noCategory, new Set([1, 2]))).toBe(false)
  })
})

describe('which grouping a link holds has to go', () => {
  const both = charted([1, 2], [], [5])
  it('one survey’s own variable over two surveys', () => {
    expect(groupingLeavesADatasetOut(DATA, both, [], 14)).toBe(true)
    expect(groupingLeavesADatasetOut(DATA, both, [], 32)).toBe(true)
  })

  it('not one they share, nor a person’s, nor any over one survey', () => {
    expect(groupingLeavesADatasetOut(DATA, both, SHARED, 14)).toBe(false)
    expect(groupingLeavesADatasetOut(DATA, both, [], 91)).toBe(false)
    expect(groupingLeavesADatasetOut(DATA, charted([1]), [], 22)).toBe(false)   // the chart says nobody is in a group
    expect(groupingLeavesADatasetOut(DATA, both, [], null)).toBe(false)
  })

  it('not a variable the list does not name, nor while there is no list', () => {
    expect(groupingLeavesADatasetOut(DATA, both, [], 999)).toBe(false)
    expect(groupingLeavesADatasetOut(undefined, both, [], 14)).toBe(false)
  })

  it('nor a person’s when no charted record is linked: the chart then says who is left out', () => {
    const unlinked = structuredClone(DATA)
    for (const ds of unlinked.datasets) ds.participant_linked = false
    expect(groupingLeavesADatasetOut(unlinked, both, [], 91)).toBe(false)
  })
})

it('names a variable for a label, and nothing it cannot find', () => {
  expect(groupingNameOf(DATA, 91)).toBe('Trust (code)')
  expect([groupingNameOf(DATA, 999), groupingNameOf(DATA, null), groupingNameOf(undefined, 91)]).toEqual([null, null, null])
  expect(BY_DATASET).not.toMatch(/^\d+$/)
})
