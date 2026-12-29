/**
 * A descriptives chart, drawn. The Quantitative page (`AnalysisChartRenderer`) and a Canvas embed
 * (`InlineChartRenderer`) both mount THIS, so a saved chart is the same figure in both places: the page
 * gives it its own state, the Canvas the saved settings (`inline-chart-params.ts::savedChartOptions`).
 *
 * 🔴 Never draw a descriptives chart type in either view directly. Two lists of props was the cause of
 * #1406, #1479, #1925, #1442 and #1967 — each a choice one view passed and the other dropped. A new
 * option joins `lib/chart-options.ts::DescriptivesChartOptions`, whose members are all required.
 *
 * What stays with each view: its frame (title, *N = …*, the export buttons), its loading and empty
 * states, the histogram's basis line, and the cross-tab, whose numbers come from an endpoint of its own.
 */
import {
  chartIsDark,
  divergingFigure,
  dumbbellGroupNs,
  getGroupValues,
  lineGroupNs,
  metricsHaveMixedScales,
  shapeDumbbellRows,
  shapeFrequencyBarFigure,
  shapeHeatmapRows,
  shapeHistogramBars,
  shapeLineChart,
  shapeScalarBarFigure,
  shapeStackedBars,
  shapeSummaryStats,
  statedChartN,
  type ChartFormatting,
  type DivergingCenterResult,
} from '@/lib/chart-data'
import type { MetricDefinitionResponse } from '@/lib/api'
import { groupDotColors, groupNameColors } from '@/lib/chart-fills'
import { shapeOptionsOf, type DescriptivesChartOptions, type DescriptivesChartType } from '@/lib/chart-options'
import { useChartColors } from '@/lib/theme-context'
import DetailedFrequencyTable from '@/components/charts/DetailedFrequencyTable'
import DumbbellChart from '@/components/charts/DumbbellChart'
import FrequencyBarChart from '@/components/charts/FrequencyBarChart'
import GroupedScalarBarChart from '@/components/charts/GroupedScalarBarChart'
import HeatmapTable from '@/components/charts/HeatmapTable'
import HorizontalBarChart from '@/components/charts/HorizontalBarChart'
import LineChartComponent from '@/components/charts/LineChart'
import StackedHorizontalBarChart from '@/components/charts/StackedHorizontalBarChart'
import SummaryStatsTable from '@/components/charts/SummaryStatsTable'
import VerticalBarChart from '@/components/charts/VerticalBarChart'

export interface DescriptivesChartProps {
  chartType: DescriptivesChartType
  /** In the order drawn (`lib/chart-options.ts::orderMetrics`). */
  metrics: MetricDefinitionResponse[]
  metricType: string
  formatting: ChartFormatting
  options: DescriptivesChartOptions
  /** Short labels by metric id (`shortMetricLabels`); `undefined` = the full ones. */
  labelMap: Map<number, string> | undefined
  /** A variable group's own colour, by variable and group id (`buildColumnDomainColorMap`). */
  colorMap: Map<number, string> | undefined
  /** Every answer the variables hold, the excluded ones included (`responseLabelsOf`). */
  responseLabels: string[]
  /** The automatic centre of a diverging bar (`detectDivergingCenter` over those answers). */
  divergingCenterAuto: DivergingCenterResult
  /** Whether bars may grow in: a Canvas embed is photographed for its exports, so it says no. */
  animate: boolean
}

export default function DescriptivesChart({
  chartType, metrics, metricType, formatting, options, labelMap, colorMap, responseLabels,
  divergingCenterAuto, animate,
}: DescriptivesChartProps) {
  const chartColors = useChartColors()
  // 'auto' is recharts' own default: marks grow in unless the reader asked for reduced motion.
  const isAnimationActive = animate ? 'auto' : false
  const {
    display, scaling, sortOrder, categoryOrder, showVariableN, showGroupN, showCI, axisTransform,
  } = options

  // Each group's name colour, indexed over ALL group values (before hiding and sorting) so a group
  // keeps its colour; the theme's own shades, and the text colour in black and white — the rule
  // the three chart components ask (`groupNameColors`, #1918).
  // A chosen palette's names take the text colour and its colour moves to the dot (`groupDotColors`).
  const groups = getGroupValues(metrics)
  const colorArgs = [groups, formatting.colorPalette, formatting.patterns, chartIsDark(chartColors), chartColors.text] as const
  const shapeOpts = {
    ...shapeOptionsOf(options),
    customColors: Object.keys(formatting.customColors).length > 0 ? formatting.customColors : undefined,
    groupTextColors: groups.length > 0 ? groupNameColors(...colorArgs) : undefined,
    groupDotColors: groups.length > 0 ? groupDotColors(...colorArgs) : undefined,
  }
  // The one N of the figure, whichever chart draws it (#2032).
  const { chartN } = statedChartN(metrics, { chartType, hiddenGroupValues: shapeOpts.hiddenGroupValues })
  // What every chart that prints sample sizes and sorts its own marks takes.
  const common = { sortOrder, showVariableN, chartN, formatting }
  // #1406: grouped or not is decided once, for both bar directions and the exported table.
  const scalarFigure = () => shapeScalarBarFigure(metrics, { ...shapeOpts, colorMap, labelMap })

  switch (chartType) {
    case 'horizontal_bar': {
      if (metricType === 'frequency_distribution') {
        return (
          <FrequencyBarChart
            {...common}
            metrics={metrics}
            display={display}
            hiddenLabels={shapeOpts.hiddenLabels}
            categoryOrder={categoryOrder}
            labelMap={labelMap}
            hiddenGroupValues={shapeOpts.hiddenGroupValues}
            isAnimationActive={isAnimationActive}
          />
        )
      }
      const figure = scalarFigure()
      if (figure.kind === 'grouped') {
        return (
          <GroupedScalarBarChart
            {...common}
            sections={figure.sections}
            groupValues={figure.groupValues}
            showCI={showCI}
            metricType={metricType}
            axisTransform={axisTransform}
            isAnimationActive={isAnimationActive}
          />
        )
      }
      return (
        <HorizontalBarChart
          {...common}
          data={figure.bars}
          showCI={showCI}
          metricType={metricType}
          lineOverlay={options.lineOverlay}
          axisTransform={axisTransform}
          isAnimationActive={isAnimationActive}
        />
      )
    }

    case 'stacked_bar': {
      const data = shapeStackedBars(metrics, formatting.colorPalette, shapeOpts, labelMap)
      return (
        <StackedHorizontalBarChart
          {...common}
          data={data}
          mode={options.divergingMode ? '100%' : (display === 'count' ? 'count' : '100%')}
          divergingData={divergingFigure(data, {
            diverging: options.divergingMode,
            center: options.divergingCenter,
            auto: divergingCenterAuto,
            hasMixedScales: metricsHaveMixedScales(metrics),
          })}
        />
      )
    }

    case 'heatmap':
      return (
        <HeatmapTable
          data={shapeHeatmapRows(metrics, shapeOpts, labelMap)}
          display={display}
          scaling={scaling}
          showVariableN={showVariableN}
          chartN={chartN}
          formatting={formatting}
        />
      )

    case 'dumbbell': {
      const data = shapeDumbbellRows(metrics, labelMap, shapeOpts)
      const { groupNs, hasVaryingGroupN } = dumbbellGroupNs(data)
      return (
        <DumbbellChart
          data={data}
          showGroupN={showGroupN}
          showVariableN={showVariableN}
          chartN={chartN}
          groupNs={groupNs}
          hasVaryingGroupN={hasVaryingGroupN}
          showCI={showCI}
          formatting={formatting}
          metricType={metricType}
          axisTransform={axisTransform}
        />
      )
    }

    case 'table':
      return (
        <SummaryStatsTable
          data={shapeSummaryStats(metrics, labelMap, metricType, shapeOpts)}
          showCI={showCI}
          formatting={formatting}
          metricType={metricType}
          proportionLabel={options.proportionLabel}
        />
      )

    case 'vertical_bar': {
      if (metricType === 'frequency_distribution') {
        const figure = shapeFrequencyBarFigure(metrics, shapeOpts)
        return figure.kind === 'grouped' ? (
          <VerticalBarChart
            {...common}
            groupedFrequencyData={figure.section}
            display={display}
            responseLabels={responseLabels}
            groupValues={figure.groupValues}
          />
        ) : (
          <VerticalBarChart {...common} frequencyData={figure.bars} display={display} />
        )
      }
      const figure = scalarFigure()
      return figure.kind === 'grouped' ? (
        <VerticalBarChart
          groupedScalarData={figure.sections}
          showCI={showCI}
          formatting={formatting}
          metricType={metricType}
          groupValues={figure.groupValues}
          axisTransform={axisTransform}
        />
      ) : (
        <VerticalBarChart
          scalarData={figure.bars}
          showVariableN={showVariableN}
          showCI={showCI}
          chartN={chartN}
          formatting={formatting}
          metricType={metricType}
          axisTransform={axisTransform}
        />
      )
    }

    case 'line': {
      const data = shapeLineChart(metrics, colorMap, labelMap, shapeOpts)
      return (
        <LineChartComponent
          data={data}
          showCI={showCI}
          showErrorBand={options.showErrorBand}
          lineStyle={options.lineStyle}
          showVariableN={showVariableN}
          showGroupN={showGroupN}
          chartN={chartN}
          groupNs={lineGroupNs(data).groupNs}
          formatting={formatting}
          metricType={metricType}
          axisTransform={axisTransform}
        />
      )
    }

    case 'frequency_table':
      return (
        <DetailedFrequencyTable
          metrics={metrics}
          formatting={formatting}
          labelMap={labelMap}
          categoryOrder={categoryOrder}
          hiddenLabels={shapeOpts.hiddenLabels}
          hiddenGroupValues={shapeOpts.hiddenGroupValues}
          sortOrder={sortOrder}
        />
      )

    case 'histogram':
      // #522 — display-side binning over the per-value counts already on the wire.
      // `shapeHistogramBars` emits NO interval fields: once the categories are binned, a
      // per-category interval no longer describes the bars drawn. The bins' own order is the
      // only honest one, so no sort reaches it.
      return (
        <VerticalBarChart
          histogram
          frequencyData={shapeHistogramBars(metrics[0], { binWidth: formatting.binWidth }).bars}
          display={display}
          sortOrder="none"
          showVariableN={showVariableN}
          chartN={chartN}
          formatting={formatting}
        />
      )
  }
}
