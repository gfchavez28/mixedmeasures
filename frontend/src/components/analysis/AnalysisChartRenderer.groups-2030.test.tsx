/**
 * #2030, #2032 and D410 in the PICTURE (row 62, 3c-2): on every chart type the Quantitative page
 * draws, the element that is exported (`role="figure"`) says what the groups are of, everyone it
 * draws as N, and who is in no group — and where no variable has a group, there is no figure.
 *
 * The population is `ChartType`'s own list, so a chart type added later is asked too.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
vi.mock('@/lib/theme-context', async () => {
  const { CHART_COLORS } = await import('@/lib/chart-data')
  return { useChartColors: () => CHART_COLORS, useTheme: () => ({ isDark: false }) }
})
import AnalysisChartRenderer, { type AnalysisChartRendererProps } from './AnalysisChartRenderer'
import { DEFAULT_FORMATTING, type ChartType } from '@/lib/chart-data'
import { recordsLeftOutNote } from '@/lib/records-left-out'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { MetricDefinitionResponse } from '@/lib/api'

afterEach(cleanup)
class NoopResizeObserver { observe() {} unobserve() {} disconnect() {} }
vi.stubGlobal('ResizeObserver', NoopResizeObserver)

// Satisfies the union: a new chart type without a row here does not compile.
const TYPES = {
  heatmap: 'frequency_distribution', horizontal_bar: 'mean', stacked_bar: 'frequency_distribution', vertical_bar: 'mean',
  dumbbell: 'mean', table: 'mean', line: 'mean', frequency_table: 'frequency_distribution',
  histogram: 'frequency_distribution', cross_tab: 'frequency_distribution',
} satisfies Record<ChartType, string>

const LEFT = { records: 14, of: 33, not_linked: 3, no_value: 11, variables: ['Trust (code)'], by_code: true }
const result = (group_value: string | null, valid_n: number) => ({
  group_value, valid_n, total_n: valid_n,
  result_data: {
    mean: 5, std_dev: 1, min: 1, max: 9, median: 5, ci_method: 't', ci_lower: 4, ci_upper: 6,
    scale_order: ['1', '2'], counts: { 1: valid_n, 2: 0 }, percentages: { 1: 100, 2: 0 },
  },
})
const metric = (type: string, results: ReturnType<typeof result>[], over = {}) => ({
  id: 1, name: 'Wellbeing', input_source_label: 'Wellbeing', metric_type: type, input_source_id: 5, input_source_type: 'dataset_column',
  grouping_column_id: 26, grouping_column_id_2: null, grouping_mode: 'column', grouping_names: ['Trust (code)'], left_out: LEFT, results, ...over,
}) as unknown as MetricDefinitionResponse

function draw(chartType: ChartType, metricType: string, metrics: MetricDefinitionResponse[], over: Partial<AnalysisChartRendererProps> = {}) {
  const props: AnalysisChartRendererProps = {
    hasAnySelection: true, isComputing: false, qcError: null, hasResults: true, chartType, onComputeAll: () => {}, isComputeAllPending: false,
    orderedMetrics: metrics, selectedMetrics: metrics, colorMap: new Map(), activeLabelMap: undefined, chartTitle: '', chartSubtitle: '',
    chartFootnote: '', display: 'percentage', scaling: 'relative', showChartN: true, showGroupN: false, showVariableN: 'off', showCI: false,
    metricType, sortOrder: 'none', axisTransform: 'linear', formatting: DEFAULT_FORMATTING, hiddenResponseOptions: [], scaleOrder: 'natural',
    hiddenGroupValues: [], groupOrganization: 'variable-first', responseLabels: ['1', '2'], divergingMode: false, divergingCenter: null,
    divergingCenterAuto: { centerLabel: null, mode: 'boundary' }, hasMixedScales: false, hasMixedTypes: false, showErrorBand: false,
    lineStyle: 'connected', lineOverlay: false, proportionMode: 'numeric', proportionOperator: '>=', proportionThreshold: 0, proportionValues: [],
    crossTabColumnId: null, crossTabDisplay: 'count', crossTabData: undefined, ...over,
  }
  render(<TooltipProvider><AnalysisChartRenderer {...props} /></TooltipProvider>)
}
/** What SVG and PNG save: the outermost figure (a chart's own `<figure>` is inside it). */
const picture = () => screen.getAllByRole('figure')[0]
const grouped = (type: string) => [metric(type, [result(null, 14), result('Applied', 14), result('Not applied', 5)])]
const APART = (Object.keys(TYPES) as ChartType[]).filter(t => t !== 'histogram' && t !== 'cross_tab')
const CASES: [ChartType, string][] = [
  ...APART.map((t): [ChartType, string] => [t, TYPES[t]]),
  ['horizontal_bar', 'frequency_distribution'], ['vertical_bar', 'frequency_distribution'],
]
// The two tables print an n per row and no Chart N.
const STATES_N = (t: ChartType) => t !== 'table' && t !== 'frequency_table'

describe.each(CASES)('a grouped %s of a %s', (type, metricType) => {
  it('says what the groups are of and who is in none, inside the figure', () => {
    draw(type, metricType, grouped(metricType))
    const figure = within(picture())
    expect(figure.getByText('Grouped by Trust (code)')).toBeInTheDocument()
    expect(figure.getByText(recordsLeftOutNote(LEFT)!)).toBeInTheDocument()
  })

  it('states everyone it draws as N (a table states each row’s instead), with no footnote about missing answers', () => {
    draw(type, metricType, grouped(metricType))
    expect(picture()).toHaveAccessibleName(STATES_N(type) ? 'Chart, N = 19' : 'Chart')
    expect(screen.queryAllByText(/^N = /).map(e => e.textContent)).toEqual(STATES_N(type) ? ['N = 19'] : [])
    expect(screen.queryByText(/Not all records have values/)).not.toBeInTheDocument()
  })

  it('with nobody in a group, the reason and no figure', () => {
    draw(type, metricType, [metric(metricType, [result(null, 33)], { unavailable_reason: 'no_group_values', left_out: { ...LEFT, records: 33, no_value: 30 } })])
    expect(screen.queryByRole('figure')).not.toBeInTheDocument()
    expect(screen.getByTestId('no-chart')).toHaveTextContent(/None of these records has a value for the grouping variable\. ?33 of 33 records/)
    // The page's own region says it (`whyNoChart`): one mounted with its words in it may not be heard.
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('ungrouped, it says none of it', () => {
    draw(type, metricType, [metric(metricType, [result(null, 33)], { grouping_column_id: null, grouping_names: [], left_out: null })])
    expect(picture()).not.toHaveTextContent(/Grouped by|left out/)
    if (STATES_N(type)) expect(screen.getByText('N = 33')).toBeInTheDocument()
  })
})

describe('a histogram draws every group as one, and whoever is in none', () => {
  it('counts them all, and claims nobody is left out', () => {
    draw('histogram', 'frequency_distribution', grouped('frequency_distribution'))
    expect(screen.getByText('N = 33')).toBeInTheDocument()
    expect(picture()).not.toHaveTextContent(/Grouped by|left out/)
    expect(screen.getByText(/All groups combined/)).toBeInTheDocument()
  })

  it('is drawn even where nobody is in a group', () => {
    draw('histogram', 'frequency_distribution', [metric('frequency_distribution', [result(null, 33)], { unavailable_reason: 'no_group_values' })])
    expect(screen.getByText('N = 33')).toBeInTheDocument()
  })
})

it('a variable group’s N says how many records its answers came from', () => {
  const pooled = (g: string | null, n: number, records: number) => {
    const r = result(g, n)
    return { ...r, result_data: { ...r.result_data, record_count: records } }
  }
  draw('dumbbell', 'mean', [metric('mean', [pooled(null, 28, 14), pooled('Applied', 28, 14), pooled('Not applied', 10, 5)], { input_source_type: 'dataset_domain' })])
  expect(screen.getByText('N = 38 values from 19 records')).toBeInTheDocument()
  cleanup()
  // One answer of each record, as over two surveys of different people: the number says it.
  draw('dumbbell', 'mean', [metric('mean', [pooled('Applied', 14, 14), pooled('Not applied', 5, 5)], { input_source_type: 'dataset_domain' })])
  expect(screen.getByText('N = 19')).toBeInTheDocument()
})

it('a hidden group leaves the N', () => {
  draw('horizontal_bar', 'mean', grouped('mean'), { hiddenGroupValues: ['Applied'] })
  expect(screen.getByText('N = 5')).toBeInTheDocument()
})

it('a blind coder is told why there is nothing, not to compute it again', () => {
  draw('dumbbell', 'mean', [metric('mean', [], { withheld_while_blind: true })], { hasResults: false })
  expect(screen.getByTestId('no-chart')).toHaveTextContent('This chart uses a variable worked out from coding, which is hidden while blind.')
  expect(screen.queryByRole('button', { name: /Compute All/ })).not.toBeInTheDocument()
})
