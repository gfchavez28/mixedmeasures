/** #2026 — what *Compare By* offers, over a payload shaped as the server sends it. */
import { describe, expect, it } from 'vitest'
import type { AnalysisColumnsResponse } from '@/lib/api/metrics'
import { WITHHELD_OPTION_NOTE } from '@/lib/analysis-scope'
import { comparisonGroupingOptions } from './comparison-groupings'

const col = (id: number, dataset_id: number, column_type: string, column_name: string, over = {}) => ({
  id, dataset_id, dataset_name: { 1: 'Before', 2: 'After', 9: 'Participants' }[dataset_id]!, column_code: null,
  column_name, column_text: column_name, column_type, scale_labels: null, equivalence_group_id: null, domain_ids: [], ...over,
})
const DATA = {
  datasets: [
    { id: 1, name: 'Before', participant_linked: true, columns: [
      col(11, 1, 'numeric', 'Score'), col(12, 1, 'ordinal', 'Agreement'), col(13, 1, 'binary', 'Returned'),
      col(14, 1, 'nominal', 'School'), col(15, 1, 'percentage', 'Attendance'),
    ] },
    { id: 2, name: 'After', participant_linked: false, columns: [col(21, 2, 'numeric', 'Score'), col(22, 2, 'nominal', 'School')] },
    { id: 9, name: 'Participants', participant_linked: true, columns: [col(91, 9, 'binary', 'Trust (code)')] },
  ],
  domains: [],
  // A demographic variable is in this list ALONE; a nominal one is in both.
  demographics: [
    { id: 16, column_name: 'Gender', column_text: 'Gender', dataset_id: 1, dataset_name: 'Before', subtype: 'gender' },
    { id: 14, column_name: 'School', column_text: 'School', dataset_id: 1, dataset_name: 'Before', subtype: null },
  ],
  people_dataset_id: 9,
} as unknown as AnalysisColumnsResponse

const offer = (analysed: number[], value: number | null = null, taken: number | null = null, data = DATA) =>
  comparisonGroupingOptions(data, new Set(analysed), value, taken)
const shape = (o: ReturnType<typeof offer>) => o.groups.map(g => [g.label, !!g.disabled, g.options.map(x => x.label)])

describe('what the menu lists', () => {
  it('every kind of category, by dataset, once each; never a number', () => {
    expect(shape(offer([]))).toEqual([
      ['Before', false, ['Agreement', 'Returned', 'School — Before', 'Gender']],
      ['After', false, ['School — After']],
      ['Participants', false, ['Trust (code)']],
    ])
  })

  it('a survey’s own variables and the participant table’s can group it; another survey’s cannot', () => {
    expect(shape(offer([1])).map(([label, off]) => [label, off])).toEqual([
      // Those that can come first, whatever the project's order.
      ['Before', false], ['Participants', false], ['After — needs a variable from this dataset', true],
    ])
  })

  it('the participant table cannot where no analysed record is linked', () => {
    expect(shape(offer([2])).map(([label, off]) => [label, off])).toEqual([
      ['After', false], ['Before — needs a variable from this dataset', true],
      ['Participants — needs records linked to participants', true],
    ])
  })

  it('without a participant table, no dataset is the exception', () => {
    const none = { ...DATA, people_dataset_id: null }
    expect(offer([1], null, null, none).groups[2].label).toBe('Participants — needs a variable from this dataset')
  })

  it('a variable hidden while blind stays, disabled, with the reason', () => {
    const blind = structuredClone(DATA)
    blind.datasets[2].columns[0].withheld_while_blind = true
    expect(offer([1], null, null, blind).groups.find(g => g.label === 'Participants')!.options[0]).toMatchObject({
      disabled: true, label: `Trust (code) — ${WITHHELD_OPTION_NOTE}`,
    })
  })
})

describe('the chosen variable is always named', () => {
  it('needs nothing extra while the menu offers it', () => {
    expect(offer([1], 14).held).toBeNull()
  })

  it.each([
    ['a number, from an older link', 11, 'Score — Before (cannot form groups)', DATA],
    ['one that is gone', 777, 'A variable no longer in this project', DATA],
    ['any, while the list loads', 14, 'Loading variables…', undefined],
  ])('%s', (_what, value, label, data) => {
    expect(comparisonGroupingOptions(data, new Set([1]), value).held).toMatchObject({ token: String(value), label, disabled: true })
  })

  it('the second menu leaves out what the first holds, and says so if it holds it too', () => {
    const second = offer([1], 14, 14)
    expect(second.groups.flatMap(g => g.options.map(o => o.token))).not.toContain('14')
    expect(second.held?.label).toBe('School — Before (already chosen above)')
  })
})
