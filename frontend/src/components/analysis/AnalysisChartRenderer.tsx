import { RefreshCw, Play, TriangleAlert } from 'lucide-react'
import type { MetricDefinitionResponse, AnalysisCrossTabResponse } from '@/lib/api'
import {
  getGroupValues,
  shapeScalarBarFigure,
  shapeFrequencyBarFigure,
  shapeHeatmapRows,
  shapeDumbbellRows,
  shapeStackedBars,
  shapeSummaryStats,
  divergingFigure,
  shapeLineChart,
  computeLineChartN,
  computeBarChartN,
  computeGroupedScalarChartN,
  computeHeatmapChartN,
  computeDumbbellChartN,
  computeStackedBarChartN,
  computeFreqBarChartN,
  chartIsDark,
  type CategoryOrder,
  type ChartType,
  type ChartFormatting,
  type GroupOrganization,
  type SortOrder,
  shapeHistogramBars,
  describeHistogramBasis,
  drawsVariableN,
  isGroupedMetrics,
} from '@/lib/chart-data'
import { groupDotColors, groupNameColors } from '@/lib/chart-fills'
import { useChartColors } from '@/lib/theme-context'
import { Button } from '@/components/ui/button'
import ChartExportWrapper from '@/components/charts/ChartExportWrapper'
import HorizontalBarChart from '@/components/charts/HorizontalBarChart'
import HeatmapTable from '@/components/charts/HeatmapTable'
import DumbbellChart from '@/components/charts/DumbbellChart'
import StackedHorizontalBarChart from '@/components/charts/StackedHorizontalBarChart'
import FrequencyBarChart from '@/components/charts/FrequencyBarChart'
import GroupedScalarBarChart from '@/components/charts/GroupedScalarBarChart'
import SummaryStatsTable from '@/components/charts/SummaryStatsTable'
import type { ScaleAgreement } from '@/lib/scale-comparison'
import VerticalBarChart from '@/components/charts/VerticalBarChart'
import LineChartComponent from '@/components/charts/LineChart'
import DetailedFrequencyTable from '@/components/charts/DetailedFrequencyTable'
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
  // The theme the charts draw in, read before any early return (a hook). The stacked bar's and
  // heatmap's grouped rows take their names' colours from here, so a dark chart needs the dark
  // shades (#1918: the light ones measured 2.00:1 on the dark surface).
  const chartColors = useChartColors()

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

  const exportFilename = chartTitle || 'chart'

  // #1757 AQ-9: the footnote says per-variable sample sizes are shown only where the
  // chart draws them — it said so with *Per-variable n* off (the default) and on a
  // grouped vertical bar, which draws none.
  const varyingFootnote = '* Not all records have values for every variable.'
    + (showVariableN !== 'off' && drawsVariableN(chartType, isGroupedMetrics(orderedMetrics))
      ? ' Per-variable sample sizes shown where they differ.'
      : '')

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

  // Each group's name colour, indexed over ALL group values (before hiding and sorting) so a group
  // keeps its colour; the theme's own shades, and the text colour in black and white — the rule
  // the three chart components ask (`groupNameColors`, #1918).
  // A chosen palette's names take the text colour and its colour moves to the dot (`groupDotColors`).
  const allGroupValsForColors = getGroupValues(orderedMetrics)
  const groupColorArgs = [allGroupValsForColors, formatting.colorPalette, formatting.patterns, chartIsDark(chartColors), chartColors.text] as const
  const groupTextColors = allGroupValsForColors.length > 0 ? groupNameColors(...groupColorArgs) : undefined
  const groupDotColorMap = allGroupValsForColors.length > 0 ? groupDotColors(...groupColorArgs) : undefined
  const shapeOpts = {
    hiddenLabels: hiddenResponseOptions.length > 0 ? hiddenResponseOptions : undefined,
    categoryOrder: scaleOrder !== 'natural' ? scaleOrder : undefined,
    customColors: Object.keys(formatting.customColors).length > 0 ? formatting.customColors : undefined,
    hiddenGroupValues: hiddenGroupValues.length > 0 ? hiddenGroupValues : undefined,
    groupOrganization: groupOrganization !== 'variable-first' ? groupOrganization : undefined,
    sortOrder: sortOrder !== 'none' ? sortOrder : undefined,
    groupTextColors,
    groupDotColors: groupDotColorMap,
  }

  const chartContent = (() => { switch (chartType) {
    case 'horizontal_bar': {
      if (metricType === 'frequency_distribution') {
        // Per-question frequency bars
        const nInfo = computeFreqBarChartN(orderedMetrics)
        const autoFootnote = showChartN && nInfo.hasVaryingN ? varyingFootnote : undefined
        return (
          <ChartExportWrapper
            title={chartTitle}
            subtitle={chartSubtitle}
            footnote={chartFootnote}
            filename={exportFilename}
            chartN={nInfo.chartN}
            showChartN={showChartN}
            hasVaryingN={nInfo.hasVaryingN}
            autoFootnote={autoFootnote}
            formatting={formatting}
          >
            <FrequencyBarChart
              metrics={orderedMetrics}
              display={display}
              sortOrder={sortOrder}
              showVariableN={showVariableN}
              chartN={nInfo.chartN}
              formatting={formatting}
              hiddenLabels={shapeOpts.hiddenLabels}
              categoryOrder={scaleOrder}
              labelMap={activeLabelMap}
              hiddenGroupValues={shapeOpts.hiddenGroupValues}
            />
          </ChartExportWrapper>
        )
      }
      // Scalar bar chart — grouped or ungrouped, decided by the ONE function the
      // Canvas embed and its export also ask (#1406).
      const hFigure = shapeScalarBarFigure(orderedMetrics, { colorMap, labelMap: activeLabelMap, hiddenGroupValues, sortOrder })
      if (hFigure.kind === 'grouped') {
        const visibleGroupVals = hFigure.groupValues
        const groupedSections = hFigure.sections
        const nInfo = computeGroupedScalarChartN(groupedSections)
        const autoFootnote = showChartN && nInfo.hasVaryingN ? varyingFootnote : undefined
        return (
          <>
            {ciNotice}
            <ChartExportWrapper
              title={chartTitle}
              subtitle={chartSubtitle}
              footnote={chartFootnote}
              filename={exportFilename}
              chartN={nInfo.chartN}
              showChartN={showChartN}
              hasVaryingN={nInfo.hasVaryingN}
              autoFootnote={autoFootnote}
              formatting={formatting}
            >
              <GroupedScalarBarChart
                sections={groupedSections}
                groupValues={visibleGroupVals}
                sortOrder={sortOrder}
                showVariableN={showVariableN}
                chartN={nInfo.chartN}
                showCI={showCI}
                formatting={formatting}
                metricType={metricType}
                axisTransform={axisTransform}
              />
            </ChartExportWrapper>
          </>
        )
      }
      const barData = hFigure.bars
      const nInfo = computeBarChartN(barData)
      const autoFootnote = showChartN && nInfo.hasVaryingN ? varyingFootnote : undefined
      return (
        <>
          {ciNotice}
          <ChartExportWrapper
            title={chartTitle}
            subtitle={chartSubtitle}
            footnote={chartFootnote}
            filename={exportFilename}
            chartN={nInfo.chartN}
            showChartN={showChartN}
            hasVaryingN={nInfo.hasVaryingN}
            autoFootnote={autoFootnote}
            formatting={formatting}
          >
            <HorizontalBarChart
              data={barData}
              sortOrder={sortOrder}
              showVariableN={showVariableN}
              chartN={nInfo.chartN}
              showCI={showCI}
              formatting={formatting}
              metricType={metricType}
              lineOverlay={lineOverlay}
              axisTransform={axisTransform}
            />
          </ChartExportWrapper>
        </>
      )
    }
    case 'stacked_bar': {
      const stackedData = shapeStackedBars(orderedMetrics, formatting.colorPalette, shapeOpts, activeLabelMap)
      const nInfo = computeStackedBarChartN(stackedData)
      const autoFootnote = showChartN && nInfo.hasVaryingN ? varyingFootnote : undefined

      // Diverging layout — the one decision a Canvas embed asks too (#1925)
      const divergingData = divergingFigure(stackedData, {
        diverging: divergingMode,
        center: divergingCenter,
        auto: divergingCenterAuto,
        hasMixedScales,
      })

      return (
        <ChartExportWrapper
          title={chartTitle}
          subtitle={chartSubtitle}
          footnote={chartFootnote}
          filename={exportFilename}
          chartN={nInfo.chartN}
          showChartN={showChartN}
          hasVaryingN={nInfo.hasVaryingN}
          autoFootnote={autoFootnote}
          formatting={formatting}
        >
          <StackedHorizontalBarChart
            data={stackedData}
            mode={divergingMode ? '100%' : (display === 'count' ? 'count' : '100%')}
            sortOrder={sortOrder}
            showVariableN={showVariableN}
            chartN={nInfo.chartN}
            formatting={formatting}
            divergingData={divergingData}
          />
        </ChartExportWrapper>
      )
    }
    case 'heatmap': {
      const heatmapData = shapeHeatmapRows(orderedMetrics, shapeOpts, activeLabelMap)
      const nInfo = computeHeatmapChartN(heatmapData)
      const autoFootnote = showChartN && nInfo.hasVaryingN ? varyingFootnote : undefined
      return (
        <ChartExportWrapper
          title={chartTitle}
          subtitle={chartSubtitle}
          footnote={chartFootnote}
          supportsSvg={false}
          filename={exportFilename}
          chartN={nInfo.chartN}
          showChartN={showChartN}
          hasVaryingN={nInfo.hasVaryingN}
          autoFootnote={autoFootnote}
          formatting={formatting}
        >
          <HeatmapTable
            data={heatmapData}
            display={display}
            scaling={scaling}
            showVariableN={showVariableN}
            chartN={nInfo.chartN}
            formatting={formatting}
          />
        </ChartExportWrapper>
      )
    }
    case 'dumbbell': {
      const dumbbellData = shapeDumbbellRows(orderedMetrics, activeLabelMap, {
        hiddenGroupValues: shapeOpts.hiddenGroupValues,
        sortOrder: shapeOpts.sortOrder,
      })
      const nInfo = computeDumbbellChartN(dumbbellData)
      const autoFootnote = showChartN && nInfo.hasVaryingN ? varyingFootnote : undefined
      return (
        <>
          {ciNotice}
          <ChartExportWrapper
            title={chartTitle}
            subtitle={chartSubtitle}
            footnote={chartFootnote}
            filename={exportFilename}
            chartN={nInfo.chartN}
            showChartN={showChartN}
            hasVaryingN={nInfo.hasVaryingN}
            autoFootnote={autoFootnote}
            formatting={formatting}
          >
            <DumbbellChart
              data={dumbbellData}
              showGroupN={showGroupN}
              showVariableN={showVariableN}
              chartN={nInfo.chartN}
              groupNs={nInfo.groupNs}
              hasVaryingGroupN={nInfo.hasVaryingGroupN}
              showCI={showCI}
              formatting={formatting}
              metricType={metricType}
              axisTransform={axisTransform}
            />
          </ChartExportWrapper>
        </>
      )
    }
    case 'table': {
      const statsData = shapeSummaryStats(orderedMetrics, activeLabelMap, metricType, { hiddenGroupValues, sortOrder })
      const tablePropLabel = metricType === 'proportion'
        ? (proportionMode === 'values' && proportionValues.length > 0
          ? proportionValues.join(', ')
          : proportionMode === 'numeric'
            ? `${proportionOperator} ${proportionThreshold}`
            : undefined)
        : undefined
      return (
        <ChartExportWrapper
          title={chartTitle}
          subtitle={chartSubtitle}
          footnote={chartFootnote}
          supportsSvg={false}
          filename={exportFilename}
          formatting={formatting}
        >
          <SummaryStatsTable
            data={statsData}
            showCI={showCI}
            formatting={formatting}
            metricType={metricType}
            proportionLabel={tablePropLabel}
          />
        </ChartExportWrapper>
      )
    }
    case 'vertical_bar': {
      if (metricType === 'frequency_distribution') {
        // Single-question freq → vertical bars (#1406: the shared decision)
        const vFreq = shapeFrequencyBarFigure(orderedMetrics, { ...shapeOpts, hiddenGroupValues, sortOrder })
        if (vFreq.kind === 'grouped') {
          const visibleGroupVals = vFreq.groupValues
          const groupedFreqData = vFreq.section
          const nInfo = computeFreqBarChartN(orderedMetrics)
          const autoFootnote = showChartN && nInfo.hasVaryingN ? varyingFootnote : undefined
          return (
            <ChartExportWrapper
              title={chartTitle} subtitle={chartSubtitle} footnote={chartFootnote}
              filename={exportFilename} chartN={nInfo.chartN} showChartN={showChartN}
              hasVaryingN={nInfo.hasVaryingN} autoFootnote={autoFootnote} formatting={formatting}
            >
              <VerticalBarChart
                groupedFrequencyData={groupedFreqData}
                display={display}
                sortOrder={sortOrder}
                showVariableN={showVariableN}
                chartN={nInfo.chartN}
                formatting={formatting}
                responseLabels={responseLabels}
                groupValues={visibleGroupVals}
              />
            </ChartExportWrapper>
          )
        }
        const freqBars = vFreq.bars
        const nInfo = computeFreqBarChartN(orderedMetrics)
        const autoFootnote = showChartN && nInfo.hasVaryingN ? varyingFootnote : undefined
        return (
          <ChartExportWrapper
            title={chartTitle} subtitle={chartSubtitle} footnote={chartFootnote}
            filename={exportFilename} chartN={nInfo.chartN} showChartN={showChartN}
            hasVaryingN={nInfo.hasVaryingN} autoFootnote={autoFootnote} formatting={formatting}
          >
            <VerticalBarChart
              frequencyData={freqBars}
              display={display}
              sortOrder={sortOrder}
              showVariableN={showVariableN}
              chartN={nInfo.chartN}
              formatting={formatting}
            />
          </ChartExportWrapper>
        )
      }
      // Scalar ungrouped / grouped (#1406: the shared decision)
      const vFigure = shapeScalarBarFigure(orderedMetrics, { colorMap, labelMap: activeLabelMap, hiddenGroupValues, sortOrder })
      if (vFigure.kind === 'grouped') {
        const visibleGroupVals = vFigure.groupValues
        const groupedSections = vFigure.sections
        const nInfo = computeGroupedScalarChartN(groupedSections)
        const autoFootnote = showChartN && nInfo.hasVaryingN ? varyingFootnote : undefined
        return (
          <>
            {ciNotice}
            <ChartExportWrapper
              title={chartTitle} subtitle={chartSubtitle} footnote={chartFootnote}
              filename={exportFilename} chartN={nInfo.chartN} showChartN={showChartN}
              hasVaryingN={nInfo.hasVaryingN} autoFootnote={autoFootnote} formatting={formatting}
            >
              <VerticalBarChart
                groupedScalarData={groupedSections}
                showCI={showCI}
                formatting={formatting}
                metricType={metricType}
                groupValues={visibleGroupVals}
                axisTransform={axisTransform}
              />
            </ChartExportWrapper>
          </>
        )
      }
      const barData = vFigure.bars
      const vBarNInfo = computeBarChartN(barData)
      const vBarAutoFootnote = showChartN && vBarNInfo.hasVaryingN ? varyingFootnote : undefined
      return (
        <>
          {ciNotice}
          <ChartExportWrapper
            title={chartTitle} subtitle={chartSubtitle} footnote={chartFootnote}
            filename={exportFilename} chartN={vBarNInfo.chartN} showChartN={showChartN}
            hasVaryingN={vBarNInfo.hasVaryingN} autoFootnote={vBarAutoFootnote} formatting={formatting}
          >
            <VerticalBarChart
              scalarData={barData}
              showVariableN={showVariableN}
              showCI={showCI}
              chartN={vBarNInfo.chartN}
              formatting={formatting}
              metricType={metricType}
              axisTransform={axisTransform}
            />
          </ChartExportWrapper>
        </>
      )
    }
    case 'line': {
      const lineData = shapeLineChart(orderedMetrics, colorMap, activeLabelMap, {
        hiddenGroupValues: shapeOpts.hiddenGroupValues,
        sortOrder: shapeOpts.sortOrder,
      })
      const lineNInfo = computeLineChartN(lineData)
      const autoFootnote = showChartN && lineNInfo.hasVaryingN ? varyingFootnote : undefined
      return (
        <>
          {ciNotice}
          <ChartExportWrapper
            title={chartTitle} subtitle={chartSubtitle} footnote={chartFootnote}
            filename={exportFilename} chartN={lineNInfo.chartN} showChartN={showChartN}
            hasVaryingN={lineNInfo.hasVaryingN} autoFootnote={autoFootnote} formatting={formatting}
          >
            <LineChartComponent
              data={lineData}
              showCI={showCI}
              showErrorBand={showErrorBand}
              lineStyle={lineStyle}
              showVariableN={showVariableN}
              showGroupN={showGroupN}
              chartN={lineNInfo.chartN}
              groupNs={lineNInfo.groupNs}
              formatting={formatting}
              metricType={metricType}
              axisTransform={axisTransform}
            />
          </ChartExportWrapper>
        </>
      )
    }
    case 'frequency_table': {
      return (
        <ChartExportWrapper
          title={chartTitle} subtitle={chartSubtitle} footnote={chartFootnote}
          supportsSvg={false} filename={exportFilename} formatting={formatting}
        >
          <DetailedFrequencyTable
            metrics={orderedMetrics}
            formatting={formatting}
            labelMap={activeLabelMap}
            categoryOrder={scaleOrder}
            hiddenLabels={hiddenResponseOptions}
            hiddenGroupValues={hiddenGroupValues}
            sortOrder={sortOrder}
          />
        </ChartExportWrapper>
      )
    }
    case 'histogram': {
      // #522 — display-side binning over the per-value counts already on the
      // wire. `shapeHistogramBars` emits NO interval fields, so the error bars
      // queue #42 added to this payload are suppressed structurally rather than
      // by a flag: once the categories are binned, a per-category interval no
      // longer describes the bars drawn.
      const { bars, histogram } = shapeHistogramBars(orderedMetrics[0], { binWidth: formatting.binWidth })
      const nInfo = computeFreqBarChartN(orderedMetrics)
      const basis = describeHistogramBasis(histogram)
      // The bin rule is NAMED beside the chart — the stated-basis habit (#42's
      // CI label, #708's ordering label, the IRR bin-size control).
      const footnote = [chartFootnote, basis].filter(Boolean).join(' ')
      return (
        <ChartExportWrapper
          title={chartTitle} subtitle={chartSubtitle} footnote={footnote}
          filename={exportFilename} chartN={nInfo.chartN} showChartN={showChartN}
          hasVaryingN={nInfo.hasVaryingN} formatting={formatting}
        >
          <VerticalBarChart
            histogram
            frequencyData={bars}
            display={display}
            sortOrder="none"
            showVariableN={showVariableN}
            chartN={nInfo.chartN}
            formatting={formatting}
          />
        </ChartExportWrapper>
      )
    }

    case 'cross_tab': {
      if (!crossTabColumnId) {
        return (
          <ChartExportWrapper
            title={chartTitle} subtitle={chartSubtitle} footnote={chartFootnote}
            supportsSvg={false} filename={exportFilename} formatting={formatting}
          >
            <div className="flex items-center justify-center h-64 text-mm-text-faint text-sm">
              Select a cross-tab column from Chart Options to compare
            </div>
          </ChartExportWrapper>
        )
      }
      if (!crossTabData) {
        return (
          <div className="flex items-center justify-center h-64 text-mm-text-faint text-sm gap-2">
            <RefreshCw className="w-4 h-4 animate-spin" />
            Loading cross-tabulation...
          </div>
        )
      }
      return (
        <ChartExportWrapper
          title={chartTitle} subtitle={chartSubtitle} footnote={chartFootnote}
          supportsSvg={false} filename={exportFilename} formatting={formatting}
        >
          <AnalysisCrossTabTable
            data={crossTabData}
            display={crossTabDisplay}
            scaleOrder={scaleOrder}
            formatting={formatting}
          />
        </ChartExportWrapper>
      )
    }
    default:
      return null
  } })()

  return (
    <>
      {scaleWarning}
      {scaleScoreNotice}
      {chartContent}
    </>
  )
}
