/**
 * #2026 / row 62 (3c-2) — when *Group by* is offered at all, and which variables two datasets share.
 * What the menu then holds is `lib/chart-groupings.test.ts`'s.
 */
import { describe, expect, it } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useAnalysisDerived } from './useAnalysisDerived'
import type { AnalysisColumnsResponse, MetricDefinitionResponse } from '@/lib/api'

const NAMES: Record<number, string> = { 1: 'Before', 2: 'After', 9: 'Participants' }
const col = (id: number, dataset_id: number, column_type: string, name: string) => ({
  id, dataset_id, dataset_name: NAMES[dataset_id], column_code: null, column_name: name, column_text: name,
  column_type, scale_labels: null, equivalence_group_id: null, domain_ids: [],
})
const listed = (id: number, dataset_id: number, name: string, subtype: string | null = null) =>
  ({ id, column_name: name, column_text: name, dataset_id, dataset_name: NAMES[dataset_id], subtype })
const data = (linked = true): AnalysisColumnsResponse => ({
  datasets: [
    { id: 1, name: 'Before', participant_linked: linked, columns: [col(11, 1, 'numeric', 'Score'), col(14, 1, 'nominal', 'Role')] },
    { id: 2, name: 'After', participant_linked: linked, columns: [col(21, 2, 'numeric', 'Score'), col(24, 2, 'nominal', 'role ')] },
    { id: 9, name: 'Participants', participant_linked: true, columns: [col(91, 9, 'binary', 'Trust (code)'), col(94, 9, 'nominal', 'Role')] },
  ],
  domains: [
    { id: 50, name: 'Both', member_count: 2, datasets: ['Before', 'After'] },
    { id: 51, name: 'With the table', member_count: 2, datasets: ['Participants', 'Before'] },
  ],
  // The server lists the participant table's own beside the surveys'.
  demographics: [listed(94, 9, 'Role'), listed(14, 1, 'Role'), listed(24, 2, 'role ')],
  people_dataset_id: 9,
})
const metric = (id: number, type: string) =>
  ({ id, metric_type: 'mean', input_source_type: type, input_source_id: id, results: [] }) as unknown as MetricDefinitionResponse

function derive(columns: number[], domains: number[], payload = data()) {
  return renderHook(() => useAnalysisDerived({
    selectedMetrics: [...columns.map(c => metric(c, 'dataset_column')), ...domains.map(d => metric(d, 'dataset_domain'))],
    customOrder: [], sortOrder: 'none', metricType: 'mean', selectedColumnIds: new Set(columns), selectedDomainIds: new Set(domains),
    chartTypeParam: null, excludeValues: [], groupingColumnId: null, groupingMode: 'column', labelMode: 'short',
    analysisColumnsData: payload,
    columnsData: { columns: payload.datasets.flatMap(d => d.columns) } as never,
    domainsData: undefined,
  })).result.current
}

describe('variables of two surveys side by side', () => {
  it('can be grouped, through participants', () => {
    const d = derive([11, 21], [])
    expect([d.canGroupBy, d.groupByAvailability.datasetGroupingAvailable]).toEqual([true, false])
    expect([...d.charted.datasetIds].sort()).toEqual([1, 2])
  })

  it('cannot where no record is linked: the reason, as before', () => {
    const d = derive([11, 21], [], data(false))
    expect(d.canGroupBy).toBe(false)
    expect(d.groupByDisabledReason).toBe('Select variables from one dataset to enable Group By')
  })

  it('beside a variable group they still cannot', () => {
    expect(derive([11], [50]).canGroupBy).toBe(false)
  })
})

describe('what the datasets of a variable group share', () => {
  it('a variable each holds under one name, held by the first', () => {
    expect(derive([], [50]).sharedGroupings.map(s => [s.anchor.id, s.label, s.datasetNames])).toEqual([[14, 'Role', ['Before', 'After']]])
  })

  it('is never held by the participant table’s, which the server pairs with nothing', () => {
    expect(derive([], [51]).sharedGroupings.map(s => s.anchor.id)).toEqual([14])
  })

  it('nothing is shared by one dataset alone', () => {
    expect(derive([11], []).sharedGroupings).toEqual([])
  })
})
