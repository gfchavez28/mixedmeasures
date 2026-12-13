/**
 * #1925 — a stacked bar saved DIVERGING draws diverging on a Canvas, as it does on the Analysis page.
 *
 * The Canvas's `stacked_bar` arm read neither `diverging` nor `diverging_center`, so the embed — and
 * every Word, HTML and PDF image captured from it — drew an ordinary 100 % stacked bar under the
 * diverging chart's title. Both views now ask `chart-data.ts::divergingFigure`, with the automatic
 * centre read from the same labels (`responseLabelsOf`, the saved exclusions included).
 *
 * ⚠️ The chart is MOCKED to record its props (jsdom draws no recharts): what is compared is the
 * diverging figure each view hands it. The drawing itself is `StackedHorizontalBarChart`'s, tested
 * there (#1923) and driven live on a Canvas.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { render, cleanup, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { TooltipProvider } from '@/components/ui/tooltip'

const { seen } = vi.hoisted(() => ({ seen: [] as Record<string, unknown>[] }))
vi.mock('@/hooks/useAnalysisScope', () => ({ useAnalysisScope: () => ({ coderIds: null, coderScope: undefined, scopeKey: 'every-coder', scopeReady: true }) }))
vi.mock('html-to-image', () => ({ toPng: vi.fn() }))
vi.mock('@/components/charts/StackedHorizontalBarChart', () => ({
  default: (props: Record<string, unknown>) => { seen.push(props); return null },
}))
vi.mock('@/components/charts/ChartExportWrapper', () => ({
  default: (props: { children?: ReactNode }) => <>{props.children}</>,
}))
vi.mock('@/lib/api', () => ({
  metricsApi: { quickCompute: vi.fn(), crossTabulation: vi.fn() },
  comparisonsApi: { groupComparison: vi.fn() },
  codeAnalysisApi: {
    sourceFrequencies: vi.fn(), frequencies: vi.fn(), saturation: vi.fn(),
    cooccurrence: vi.fn(), demographicComparison: vi.fn(),
  },
  codesApi: { list: vi.fn() }, categoriesApi: { list: vi.fn() },
  observationsApi: { list: vi.fn(), listSegments: vi.fn() },
}))
vi.mock('@/lib/theme-context', async () => {
  const { CHART_COLORS } = await import('@/lib/chart-data')
  return {
    useTheme: () => ({ isDark: false, mode: 'light', toggleTheme: vi.fn(), setTheme: vi.fn() }),
    useChartColors: () => CHART_COLORS,
  }
})

import { metricsApi, type MetricDefinitionResponse } from '@/lib/api'
import {
  DEFAULT_FORMATTING, detectDivergingCenter, metricsHaveMixedScales, responseLabelsOf,
  type DivergingStackedBarData,
} from '@/lib/chart-data'
import InlineChartRenderer from './InlineChartRenderer'
import AnalysisChartRenderer from '@/components/analysis/AnalysisChartRenderer'
type AnalysisProps = Parameters<typeof AnalysisChartRenderer>[0]

afterEach(() => { cleanup(); seen.length = 0 })

/** A Likert item: `scale` its answers in order, `counts` per answer. */
function item(id: number, scale: string[], counts: number[]): MetricDefinitionResponse {
  const n = counts.reduce((a, b) => a + b, 0)
  return {
    id, name: `Q${id}`, input_source_label: `q${id}`, metric_type: 'frequency_distribution', input_source_id: id,
    input_source_type: 'dataset_column', grouping_column_id: null,
    results: [{
      group_value: null, valid_n: n,
      result_data: {
        scale_order: scale,
        counts: Object.fromEntries(scale.map((s, i) => [s, counts[i]])),
        percentages: Object.fromEntries(scale.map((s, i) => [s, (100 * counts[i]) / n])),
      },
    }],
  } as unknown as MetricDefinitionResponse
}

const FIVE = ['Strongly disagree', 'Disagree', 'Neutral', 'Agree', 'Strongly agree']
const FOUR = ['Strongly disagree', 'Disagree', 'Agree', 'Strongly agree']

interface Saved { diverging?: boolean; diverging_center?: string; exclude_values?: string[]; display?: string }

async function canvasFigure(metrics: MetricDefinitionResponse[], saved: Saved) {
  vi.mocked(metricsApi.quickCompute).mockResolvedValue({ metrics, computed_count: 0, reused_count: 1 } as never)
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <TooltipProvider><QueryClientProvider client={qc}>
      <InlineChartRenderer
        projectId={1} materialId={7} onFigure={() => {}}
        content={{
          column_ids: metrics.map(m => m.input_source_id), domain_ids: [], metric_type: 'frequency_distribution',
          chart_type: 'stacked_bar', ...saved,
        }}
      />
    </QueryClientProvider></TooltipProvider>,
  )
  await waitFor(() => expect(seen.length).toBeGreaterThan(0))
  const props = seen[seen.length - 1]
  cleanup(); seen.length = 0
  return props
}

/** What the Analysis page hands the chart for the same selection, as `useAnalysisDerived` derives it. */
function pageFigure(metrics: MetricDefinitionResponse[], saved: Saved) {
  const responseLabels = responseLabelsOf(metrics, saved.exclude_values ?? [])
  const props: AnalysisProps = {
    hasAnySelection: true, isComputing: false, qcError: null, hasResults: true, chartType: 'stacked_bar',
    onComputeAll: () => {}, isComputeAllPending: false,
    orderedMetrics: metrics, selectedMetrics: metrics, colorMap: new Map(), activeLabelMap: undefined,
    chartTitle: '', chartSubtitle: '', chartFootnote: '',
    display: 'percentage', scaling: 'relative', showChartN: false, showGroupN: false, showVariableN: 'off', showCI: false,
    metricType: 'frequency_distribution', sortOrder: 'none', axisTransform: 'linear',
    formatting: DEFAULT_FORMATTING,
    hiddenResponseOptions: [], scaleOrder: 'natural', hiddenGroupValues: [], groupOrganization: 'variable-first', responseLabels,
    divergingMode: saved.diverging ?? false, divergingCenter: saved.diverging_center ?? null,
    divergingCenterAuto: detectDivergingCenter(responseLabels), hasMixedScales: metricsHaveMixedScales(metrics),
    hasMixedTypes: false,
    showErrorBand: false, lineStyle: 'connected', lineOverlay: false,
    proportionMode: 'numeric', proportionOperator: '>=', proportionThreshold: 0, proportionValues: [],
    crossTabColumnId: null, crossTabDisplay: 'count', crossTabData: undefined,
  }
  render(<TooltipProvider><AnalysisChartRenderer {...props} /></TooltipProvider>)
  const drawn = seen[seen.length - 1]
  cleanup(); seen.length = 0
  return drawn
}

const figureOf = (props: Record<string, unknown>) => props.divergingData as DivergingStackedBarData | null | undefined

describe('#1925 — a diverging stacked bar on a Canvas', () => {
  const metrics = () => [item(1, FIVE, [3, 5, 4, 6, 2]), item(2, FIVE, [1, 2, 8, 5, 4])]

  it('draws diverging around the automatic centre, exactly as the Analysis page does', async () => {
    const canvas = await canvasFigure(metrics(), { diverging: true })
    const page = pageFigure(metrics(), { diverging: true })

    const fig = figureOf(canvas)
    expect(fig).toBeTruthy()
    expect(fig?.centerLabel).toBe('Neutral')
    expect(fig?.centerMode).toBe('center')
    expect(fig?.leftLabels).toEqual(['Disagree', 'Strongly disagree'])
    expect(fig?.rightLabels).toEqual(['Agree', 'Strongly agree'])
    expect(canvas.mode).toBe('100%')
    expect(fig).toEqual(figureOf(page))
  })

  it('takes the centre the researcher saved', async () => {
    const saved = { diverging: true, diverging_center: 'Disagree' }
    const canvas = await canvasFigure(metrics(), saved)

    expect(figureOf(canvas)?.centerLabel).toBe('Disagree')
    expect(figureOf(canvas)?.rightLabels).toEqual(['Neutral', 'Agree', 'Strongly agree'])
    expect(figureOf(canvas)).toEqual(figureOf(pageFigure(metrics(), saved)))
  })

  it('splits an even scale at its middle boundary', async () => {
    const even = [item(1, FOUR, [2, 3, 4, 1])]
    const canvas = await canvasFigure(even, { diverging: true })

    expect(figureOf(canvas)?.centerMode).toBe('boundary')
    expect(figureOf(canvas)?.centerLabel).toBeNull()
    expect(figureOf(canvas)).toEqual(figureOf(pageFigure(even, { diverging: true })))
  })

  it('reads the saved exclusions into the automatic centre, as the page reads its own', async () => {
    const saved = { diverging: true, exclude_values: ["Don't know"] }
    const even = [item(1, FOUR, [2, 3, 4, 1])]
    const canvas = await canvasFigure(even, saved)

    expect(figureOf(canvas)).toEqual(figureOf(pageFigure(even, saved)))
    // The labels the centre is read from include the excluded answer on both (a FIVE-label list).
    expect(figureOf(canvas)?.centerMode).toBe(detectDivergingCenter(responseLabelsOf(even, ["Don't know"])).mode)
  })

  it('a diverging chart draws shares even when its display was saved as counts, as on the page', async () => {
    const canvas = await canvasFigure(metrics(), { diverging: true, display: 'count' } as Saved)

    expect(canvas.mode).toBe('100%')
    expect(figureOf(canvas)?.centerLabel).toBe('Neutral')
  })

  it('a chart not saved diverging stays an ordinary stacked bar (the control)', async () => {
    const canvas = await canvasFigure(metrics(), {})

    expect(figureOf(canvas) ?? null).toBeNull()
    expect(figureOf(pageFigure(metrics(), {})) ?? null).toBeNull()
    expect(canvas.mode).toBe('100%')
  })
})
