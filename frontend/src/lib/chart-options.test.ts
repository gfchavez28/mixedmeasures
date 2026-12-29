/** The rules a descriptives chart's order, names and N follow, shared by the page, a Canvas embed and its exports. */
import { describe, it, expect } from 'vitest'
import type { MetricDefinitionResponse } from '@/lib/api'
import {
  isDescriptivesChartType, orderMetrics, parseSortOrder, proportionLabel, shapeOptionsOf, shortMetricLabels, statesChartN, varyingNNote,
} from './chart-options'

const m = (id: number, label: string | null, mean: number | null, over: Record<string, unknown> = {}) => ({
  id, name: `metric ${id}`, input_source_label: label, input_source_type: 'dataset_column', input_source_id: id * 10, metric_type: 'mean', config: {},
  results: [{ group_value: null, valid_n: 5, result_data: { mean } }], ...over,
}) as unknown as MetricDefinitionResponse
const ids = (ms: MetricDefinitionResponse[]) => ms.map(x => x.id)

describe('orderMetrics', () => {
  const ms = [m(1, 'beta', 2), m(2, 'Alpha', null), m(3, 'gamma', 9), m(4, null, 0)]
  it('leaves the selection order alone for no sort, and never changes its input', () => {
    expect(orderMetrics(ms, 'none', [3])).toBe(ms)
    orderMetrics(ms, 'asc', [])
    expect(ids(ms)).toEqual([1, 2, 3, 4])
  })
  it('sorts by label without case, a variable with no label by its metric name', () => {
    expect(ids(orderMetrics(ms, 'asc', []))).toEqual([2, 1, 3, 4])
    expect(ids(orderMetrics(ms, 'desc', []))).toEqual([4, 3, 1, 2])
  })
  it('sorts by value with a real 0 in its place and no value last, either way', () => {
    expect(ids(orderMetrics(ms, 'data_desc', []))).toEqual([3, 1, 4, 2])
    expect(ids(orderMetrics(ms, 'data_asc', []))).toEqual([4, 1, 3, 2])
  })
  it('follows a custom order, skips an id that is gone, and puts a variable it never named last', () => {
    expect(ids(orderMetrics(ms, 'custom', [3, 99, 1]))).toEqual([3, 1, 2, 4])
    expect(ids(orderMetrics(ms, 'custom', []))).toEqual([1, 2, 3, 4])
  })
})

describe('shortMetricLabels', () => {
  const columns = [{ id: 10, column_name: 'q1', column_text: 'Question one' }, { id: 20, column_name: null, column_text: 'Question two' }]
  it('is the variable’s name, or its text when it has none', () => {
    expect([...shortMetricLabels([m(1, 'D: q1', 1), m(2, 'D: q2', 1)], columns)]).toEqual([[1, 'q1'], [2, 'Question two']])
  })
  it('names an item of a split group, and leaves a whole group and an unknown variable their full label', () => {
    const group = { input_source_type: 'dataset_domain' }
    const map = shortMetricLabels([
      m(5, 'G', 1, { ...group, config: { decompose_label: 'Item A' } }), m(6, 'G', 1, group), m(7, 'gone', 1),
    ], columns)
    expect([...map]).toEqual([[5, 'Item A']])
  })
})

describe('the smaller rules', () => {
  it('a stored sort nobody knows is no sort', () => {
    expect(['data_asc', 'custom', 'sideways', undefined, 3].map(parseSortOrder)).toEqual(['data_asc', 'custom', 'none', 'none', 'none'])
  })
  it('only a proportion says what it counts', () => {
    const p = { mode: 'values' as const, operator: '>=', threshold: 4, values: ['Agree', 'Strongly agree'] }
    expect(proportionLabel('proportion', p)).toBe('Agree, Strongly agree')
    expect(proportionLabel('proportion', { ...p, values: [] })).toBeUndefined()
    expect(proportionLabel('proportion', { ...p, mode: 'numeric' })).toBe('>= 4')
    expect(proportionLabel('mean', p)).toBeUndefined()
  })
  it('a choice at its default reaches no shaper', () => {
    expect(Object.values(shapeOptionsOf({
      hiddenResponseOptions: [], categoryOrder: 'natural', hiddenGroupValues: [], groupOrganization: 'variable-first', sortOrder: 'none',
    })).every(v => v === undefined)).toBe(true)
  })
  it('the tables state no N above them, and an unknown type is no chart', () => {
    expect((['line', 'histogram', 'table', 'frequency_table', 'cross_tab', null] as const).map(statesChartN)).toEqual([true, true, false, false, false, false])
    expect(['line', 'cross_tab', 'pie', 'toString', null].map(isDescriptivesChartType)).toEqual([true, false, false, false, false])
  })
  it('the asterisk’s note promises per-variable sizes only where the chart prints them', () => {
    const sizes = /Per-variable sample sizes/
    expect(varyingNNote([m(1, 'a', 1)], 'horizontal_bar', 'all')).toMatch(sizes)
    expect(varyingNNote([m(1, 'a', 1)], 'horizontal_bar', 'off')).not.toMatch(sizes)
    expect(varyingNNote([m(1, 'a', 1)], 'line', 'all')).not.toMatch(sizes)
  })
})
