/**
 * #1757 AQ-15 and #1737 — two facts the Analysis page decides in `useAnalysisDerived`.
 *
 * - AQ-15: a Group Aggregate cannot be grouped — the server refuses every grouping of
 *   one (`routers/metrics.py::_validate_grouping`), and the chart then showed the
 *   refusal's wire wording. Group by is disabled with its reason; the page clears a
 *   grouping already set (its existing `!canGroupBy` effect).
 * - #1737: `selectionHasOrderedScale` — any selected variable, or any member of a
 *   selected variable group, has numbered answers (`VALUE_NUMERIC_TYPES`) — withholds
 *   *Most common first*, and `effectiveCategoryOrder` draws Natural instead while it holds
 *   (and on a Cross-Tab).
 */
import { describe, it, expect } from 'vitest'
import { renderHook } from '@testing-library/react'

import { useAnalysisDerived } from './useAnalysisDerived'
import { effectiveCategoryOrder } from '@/lib/chart-data'
import type { AnalysisColumnsResponse, MetricDefinitionResponse } from '@/lib/api'

const column = (id: number, column_type: string, domain_ids: number[] = []) => ({
  id, dataset_id: 1, dataset_name: 'Survey', column_code: null, column_name: `q${id}`,
  column_text: `Question ${id}`, column_type, scale_labels: null, equivalence_group_id: null, domain_ids,
})

const COLUMNS: AnalysisColumnsResponse = {
  datasets: [{ id: 1, name: 'Survey', columns: [
    column(1, 'nominal'), column(2, 'ordinal', [50]), column(3, 'ordinal'), column(4, 'numeric'), column(5, 'demographic'),
  ] }],
  domains: [{ id: 50, name: 'Wellbeing', member_count: 1, datasets: ['Survey'] }],
  demographics: [],
}

const METRIC = { id: 9, metric_type: 'mean', input_source_type: 'dataset_domain', input_source_id: 50, results: [] } as unknown as MetricDefinitionResponse

function derive(over: { metricType?: string; columns?: number[]; domains?: number[] } = {}) {
  return renderHook(() => useAnalysisDerived({
    selectedMetrics: [METRIC],
    customOrder: [],
    sortOrder: 'none',
    metricType: over.metricType ?? 'mean',
    selectedColumnIds: new Set(over.columns ?? []),
    selectedDomainIds: new Set(over.domains ?? [50]),
    chartTypeParam: null,
    excludeValues: [],
    groupingColumnId: null,
    groupingMode: 'column',
    labelMode: 'short',
    analysisColumnsData: COLUMNS,
    columnsData: undefined,
    domainsData: undefined,
  })).result.current
}

describe('#1757 AQ-15 — Group by under a Group Aggregate', () => {
  it('is disabled, with a reason that names the remedy', () => {
    const d = derive({ metricType: 'domain_aggregate' })
    expect(d.canGroupBy).toBe(false)
    expect(d.groupByDisabledReason).toMatch(/Group Aggregate cannot be split by group/)
    expect(d.groupByDisabledReason).toMatch(/Mean/)
  })

  it('positive control: Mean over the same variable group can be grouped', () => {
    expect(derive({ metricType: 'mean' }).canGroupBy).toBe(true)
  })
})

describe('#1737 — selectionHasOrderedScale', () => {
  it('a selected ordinal variable', () => {
    expect(derive({ columns: [3], domains: [] }).selectionHasOrderedScale).toBe(true)
  })

  it('an ordinal MEMBER of a selected variable group', () => {
    expect(derive({ columns: [], domains: [50] }).selectionHasOrderedScale).toBe(true)
  })

  it('a numeric variable — an age 18…80 charted as frequencies is ordered too (the review\'s widening)', () => {
    expect(derive({ columns: [4], domains: [] }).selectionHasOrderedScale).toBe(true)
  })

  it('control: a nominal or demographic variable has no order of its own', () => {
    expect(derive({ columns: [1, 5], domains: [] }).selectionHasOrderedScale).toBe(false)
  })
})

describe('#1737 — effectiveCategoryOrder', () => {
  const ctx = (selectionHasOrderedScale: boolean, chartType: 'horizontal_bar' | 'cross_tab' = 'horizontal_bar') =>
    ({ selectionHasOrderedScale, chartType })

  it('Most common first stands down to Natural over an ordered scale, and only then', () => {
    expect(effectiveCategoryOrder('count_desc', ctx(true))).toBe('natural')
    expect(effectiveCategoryOrder('count_desc', ctx(false))).toBe('count_desc')
    expect(effectiveCategoryOrder('reversed', ctx(true))).toBe('reversed')
    expect(effectiveCategoryOrder('natural', ctx(true))).toBe('natural')
  })

  it('…and on a Cross-Tab, which never lists it (the review\'s find: an empty box, a saved value never drawn)', () => {
    expect(effectiveCategoryOrder('count_desc', ctx(false, 'cross_tab'))).toBe('natural')
    expect(effectiveCategoryOrder('reversed', ctx(false, 'cross_tab'))).toBe('reversed')
  })
})
