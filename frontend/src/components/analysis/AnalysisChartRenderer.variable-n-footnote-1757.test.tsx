/**
 * #1757 AQ-9 — the varying-n footnote said *"Per-variable sample sizes shown where they
 * differ."* whenever n varied: with *Per-variable n* OFF (the default) and on a grouped
 * vertical bar, which draws no per-variable n at all. It now says so only where the
 * chart draws them (`chart-data.ts::drawsVariableN`, the rule the row's visibility asks).
 *
 * Harness: `AnalysisChartRenderer.bars-1406.test.tsx`'s — the charts recorded, the
 * export wrapper's props read.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import type { ReactNode } from 'react'

const { seen, recorder } = vi.hoisted(() => {
  const seen: { name: string; props: Record<string, unknown> }[] = []
  const recorder = (name: string) => ({
    default: (props: Record<string, unknown>) => { seen.push({ name, props }); return null },
  })
  return { seen, recorder }
})
vi.mock('@/components/charts/HorizontalBarChart', () => recorder('HorizontalBarChart'))
vi.mock('@/components/charts/GroupedScalarBarChart', () => recorder('GroupedScalarBarChart'))
vi.mock('@/components/charts/VerticalBarChart', () => recorder('VerticalBarChart'))
// The renderer reads the theme (#1918); rendered here with no ThemeProvider.
vi.mock('@/lib/theme-context', async () => {
  const { CHART_COLORS } = await import('@/lib/chart-data')
  return { useChartColors: () => CHART_COLORS }
})
vi.mock('@/components/charts/ChartExportWrapper', () => ({
  default: (props: Record<string, unknown> & { children?: ReactNode }) => {
    seen.push({ name: 'ChartExportWrapper', props })
    return <>{props.children}</>
  },
}))

import AnalysisChartRenderer, { type AnalysisChartRendererProps } from './AnalysisChartRenderer'
import { DEFAULT_FORMATTING, type ChartType, type VariableNMode } from '@/lib/chart-data'
import type { MetricDefinitionResponse } from '@/lib/api'

const metric = (id: number, results: unknown[], grouped: boolean) =>
  ({ id, name: `Q${id}`, input_source_label: `score${id}`, metric_type: 'mean', input_source_id: id, input_source_type: 'dataset_column', grouping_column_id: grouped ? 9 : null, results }) as unknown as MetricDefinitionResponse

// Two variables answered by different numbers of records: n varies.
const ungrouped = () => [
  metric(1, [{ group_value: null, valid_n: 40, result_data: { mean: 3, ci_method: 't' } }], false),
  metric(2, [{ group_value: null, valid_n: 30, result_data: { mean: 4, ci_method: 't' } }], false),
]
const grouped = () => [
  metric(1, [{ group_value: 'A', valid_n: 20, result_data: { mean: 3, ci_method: 't' } }, { group_value: 'B', valid_n: 20, result_data: { mean: 2, ci_method: 't' } }], true),
  metric(2, [{ group_value: 'A', valid_n: 10, result_data: { mean: 4, ci_method: 't' } }, { group_value: 'B', valid_n: 20, result_data: { mean: 5, ci_method: 't' } }], true),
]

function footnote(chartType: ChartType, metrics: MetricDefinitionResponse[], showVariableN: VariableNMode) {
  seen.length = 0
  const props: AnalysisChartRendererProps = {
    hasAnySelection: true, isComputing: false, qcError: null, hasResults: true, chartType,
    onComputeAll: () => {}, isComputeAllPending: false,
    orderedMetrics: metrics, selectedMetrics: metrics, colorMap: new Map(), activeLabelMap: undefined,
    chartTitle: '', chartSubtitle: '', chartFootnote: '',
    display: 'percentage', scaling: 'relative', showChartN: true, showGroupN: false, showVariableN, showCI: false,
    metricType: 'mean', sortOrder: 'none', axisTransform: 'linear',
    formatting: DEFAULT_FORMATTING,
    hiddenResponseOptions: [], scaleOrder: 'natural', hiddenGroupValues: [], groupOrganization: 'variable-first', responseLabels: [],
    divergingMode: false, divergingCenter: null, divergingCenterAuto: { centerLabel: null, mode: 'boundary' }, hasMixedScales: false,
    hasMixedTypes: false,
    showErrorBand: false, lineStyle: 'connected', lineOverlay: false,
    proportionMode: 'numeric', proportionOperator: '>=', proportionThreshold: 0, proportionValues: [],
    crossTabColumnId: null, crossTabDisplay: 'count', crossTabData: undefined,
  }
  render(<AnalysisChartRenderer {...props} />)
  const wrapper = seen.find(s => s.name === 'ChartExportWrapper')
  return wrapper?.props.autoFootnote as string | undefined
}

beforeEach(() => { seen.length = 0 })
afterEach(cleanup)

const SHOWN = 'Per-variable sample sizes shown'

describe('#1757 AQ-9 — the footnote claims per-variable n only where they are drawn', () => {
  it('Per-variable n OFF: the footnote says n varies, and claims nothing is shown', () => {
    const f = footnote('vertical_bar', ungrouped(), 'off')
    expect(f).toMatch(/Not all records have values for every variable/)
    expect(f).not.toContain(SHOWN)
  })

  it('a grouped vertical bar draws none, so it claims none even when asked for', () => {
    const f = footnote('vertical_bar', grouped(), 'differing')
    expect(f).toMatch(/Not all records have values for every variable/)
    expect(f).not.toContain(SHOWN)
  })

  it('positive control: an ungrouped vertical bar asked to show them says so', () => {
    expect(footnote('vertical_bar', ungrouped(), 'differing')).toContain(SHOWN)
  })

  it('positive control: a grouped HORIZONTAL bar draws them, and says so', () => {
    expect(footnote('horizontal_bar', grouped(), 'all')).toContain(SHOWN)
  })
})
