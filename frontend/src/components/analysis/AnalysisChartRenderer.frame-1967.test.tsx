/**
 * The frame around a Descriptives chart, per chart type. It was written out once per type until #1967 put
 * one `ChartExportWrapper` around `DescriptivesChart`; this table is that old list, by hand.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { render, cleanup, screen } from '@testing-library/react'
import type { ReactNode } from 'react'

const frames: Record<string, unknown>[] = []
vi.mock('@/components/charts/ChartExportWrapper', () => ({
  default: (props: Record<string, unknown> & { children?: ReactNode }) => { frames.push(props); return <div data-testid="frame">{props.children}</div> },
}))
vi.mock('./DescriptivesChart', () => ({ default: () => <div data-testid="chart" /> }))
vi.mock('@/components/charts/AnalysisCrossTabTable', () => ({ default: () => <div data-testid="cross-tab" /> }))

import AnalysisChartRenderer from './AnalysisChartRenderer'
import { DEFAULT_FORMATTING, type ChartType } from '@/lib/chart-data'
import type { MetricDefinitionResponse } from '@/lib/api'

type Props = Parameters<typeof AnalysisChartRenderer>[0]

/** Two variables whose n differ, computed before intervals were stamped (`ci_method` absent). */
const metrics = (type: string) => [40, 30].map((n, i) => ({
  id: i + 1, name: `M${i}`, input_source_label: `m${i}`, metric_type: type, input_source_id: i + 1, input_source_type: 'dataset_column',
  grouping_column_id: null, config: {},
  results: [{ group_value: null, valid_n: n, result_data: type === 'mean' ? { mean: 1 } : { scale_order: ['1', '2'], counts: { 1: 3 }, percentages: { 1: 100 } } }],
})) as unknown as MetricDefinitionResponse[]

const props = (chartType: ChartType, metricType: string, over: Partial<Props> = {}): Props => ({
  hasAnySelection: true, isComputing: false, qcError: null, hasResults: true, chartType,
  onComputeAll: () => {}, isComputeAllPending: false,
  orderedMetrics: metrics(metricType), selectedMetrics: metrics(metricType), colorMap: new Map(), activeLabelMap: undefined,
  chartTitle: 'My chart', chartSubtitle: 'Sub', chartFootnote: 'Note.',
  display: 'percentage', scaling: 'relative', showChartN: true, showGroupN: false, showVariableN: 'off', showCI: true,
  metricType, sortOrder: 'none', axisTransform: 'linear', formatting: DEFAULT_FORMATTING,
  hiddenResponseOptions: [], scaleOrder: 'natural', hiddenGroupValues: [], groupOrganization: 'variable-first', responseLabels: [],
  divergingMode: false, divergingCenter: null, divergingCenterAuto: { centerLabel: null, mode: 'boundary' }, hasMixedScales: false,
  hasMixedTypes: false, showErrorBand: false, lineStyle: 'connected', lineOverlay: false,
  proportionMode: 'numeric', proportionOperator: '>=', proportionThreshold: 0, proportionValues: [],
  crossTabColumnId: 5, crossTabDisplay: 'count', crossTabData: {} as never, ...over,
})

beforeEach(() => { frames.length = 0 })
afterEach(cleanup)

const F = 'frequency_distribution'
const FRAMES = {
  horizontal_bar: { metric: 'mean', svg: true, n: true, asksForIntervals: true },
  vertical_bar: { metric: 'mean', svg: true, n: true, asksForIntervals: true },
  dumbbell: { metric: 'mean', svg: true, n: true, asksForIntervals: true },
  line: { metric: 'mean', svg: true, n: true, asksForIntervals: true },
  stacked_bar: { metric: F, svg: true, n: true, asksForIntervals: false },
  heatmap: { metric: F, svg: false, n: true, asksForIntervals: false },
  table: { metric: 'mean', svg: false, n: false, asksForIntervals: false },
  frequency_table: { metric: F, svg: false, n: false, asksForIntervals: false },
  cross_tab: { metric: F, svg: false, n: false, asksForIntervals: false },
  histogram: { metric: F, svg: true, n: true, asksForIntervals: false },
} satisfies Record<ChartType, { metric: string; svg: boolean; n: boolean; asksForIntervals: boolean }>

describe('the frame of each chart type', () => {
  it.each(Object.entries(FRAMES) as [ChartType, (typeof FRAMES)[ChartType]][])('%s', (type, want) => {
    render(<AnalysisChartRenderer {...props(type, want.metric)} />)
    const f = frames[frames.length - 1]
    expect(f).toMatchObject({ title: 'My chart', subtitle: 'Sub', filename: 'My chart', supportsSvg: want.svg })
    expect(Boolean(f.showChartN && f.chartN != null)).toBe(want.n)
    // A histogram draws one variable, so its n never varies.
    expect(Boolean(f.hasVaryingN && f.autoFootnote)).toBe(want.n && type !== 'histogram')
    expect(screen.queryByText('Recompute metrics to enable error bars') != null).toBe(want.asksForIntervals)
    expect(String(f.footnote)).toMatch(type === 'histogram' ? /^Note\. .*\bbin\b/ : /^Note\.$/)
  })

  it('a frequency bar asks for no intervals, which it never draws', () => {
    render(<AnalysisChartRenderer {...props('horizontal_bar', F)} />)
    expect(screen.queryByText('Recompute metrics to enable error bars')).toBeNull()
  })

  it('a cross-tab asks for its second variable, waits for its numbers, then draws', () => {
    const { rerender } = render(<AnalysisChartRenderer {...props('cross_tab', F, { crossTabColumnId: null })} />)
    expect(screen.getByText('Select a cross-tab column from Chart Options to compare')).toBeInTheDocument()
    rerender(<AnalysisChartRenderer {...props('cross_tab', F, { crossTabData: undefined })} />)
    expect(screen.getByText('Loading cross-tabulation...')).toBeInTheDocument()
    expect(screen.queryByTestId('frame')).toBeNull()
    rerender(<AnalysisChartRenderer {...props('cross_tab', F)} />)
    expect(screen.getByTestId('cross-tab')).toBeInTheDocument()
  })

  it('is a new frame for a new chart type, so a failed download’s message does not follow it', () => {
    const { rerender } = render(<AnalysisChartRenderer {...props('horizontal_bar', 'mean')} />)
    const first = screen.getByTestId('frame')
    rerender(<AnalysisChartRenderer {...props('horizontal_bar', 'mean', { chartTitle: 'Renamed' })} />)
    expect(screen.getByTestId('frame')).toBe(first)
    rerender(<AnalysisChartRenderer {...props('table', 'mean')} />)
    expect(screen.getByTestId('frame')).not.toBe(first)
  })
})
