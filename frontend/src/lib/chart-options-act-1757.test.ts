/**
 * #1757 / #1737 / #1750 — a Chart Options row is offered only where it ACTS.
 *
 * The visibility rule read the chart type and the metric alone, so a row was
 * offered in states where its effect reads an input it never consulted: the
 * number of variables, a Group by, the axis scale, whether data labels are
 * drawn, whether a title exists. The controls round (2026-11-22) drove twenty
 * such rows; #1737 was the first (the developer pressed *Highest first* on one
 * variable and nothing moved).
 *
 * The rule now takes that STATE (`ChartOptionState`). A row that cannot act is
 * either not offered (`getVisibleOptions`) or offered as a plain line saying why
 * (`getOptionNotes`) — never as a control that does nothing (`frontend-a11y.md`
 * *A control that cannot act must not be a control*).
 *
 * The second half is #1737's decision (2026-11-24c, the developer: *"Your
 * recommendation works"*): one variable's CATEGORIES can be ordered by count —
 * *Category order: Most common first* — through `orderCategories`, the one place
 * a frequency figure's category axis is ordered.
 */
import { describe, it, expect } from 'vitest'
import {
  getVisibleOptions,
  getOptionNotes,
  orderCategories,
  shapeFrequencyBars,
  shapeFrequencyTable,
  shapeHeatmapRows,
  shapeGroupedFrequencyBars,
  shapeStackedBars,
  type ChartOptionState,
  type ChartType,
} from './chart-data'
import type { MetricDefinitionResponse } from '@/lib/api'

const ONE: ChartOptionState = {
  variableCount: 1, grouped: false, axisTransform: 'linear', hasTitle: true,
}
const TWO: ChartOptionState = { ...ONE, variableCount: 2 }
const GROUPED: ChartOptionState = { ...ONE, grouped: true }

/** Every type the Variable sort is offered on (Cross-Tab and Histogram never). */
const SORT_TYPES: { t: ChartType; m: string }[] = [
  { t: 'heatmap', m: 'frequency_distribution' },
  { t: 'horizontal_bar', m: 'frequency_distribution' },
  { t: 'horizontal_bar', m: 'mean' },
  { t: 'stacked_bar', m: 'frequency_distribution' },
  { t: 'vertical_bar', m: 'frequency_distribution' },
  { t: 'vertical_bar', m: 'proportion' },
  { t: 'table', m: 'mean' },
  { t: 'frequency_table', m: 'frequency_distribution' },
  { t: 'dumbbell', m: 'mean' },
  { t: 'line', m: 'mean' },
]

describe('#1737 — Variable sort says why where it has nothing to reorder', () => {
  it('one variable and no Group by: a note on every type it is offered on', () => {
    for (const { t, m } of SORT_TYPES) {
      expect(getVisibleOptions(t, m, ONE).sort, `${t}/${m}`).toBe(true)
      expect(getOptionNotes(t, m, ONE).sort, `${t}/${m}`).toMatch(/two or more variables/)
    }
  })

  it('two variables, or a Group by, give it something to reorder', () => {
    for (const { t, m } of SORT_TYPES) {
      expect(getOptionNotes(t, m, TWO).sort, `${t}/${m}`).toBeUndefined()
      expect(getOptionNotes(t, m, GROUPED).sort, `${t}/${m}`).toBeUndefined()
    }
  })
})

describe('#1757 — each row the controls round drove, in its cannot-act state', () => {
  it('AQ-4: no error bars are offered on a frequency bar (no frequency renderer draws them)', () => {
    for (const t of ['horizontal_bar', 'vertical_bar'] as const) {
      expect(getVisibleOptions(t, 'frequency_distribution', ONE).showCI).toBe(false)
      expect(getVisibleOptions(t, 'frequency_distribution', GROUPED).showCI).toBe(false)
    }
    // …and still offered where a renderer draws them.
    expect(getVisibleOptions('horizontal_bar', 'mean', ONE).showCI).toBe(true)
    expect(getVisibleOptions('vertical_bar', 'proportion', GROUPED).showCI).toBe(true)
  })

  it('AQ-5: the line overlay says why under a Group by, and with one variable', () => {
    expect(getOptionNotes('horizontal_bar', 'mean', GROUPED).lineOverlay).toMatch(/Group by/)
    expect(getOptionNotes('horizontal_bar', 'mean', ONE).lineOverlay).toMatch(/two or more variables/)
    expect(getOptionNotes('horizontal_bar', 'mean', TWO).lineOverlay).toBeUndefined()
  })

  it('AQ-7: a response colour is not offered where bars are not coloured by response', () => {
    expect(getVisibleOptions('heatmap', 'frequency_distribution', TWO).responseColors).toBe(false)
    expect(getVisibleOptions('horizontal_bar', 'frequency_distribution', GROUPED).responseColors).toBe(false)
    expect(getVisibleOptions('vertical_bar', 'frequency_distribution', GROUPED).responseColors).toBe(false)
    // where they are:
    expect(getVisibleOptions('stacked_bar', 'frequency_distribution', GROUPED).responseColors).toBe(true)
    expect(getVisibleOptions('vertical_bar', 'frequency_distribution', ONE).responseColors).toBe(true)
  })

  it('AQ-9: per-variable n is not offered where no per-variable n is drawn', () => {
    expect(getVisibleOptions('vertical_bar', 'mean', GROUPED).variableN).toBe(false)
    expect(getVisibleOptions('vertical_bar', 'frequency_distribution', GROUPED).variableN).toBe(false)
    expect(getVisibleOptions('line', 'mean', TWO).variableN).toBe(false)
    // where it is drawn:
    expect(getVisibleOptions('vertical_bar', 'mean', TWO).variableN).toBe(true)
    expect(getVisibleOptions('horizontal_bar', 'mean', GROUPED).variableN).toBe(true)
    expect(getVisibleOptions('heatmap', 'frequency_distribution', GROUPED).variableN).toBe(true)
  })

  it('AQ-11: the Data font is offered only where something reads it', () => {
    expect(getVisibleOptions('heatmap', 'frequency_distribution', TWO).dataFont).toBe(true)
    for (const t of ['table', 'frequency_table', 'cross_tab', 'line'] as const) {
      expect(getVisibleOptions(t, t === 'line' || t === 'table' ? 'mean' : 'frequency_distribution', TWO).dataFont, t).toBe(false)
    }
    // Every bar chart reads it even with its data labels off — the `(n=…)` labels, a
    // reference line's value and the `—` marks are drawn at it (the review's find: the
    // first build hid it with labels off, and stranded those).
    for (const [t, m] of [['horizontal_bar', 'mean'], ['vertical_bar', 'proportion'], ['stacked_bar', 'frequency_distribution'], ['horizontal_bar', 'frequency_distribution']] as const) {
      expect(getVisibleOptions(t, m, TWO).dataFont, `${t}/${m}`).toBe(true)
    }
  })

  it('AQ-11: the Title font is offered once there is a title or subtitle to size', () => {
    expect(getVisibleOptions('heatmap', 'frequency_distribution', { ...TWO, hasTitle: false }).titleFont).toBe(false)
    expect(getVisibleOptions('heatmap', 'frequency_distribution', TWO).titleFont).toBe(true)
  })

  it('AQ-13: the axis range says the log scale sets it', () => {
    expect(getOptionNotes('horizontal_bar', 'mean', { ...TWO, axisTransform: 'log' }).axisRange).toMatch(/log scale/)
    expect(getOptionNotes('horizontal_bar', 'mean', TWO).axisRange).toBeUndefined()
  })

  it('a note is only ever given for a row that is offered', () => {
    const states = [ONE, TWO, GROUPED, { ...TWO, axisTransform: 'log' as const }, { ...GROUPED, variableCount: 3 }, { ...TWO, hasTitle: false }]
    const types: ChartType[] = ['heatmap', 'horizontal_bar', 'stacked_bar', 'vertical_bar',
      'dumbbell', 'table', 'line', 'frequency_table', 'cross_tab', 'histogram']
    for (const t of types) {
      for (const m of ['frequency_distribution', 'mean', 'proportion', 'domain_aggregate']) {
        for (const s of states) {
          const vis = getVisibleOptions(t, m, s) as unknown as Record<string, boolean>
          for (const key of Object.keys(getOptionNotes(t, m, s))) {
            expect(vis[key], `${t}/${m}: a note for ${key}, which is not offered`).toBe(true)
          }
        }
      }
    }
  })
})

// ── Category order (#1737's decision) ───────────────────────────────────────

describe('#1737 — orderCategories', () => {
  // Ordering tests carry values ≥ 10 (#406: a 1–5 fixture hid a string sort for the project's life).
  const labels = ['2', '10', 'Ashford', 'Brook']
  const counts = new Map([['2', 4], ['10', 9], ['Ashford', 4], ['Brook', 12]])
  const countOf = (l: string) => counts.get(l) ?? 0

  it('natural keeps the order it was given', () => {
    expect(orderCategories(labels, 'natural', countOf)).toEqual(labels)
    expect(orderCategories(labels, undefined, countOf)).toEqual(labels)
  })

  it('reversed reverses it', () => {
    expect(orderCategories(labels, 'reversed', countOf)).toEqual(['Brook', 'Ashford', '10', '2'])
  })

  it('most common first orders by count, and a tie keeps its natural order', () => {
    // '2' and 'Ashford' both have 4: '2' comes first in the natural order, so it stays first.
    expect(orderCategories(labels, 'count_desc', countOf)).toEqual(['Brook', '10', '2', 'Ashford'])
  })

  it('never mutates its input', () => {
    const input = [...labels]
    orderCategories(input, 'count_desc', countOf)
    orderCategories(input, 'reversed', countOf)
    expect(input).toEqual(labels)
  })
})

function freqResult(group: string | null, counts: Record<string, number>, order?: string[]) {
  const n = Object.values(counts).reduce((a, b) => a + b, 0)
  const percentages = Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, n ? (v / n) * 100 : 0]))
  return {
    id: Math.random(),
    group_value: group,
    valid_n: n,
    total_n: n,
    result_data: { scale_order: order ?? Object.keys(counts), counts, percentages },
  }
}

function freqMetric(id: number, results: ReturnType<typeof freqResult>[]): MetricDefinitionResponse {
  return {
    id,
    metric_type: 'frequency_distribution',
    column_name: `v${id}`,
    column_text: `Variable ${id}`,
    results,
  } as unknown as MetricDefinitionResponse
}

const SCHOOLS = ['Ashford', 'Brook', 'Carlow', 'Dunmore', 'Eskdale', 'Fenwick', 'Glenroy', 'Hartley', 'Ivybridge', 'Jesmond']
// Natural (A→Z) differs from count order everywhere; counts ≥ 10 so a string sort of counts would show.
const SCHOOL_COUNTS = { Ashford: 3, Brook: 15, Carlow: 9, Dunmore: 21, Eskdale: 3, Fenwick: 12, Glenroy: 1, Hartley: 30, Ivybridge: 7, Jesmond: 10 }
const BY_COUNT = ['Hartley', 'Dunmore', 'Brook', 'Fenwick', 'Jesmond', 'Carlow', 'Ivybridge', 'Ashford', 'Eskdale', 'Glenroy']

describe('#1737 — every frequency shaper takes the category order', () => {
  const school = freqMetric(1, [freqResult(null, SCHOOL_COUNTS, SCHOOLS)])

  it('the bar chart', () => {
    expect(shapeFrequencyBars(school, { categoryOrder: 'count_desc' }).map(b => b.label)).toEqual(BY_COUNT)
    expect(shapeFrequencyBars(school, { categoryOrder: 'reversed' }).map(b => b.label)).toEqual([...SCHOOLS].reverse())
    expect(shapeFrequencyBars(school).map(b => b.label)).toEqual(SCHOOLS)
  })

  it('the frequency table, whose cumulative columns follow the order drawn (a Pareto cumulative)', () => {
    const [table] = shapeFrequencyTable([school], undefined, { categoryOrder: 'count_desc' })
    expect(table.rows.map(r => r.label)).toEqual(BY_COUNT)
    expect(table.rows.map(r => r.cumulativeCount)).toEqual([30, 51, 66, 78, 88, 97, 104, 107, 110, 111])
  })

  it('the heatmap and the stacked bar order their shared axis by the total across the variables drawn', () => {
    const a = freqMetric(1, [freqResult(null, { Low: 10, Mid: 2, High: 30 }, ['Low', 'Mid', 'High'])])
    const b = freqMetric(2, [freqResult(null, { Low: 1, Mid: 25, High: 3 }, ['Low', 'Mid', 'High'])])
    // Totals: Low 11, Mid 27, High 33.
    expect(shapeHeatmapRows([a, b], { categoryOrder: 'count_desc' }).columnLabels).toEqual(['High', 'Mid', 'Low'])
    expect(shapeStackedBars([a, b], 'default', { categoryOrder: 'count_desc' }).responseLabels).toEqual(['High', 'Mid', 'Low'])
  })

  it('a grouped figure orders by the total across the groups SHOWN', () => {
    const m = freqMetric(1, [
      freqResult('East', { Yes: 40, No: 10, Unsure: 12 }, ['Yes', 'No', 'Unsure']),
      freqResult('West', { Yes: 1, No: 50, Unsure: 11 }, ['Yes', 'No', 'Unsure']),
      freqResult(null, { Yes: 500, No: 0, Unsure: 0 }, ['Yes', 'No', 'Unsure']),  // the missing-group bucket: never counted
    ])
    // East + West: Yes 41, No 60, Unsure 23.
    expect(shapeGroupedFrequencyBars(m, ['East', 'West'], { categoryOrder: 'count_desc' }).groups[0].bars.map(b => b.label))
      .toEqual(['No', 'Yes', 'Unsure'])
    // With West hidden, East alone: Yes 40, Unsure 12, No 10.
    expect(shapeGroupedFrequencyBars(m, ['East'], { categoryOrder: 'count_desc' }).groups[0].bars.map(b => b.label))
      .toEqual(['Yes', 'Unsure', 'No'])
    // The grouped frequency TABLE takes the same total, so every group's table lists the categories alike.
    const east = shapeFrequencyTable([m], undefined, { categoryOrder: 'count_desc', groupValue: 'East', hiddenGroupValues: [] })
    const west = shapeFrequencyTable([m], undefined, { categoryOrder: 'count_desc', groupValue: 'West', hiddenGroupValues: [] })
    expect(east[0].rows.map(r => r.label)).toEqual(['No', 'Yes', 'Unsure'])
    expect(west[0].rows.map(r => r.label)).toEqual(['No', 'Yes', 'Unsure'])
  })
})
