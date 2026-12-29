/**
 * Row 62 (3c-2) — what a grouped chart says of its groups, and the one N it states (#2030, #2032).
 * The counts are the shapes the server sent for the bundled example with 19 of 30 people finished.
 */
import { describe, expect, it } from 'vitest'
import type { MetricDefinitionResponse } from '@/lib/api'
import { isGroupedMetrics, shapeScalarBarFigure, statedChartN, type ChartType } from './chart-data'
import { chartGroupNotes, groupedByLine, groupsUnavailable, groupsUnavailableLine, whyNoChart } from './chart-groups'
import { CODE_BLANK_NOTE, recordsLeftOutNote } from './records-left-out'
import { describeUndefined } from './stat-format'

type Group = [string | null, number, number?]
const metric = (name: string, groups: Group[], over: Partial<MetricDefinitionResponse> = {}) => ({
  id: name.length, name, input_source_label: name, input_source_type: 'dataset_column', input_source_id: 1,
  metric_type: 'mean', grouping_column_id: 26, grouping_column_id_2: null, grouping_mode: 'column',
  grouping_names: ['Trust (code)'],
  results: groups.map(([group_value, valid_n, record_count]) => ({
    group_value, valid_n, result_data: { mean: 1, ...(record_count != null ? { record_count } : {}) },
  })),
  ...over,
}) as unknown as MetricDefinitionResponse

const LEFT = { records: 14, of: 33, not_linked: 3, no_value: 11, variables: ['Trust (code)'], by_code: true }
const wellbeing = () => metric('Wellbeing', [[null, 14], ['Applied', 14], ['Not applied', 5]], { left_out: LEFT })
const nobody = (name = 'HR score') => metric(name, [[null, 12]], {
  unavailable_reason: 'no_group_values', left_out: { ...LEFT, records: 12, of: 12, not_linked: 12, no_value: 0 },
})
const twice = (name = 'Both waves') => metric(name, [[null, 0]], { unavailable_reason: 'people_counted_twice' })
const plain = (name: string, n: number) => metric(name, [[null, n]], { grouping_column_id: null, grouping_names: [] })

describe('a chart is grouped when it was asked for by group, not when two results came back (#2030)', () => {
  it('one group with nobody blank keeps its name', () => {
    const all = [metric('Wellbeing', [['Applied', 19]])]
    expect(isGroupedMetrics(all)).toBe(true)
    expect(shapeScalarBarFigure(all)).toMatchObject({ kind: 'grouped', groupValues: ['Applied'] })
  })

  it('nobody in a group is not an ungrouped chart; an ungrouped one is', () => {
    expect(isGroupedMetrics([nobody()])).toBe(true)
    expect(isGroupedMetrics([plain('Score', 3)])).toBe(false)
    expect(isGroupedMetrics([metric('S', [['Spring', 3]], { grouping_column_id: null, grouping_mode: 'dataset' })])).toBe(true)
  })
})

describe('statedChartN — everyone the chart draws (#2032)', () => {
  it('adds the groups and leaves out whoever is in none', () => {
    expect(statedChartN([wellbeing()])).toEqual({ chartN: 19, hasVaryingN: false, records: null })
  })

  it('a hidden group is not drawn, so not counted', () => {
    expect(statedChartN([wellbeing()], { hiddenGroupValues: ['Applied'] }).chartN).toBe(5)
  })

  it('a histogram draws them all as one, whatever is hidden', () => {
    expect(statedChartN([wellbeing()], { chartType: 'histogram', hiddenGroupValues: ['Applied'] }).chartN).toBe(33)
  })

  it('the asterisk says the VARIABLES differ, never that the groups do', () => {
    const workload = metric('Workload', [[null, 14], ['Applied', 12], ['Not applied', 5]])
    expect(statedChartN([wellbeing(), workload])).toMatchObject({ chartN: 19, hasVaryingN: true })
    expect(statedChartN([plain('A', 40), plain('B', 30)])).toMatchObject({ chartN: 40, hasVaryingN: true })
    expect(statedChartN([plain('A', 40), plain('B', 40)])).toMatchObject({ chartN: 40, hasVaryingN: false })
    expect(statedChartN([])).toEqual({ chartN: 0, hasVaryingN: false, records: null })
  })

  it('a variable group’s pooled answers come with the records behind them', () => {
    const pooled = { input_source_type: 'dataset_domain' as const }
    expect(statedChartN([metric('Scale', [[null, 28, 14], ['Applied', 28, 14], ['Not applied', 10, 5]], pooled)]))
      .toMatchObject({ chartN: 38, records: 19 })
    // Computed before the server counted them: no count is claimed.
    expect(statedChartN([metric('Scale', [['Applied', 28, 14], ['Not applied', 10]], pooled)]).records).toBeNull()
    // Of one variable an answer is a record.
    expect(statedChartN([metric('Score', [['Applied', 28, 14]])]).records).toBeNull()
  })
})

describe('what the groups are of', () => {
  it('names one variable, two, and a chart by dataset', () => {
    expect(groupedByLine([wellbeing()], 'dumbbell')).toBe('Grouped by Trust (code)')
    expect(groupedByLine([metric('W', [['a', 1]], { grouping_names: ['School', 'Trust (code)'] })], 'line'))
      .toBe('Grouped by School × Trust (code)')
    expect(groupedByLine([metric('W', [['a', 1]], { grouping_mode: 'dataset', grouping_names: [] })], 'dumbbell'))
      .toBe('Grouped by dataset')
  })

  it('claims none for an ungrouped chart, a deleted variable or an older answer', () => {
    expect(groupedByLine([plain('A', 3)], 'horizontal_bar')).toBeNull()
    expect(groupedByLine([metric('W', [['a', 1]], { grouping_names: undefined })], 'dumbbell')).toBeNull()
  })
})

describe('who is in no group, under the chart', () => {
  it('in the comparison’s own words', () => {
    expect(chartGroupNotes([wellbeing()], 'dumbbell')).toEqual([recordsLeftOutNote(LEFT)])
    expect(chartGroupNotes([wellbeing()], 'dumbbell')[0]).toContain(CODE_BLANK_NOTE)
  })

  it('names a variable with nothing drawn beside those that are', () => {
    const notes = chartGroupNotes([wellbeing(), nobody(), twice()], 'dumbbell')
    expect(notes[0]).toMatch(/^Between 12 and 14 records of each variable/)
    expect(notes.slice(1)).toEqual([
      'Nothing is drawn for HR score: none of its records is in a group.',
      'Nothing is drawn for Both waves: it covers datasets that share participants, so one person would count more than once.',
    ])
  })

  it('nothing where nobody is left out, or the groups are the records’ own', () => {
    expect(chartGroupNotes([metric('W', [['a', 3]], { left_out: { ...LEFT, records: 0, not_linked: 0, no_value: 0 } })], 'line')).toEqual([])
    expect(chartGroupNotes([metric('W', [[null, 1], ['a', 3]])], 'line')).toEqual([])
  })
})

it.each(['histogram', 'cross_tab'] as ChartType[])('a %s draws no groups apart, so it says none of this', type => {
  expect(groupedByLine([wellbeing()], type)).toBeNull()
  expect(chartGroupNotes([wellbeing(), nobody()], type)).toEqual([])
  expect(groupsUnavailable([nobody()], type)).toBeNull()
})

describe('why there is no chart, for the page to announce', () => {
  it('says what is printed in its place, whole', () => {
    const { title, detail } = groupsUnavailable([nobody()], 'dumbbell')!
    expect(whyNoChart([nobody()], 'dumbbell')).toBe(`${title} ${detail}`)
    expect(whyNoChart([metric('W', [[null, 5]], { unavailable_reason: 'something_new' })], 'line')).toBe('There is no group to draw here.')
    expect(whyNoChart([metric('W', [], { withheld_while_blind: true })], 'dumbbell')).toMatch(/hidden while blind/)
  })

  it('nothing where there is a chart', () => {
    expect(whyNoChart([wellbeing()], 'dumbbell')).toBeNull()
    expect(whyNoChart([nobody()], 'histogram')).toBeNull()
    expect(whyNoChart([], null)).toBeNull()
  })
})

describe('no group at all: the sentence stands in place of the chart (#2030)', () => {
  it('who is left out is the reason, where the groups are a person’s', () => {
    const who = recordsLeftOutNote(nobody().left_out)
    expect(groupsUnavailable([nobody()], 'dumbbell')).toEqual({
      title: 'None of these records has a value for the grouping variable.', detail: who })
    expect(groupsUnavailableLine([nobody()], 'dumbbell')).toBe(`None of these records has a value for the grouping variable. ${who}`)
  })

  it('a survey’s own empty variable says what to do, on the page only', () => {
    const empty = metric('Score', [[null, 5]], { unavailable_reason: 'no_group_values' })
    expect(groupsUnavailable([empty], 'horizontal_bar')!.detail).toMatch(/Choose another variable/)
    expect(groupsUnavailableLine([empty], 'horizontal_bar')).toBe('None of these records has a value for the grouping variable.')
  })

  it('two surveys of the same people, in the comparison’s words', () => {
    const copy = groupsUnavailable([twice()], 'dumbbell')!
    expect(describeUndefined('people_counted_twice')).toContain(copy.title)
    expect(groupsUnavailableLine([twice()], 'dumbbell')).toBe(copy.title)
  })

  it('two reasons at once name the variables', () => {
    expect(groupsUnavailable([nobody(), twice()], 'dumbbell')!.detail)
      .toBe(chartGroupNotes([nobody(), twice()], 'dumbbell').slice(1).join(' '))
  })

  it('a reason this build does not know is not guessed at', () => {
    expect(groupsUnavailable([metric('W', [[null, 5]], { unavailable_reason: 'something_new' })], 'dumbbell'))
      .toEqual({ title: 'There is no group to draw here.', detail: '' })
  })

  it('not when one variable can be drawn, when nothing was asked by group, or before anything answered', () => {
    expect(groupsUnavailable([wellbeing(), nobody()], 'dumbbell')).toBeNull()
    expect(groupsUnavailable([plain('A', 3)], 'horizontal_bar')).toBeNull()
    expect(groupsUnavailable([metric('W', [], { unavailable_reason: null })], 'dumbbell')).toBeNull()
  })
})
