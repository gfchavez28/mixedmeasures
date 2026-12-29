import { RefreshCw, Play, TriangleAlert } from 'lucide-react'
import { NoGroupsToDraw } from '@/components/charts/ChartGroupLines'
import type { MetricDefinitionResponse, AnalysisCrossTabResponse } from '@/lib/api'
import {
  statedChartN,
  type CategoryOrder,
  type ChartType,
  type ChartFormatting,
  type GroupOrganization,
  type SortOrder,
  shapeHistogramBars,
  describeHistogramBasis,
} from '@/lib/chart-data'
import { chartGroupNotes, chartWithheldLine, groupedByLine, groupsUnavailable } from '@/lib/chart-groups'
import { proportionLabel, statesChartN, varyingNNote } from '@/lib/chart-options'
import { Button } from '@/components/ui/button'
import ChartExportWrapper from '@/components/charts/ChartExportWrapper'
import DescriptivesChart from './DescriptivesChart'
import type { ScaleAgreement } from '@/lib/scale-comparison'
import AnalysisCrossTabTable from '@/components/charts/AnalysisCrossTabTable'

// ── Props ────────────────────────────────────────────────────────────────────

export interface AnalysisChartRendererProps {
  // State flags
  hasAnySelection: boolean
  isComputing: boolean
  qcError: string | null
  hasResults: boolean
  chartType: ChartType | null

  // Compute All action
  onComputeAll: () => void
  isComputeAllPending: boolean

  // Metric data
  orderedMetrics: MetricDefinitionResponse[]
  selectedMetrics: MetricDefinitionResponse[]
  colorMap: Map<number, string>
  activeLabelMap: Map<number, string> | undefined

  // Annotations
  chartTitle: string
  chartSubtitle: string
  chartFootnote: string

  // Display options
  display: 'percentage' | 'count'
  scaling: 'relative' | 'absolute'
  showChartN: boolean
  showGroupN: boolean
  showVariableN: 'off' | 'differing' | 'all'
  showCI: boolean
  metricType: string
  sortOrder: SortOrder
  axisTransform: 'linear' | 'log'

  // Formatting
  formatting: ChartFormatting

  // Response/scale options
  hiddenResponseOptions: string[]
  /** #1737 — *Category order*; the page passes the EFFECTIVE order (never count order over an ordinal variable). */
  scaleOrder: CategoryOrder
  hiddenGroupValues: string[]
  groupOrganization: GroupOrganization
  responseLabels: string[]

  // Diverging stacked bar
  divergingMode: boolean
  divergingCenter: string | null
  divergingCenterAuto: { centerLabel: string | null; mode: 'center' | 'boundary' }
  hasMixedScales: boolean
  /** #693 — whether the items behind a charted scale score share a scale. */
  scaleScoreAgreement?: ScaleAgreement | null
  hasMixedTypes: boolean

  // Line chart options
  showErrorBand: boolean
  lineStyle: 'connected' | 'markers'
  lineOverlay: boolean

  // Proportion config (for summary table label)
  proportionMode: 'numeric' | 'values'
  proportionOperator: string
  proportionThreshold: number
  proportionValues: string[]

  // Cross-tab
  crossTabColumnId: number | null
  crossTabDisplay: string
  crossTabData: AnalysisCrossTabResponse | undefined
}

// ── Component ────────────────────────────────────────────────────────────────

/**
 * The Quantitative page's Descriptives chart: its states, its notices and the frame with the export
 * buttons. 🔴 The chart itself is `DescriptivesChart`, which a Canvas embed mounts too — never a chart
 * component here, or the Canvas draws something else (#1967).
 */
export default function AnalysisChartRenderer(props: AnalysisChartRendererProps) {
  const {
    hasAnySelection, isComputing, qcError, hasResults, chartType,
    onComputeAll, isComputeAllPending,
    orderedMetrics, selectedMetrics, colorMap, activeLabelMap,
    chartTitle, chartSubtitle, chartFootnote,
    display, scaling, showChartN, showGroupN, showVariableN, showCI,
    metricType, sortOrder, axisTransform,
    formatting,
    hiddenResponseOptions, scaleOrder, hiddenGroupValues, groupOrganization, responseLabels,
    divergingMode, divergingCenter, divergingCenterAuto, hasMixedScales, hasMixedTypes,
    scaleScoreAgreement,
    showErrorBand, lineStyle, lineOverlay,
    proportionMode, proportionOperator, proportionThreshold, proportionValues,
    crossTabColumnId, crossTabDisplay, crossTabData,
  } = props

  if (!hasAnySelection) {
    return (
      <div className="text-center py-16">
        <p className="text-mm-text-muted">No variables selected.</p>
        <p className="text-sm text-mm-text-faint mt-1">
          Select variables or groups from the sidebar to visualize.
        </p>
      </div>
    )
  }

  if (isComputing) {
    return (
      <div className="flex items-center justify-center h-64 text-mm-text-faint text-sm gap-2" role="status" aria-live="polite">
        <RefreshCw className="w-4 h-4 animate-spin" />
        Computing...
      </div>
    )
  }

  if (qcError) {
    return (
      <div role="alert" className="flex items-center justify-center h-64 text-red-400 text-sm">
        {qcError}
      </div>
    )
  }

  const withheldLine = chartWithheldLine(orderedMetrics)
  if (withheldLine) {
    return (
      // Not a live region: the page's own, which is always mounted, says it (`whyNoChart`, #1890).
      <div className="flex items-center justify-center h-64 px-4 text-center text-mm-text-muted text-sm" data-testid="no-chart">
        {withheldLine}
      </div>
    )
  }

  if (!hasResults) {
    return (
      <div className="flex flex-col items-center justify-center h-64 text-mm-text-faint text-sm gap-2">
        <span>No computed results yet</span>
        <Button
          size="sm"
          variant="outline"
          onClick={onComputeAll}
          disabled={isComputeAllPending}
        >
          <Play className="w-3 h-3 mr-1" />
          Compute All
        </Button>
      </div>
    )
  }

  if (!chartType) {
    return (
      <div className="flex items-center justify-center h-64 text-mm-text-faint text-sm">
        Incompatible metric selection — try selecting metrics of the same type
      </div>
    )
  }

  // Check if CI data is missing on any selected metrics (need recompute).
  //
  // #769: this used to test only for the ABSENCE of `ci_lower`/`ci_upper`, which
  // is also true of every metric type that has no interval to compute — so a
  // frequency distribution raised "Recompute metrics to enable error bars", the
  // researcher pressed Compute All, and the banner stayed forever because
  // recomputing could never add the field. The toggle is hidden for those chart
  // types but `showCI` is a URL param that nothing clears, so it outlived the
  // control that set it.
  //
  // The honest test is "this result PREDATES the interval", and `ci_method` is
  // exactly that stamp: all four metric types now write it unconditionally —
  // `mean` and `proportion` and `domain_aggregate` since #690, and
  // `frequency_distribution` since queue #42 — including on the arm where the
  // bounds are null because n was too small. So an absent `ci_method` means a
  // stale row, which recomputing genuinely does fix, and a present one with
  // null bounds is correctly silent.
  //
  // ⚠️ A metric type added later MUST stamp `ci_method` even when it has no
  // interval to offer, or this banner returns as an unclearable promise.
  const ciMissing = showCI && selectedMetrics.some(m =>
    m.results.some(r => (r.result_data as Record<string, unknown>).ci_method === undefined)
  )

  /*
   * 🔴 **THERE IS NO "these results are out of date" NOTICE HERE, AND THAT IS A
   * MEASURED DECISION — do not add one back (#958 §6, removed 2026-09-21).**
   *
   * One shipped for half a day. It read `stale` off `selectedMetrics`, which
   * `AnalysisView` sets to the QUICK-COMPUTE response — and `quick_compute`
   * recomputes before it answers (`needs_compute = metric.stale or
   * len(metric.results) == 0`, `routers/metrics.py`), clearing the flag. So the
   * flag is false by the time anything here can read it.
   *
   * **Measured live on two stale GSS scale scores: each flipped to fresh on the
   * page load that selected it, and the notice never appeared across 24 samples
   * over 12 seconds.** The one state it could reach is a recompute that RAISED —
   * where its sentence ("the data behind them has changed, or they were computed
   * in another copy") would have been wrong anyway.
   *
   * ⚠️ **The disclosure this was built for is not missing; it is elsewhere, on the
   * surfaces that read stored scores and never recompute:** the Data view's
   * domain-score column and the crosswalk bracket (both render `stale`), the Excel
   * export (a Stale column plus an amber fill), the R export (a note naming each
   * score column that is out of date, #1229, and each it emits with nothing behind
   * it, #958), the record × variable matrix CSV (an out-of-date column's heading
   * says so, #1229), the Relationships & Comparisons results (they name the groups
   * whose scores are out of date, #1176), the import toast and the audit entry —
   * and, since this removal, the variable-group correlation matrix, which was
   * reporting `insufficient_n` for scores that had simply never been computed.
   */
  const ciNotice = ciMissing ? (
    <div className="flex items-center gap-2 px-3 py-2 mb-2 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded text-xs text-amber-700 dark:text-amber-300">
      <span>Recompute metrics to enable error bars</span>
      <Button
        size="sm"
        variant="outline"
        className="h-6 px-2 text-xs"
        onClick={onComputeAll}
        disabled={isComputeAllPending}
      >
        <RefreshCw className="w-3 h-3 mr-1" />
        Compute All
      </Button>
    </div>
  ) : null

  /**
   * #693 — the scale score's own disclosure, at the point the number is READ.
   *
   * Separate from `scaleWarning` below on purpose: that one is about the
   * SELECTED METRICS disagreeing with each other, and it explains a disabled
   * chart type. This one is about the items INSIDE an aggregate, and it
   * qualifies the number itself. `unknown` is deliberately quieter than
   * `mismatch` — nothing was demonstrated, only unchecked — but it is not
   * silent, because silence about an unchecked claim reads as a passed check.
   */
  const scaleScoreNotice = scaleScoreAgreement ? (
    <div
      className={`flex items-start gap-2 px-3 py-2 mb-2 rounded text-xs ${
        scaleScoreAgreement === 'mismatch'
          ? 'bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-300'
          : 'bg-mm-bg border text-mm-text-muted'
      }`}
      role="status"
    >
      <TriangleAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
      <span>
        {scaleScoreAgreement === 'mismatch'
          ? 'A scale score here averages items measured on different response scales, without '
            + 'rescaling — the result sits on none of them.'
          : 'Response scales aren’t recorded for some items behind a scale score, so Mixed '
            + 'Measures can’t check whether they match.'}
      </span>
    </div>
  ) : null

  const scaleWarning = (hasMixedTypes || hasMixedScales) ? (
    <div className="flex items-center gap-2 px-3 py-2 mb-2 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded text-xs text-amber-700 dark:text-amber-300" role="status">
      <TriangleAlert className="w-3.5 h-3.5 shrink-0" />
      <span>
        {hasMixedTypes
          ? 'Selected variables have different measurement types — heatmap and stacked bar are disabled.'
          : 'Selected variables have different response scales — heatmap and stacked bar are disabled.'}
      </span>
    </div>
  ) : null

  // #2030: a grouped chart with no group in it is never drawn as an ordinary one.
  const noGroups = groupsUnavailable(orderedMetrics, chartType)
  if (noGroups) return <NoGroupsToDraw copy={noGroups} />

  if (chartType === 'cross_tab' && crossTabColumnId && !crossTabData) {
    return (
      <>
        {scaleWarning}
        {scaleScoreNotice}
        <div className="flex items-center justify-center h-64 text-mm-text-faint text-sm gap-2">
          <RefreshCw className="w-4 h-4 animate-spin" />
          Loading cross-tabulation...
        </div>
      </>
    )
  }

  // The one N of the figure, whichever chart draws it (#2032), and what it says of its groups.
  const nInfo = statedChartN(orderedMetrics, { chartType, hiddenGroupValues })
  const statesN = statesChartN(chartType)
  // An HTML table has no SVG to save.
  const isTable = chartType === 'heatmap' || chartType === 'table' || chartType === 'frequency_table' || chartType === 'cross_tab'
  // Only where the chart draws intervals (`getVisibleOptions().showCI`); the summary table prints its own.
  const drawsIntervals = chartType === 'dumbbell' || chartType === 'line'
    || ((chartType === 'horizontal_bar' || chartType === 'vertical_bar') && metricType !== 'frequency_distribution')
  // #522: the bin rule is NAMED beside the chart — the stated-basis habit (#42's
  // CI label, #708's ordering label, the IRR bin-size control).
  const footnote = chartType === 'histogram'
    ? [chartFootnote, describeHistogramBasis(shapeHistogramBars(orderedMetrics[0], { binWidth: formatting.binWidth }).histogram)]
      .filter(Boolean).join(' ')
    : chartFootnote

  return (
    <>
      {scaleWarning}
      {scaleScoreNotice}
      {drawsIntervals && ciNotice}
      {/* Keyed, so a failed image download's message goes with the chart it was about. */}
      <ChartExportWrapper
        key={chartType}
        groupedBy={groupedByLine(orderedMetrics, chartType)}
        groupNotes={chartGroupNotes(orderedMetrics, chartType)}
        chartNRecords={nInfo.records}
        title={chartTitle}
        subtitle={chartSubtitle}
        footnote={footnote}
        supportsSvg={!isTable}
        filename={chartTitle || 'chart'}
        chartN={statesN ? nInfo.chartN : undefined}
        showChartN={showChartN}
        hasVaryingN={nInfo.hasVaryingN}
        autoFootnote={statesN && showChartN && nInfo.hasVaryingN
          ? varyingNNote(orderedMetrics, chartType, showVariableN) : undefined}
        formatting={formatting}
      >
        {chartType !== 'cross_tab' ? (
          <DescriptivesChart
            chartType={chartType}
            metrics={orderedMetrics}
            metricType={metricType}
            formatting={formatting}
            options={{
              display, scaling, sortOrder, categoryOrder: scaleOrder,
              hiddenResponseOptions, hiddenGroupValues, groupOrganization,
              showVariableN, showGroupN, showCI, axisTransform,
              showErrorBand, lineStyle, lineOverlay, divergingMode, divergingCenter,
              proportionLabel: proportionLabel(metricType, {
                mode: proportionMode, operator: proportionOperator,
                threshold: proportionThreshold, values: proportionValues,
              }),
            }}
            labelMap={activeLabelMap}
            colorMap={colorMap}
            responseLabels={responseLabels}
            divergingCenterAuto={divergingCenterAuto}
            animate
          />
        ) : crossTabData && crossTabColumnId ? (
          <AnalysisCrossTabTable
            data={crossTabData}
            display={crossTabDisplay}
            scaleOrder={scaleOrder}
            formatting={formatting}
          />
        ) : (
          <div className="flex items-center justify-center h-64 text-mm-text-faint text-sm">
            Select a cross-tab column from Chart Options to compare
          </div>
        )}
      </ChartExportWrapper>
    </>
  )
}
