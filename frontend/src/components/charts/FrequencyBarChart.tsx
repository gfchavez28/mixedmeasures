import { useMemo, useRef, useState, useEffect } from 'react'
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
} from 'recharts'
import type { MetricDefinitionResponse } from '@/lib/api'
import { metricDisplayLabel } from '@/lib/metric-label'
import {
  DISPLAY_PRECISION,
  mergeFormatting,
  computeYAxisWidth,
  nameColumnWidth,
  wrapLabel,
  shapeFrequencyBars,
  shapeGroupedFrequencyBars,
  buildUnifiedLabels,
  frequencyUndefined,
  frequencyUndefinedReason,
  undefinedGroupsNote,
  getGroupValues,
  sortGroupValues,
  isGroupedMetrics,
  resolveFrequencyBarColors,
  chartIsDark,
} from '@/lib/chart-data'
import { useChartColors } from '@/lib/theme-context'
import { groupNameColors, outlineProps, resolveGroupFills, swatchSize, type SeriesFill } from '@/lib/chart-fills'
import { groupedBandHeight, horizontalLabelMargin, X_AXIS_HEIGHT, type BarLabelLayout } from '@/lib/bar-label-layout'
import { BarLabelLayer } from './BarLabelLayer'
import { HiddenValuesNote } from './HiddenValuesNote'
import { useSectionLabelLayouts } from './useSectionLabelLayouts'
import { FillSwatch, PaintSwatch } from './ChartPatterns'
import { GroupLegend } from './GroupLegend'
import { usePatternPaint } from './usePatternPaint'
import { NO_VALUE, undefinedTooltip } from '@/lib/stat-format'
import { pooledNLabel } from '@/lib/aggregate-basis'
import type { BarDatum, CategoryOrder, ChartFormatting, VariableNMode, GroupedFrequencySection, SortOrder } from '@/lib/chart-data'
import type { RechartsTooltipProps, RechartsPayloadEntry, ChartDataRow } from '@/lib/chart-types'
import { ChartFigure } from './ChartFigure'

interface FrequencyBarChartProps {
  metrics: MetricDefinitionResponse[]
  display?: 'count' | 'percentage'
  sortOrder?: SortOrder
  showVariableN?: VariableNMode
  chartN?: number
  formatting?: Partial<ChartFormatting>
  hiddenLabels?: string[]
  /** #1737 — the order of each variable's categories (*Category order*). */
  categoryOrder?: CategoryOrder
  labelMap?: Map<number, string>
  hiddenGroupValues?: string[]
  /** Whether bars grow in. A Canvas embed is photographed, so it says no (#2082). */
  isAnimationActive?: boolean | 'auto'
}

function CustomTooltip({ active, payload }: RechartsTooltipProps) {
  if (!active || !payload?.length) return null
  const d = payload[0].payload as unknown as BarDatum
  return (
    <div className="bg-mm-surface border rounded shadow-xs px-3 py-2 text-xs">
      <div className="font-medium mb-1 text-mm-text">{d.label}</div>
      {d.percentage != null && <div>Percentage: {d.percentage.toFixed(DISPLAY_PRECISION)}%</div>}
      {d.count != null && <div>Count: {d.count}</div>}
      {d.n != null && <div className="text-mm-text-muted">n = {d.n}</div>}
    </div>
  )
}

function GroupedTooltip({ active, payload, label }: RechartsTooltipProps) {
  if (!active || !payload?.length) return null
  return (
    <div className="bg-mm-surface border rounded shadow-xs px-3 py-2 text-xs max-w-xs">
      <div className="font-medium mb-1 text-mm-text">{label}</div>
      {payload.map((entry: RechartsPayloadEntry) => (
        <div key={entry.name} className="flex items-center gap-1.5">
          <PaintSwatch paint={entry.fill} />
          <span className="text-mm-text-secondary">{entry.name}:</span>
          <span className="font-medium">
            {(entry.payload[`_count_${entry.name}`] as number) ?? entry.value}
            {entry.payload[`_pct_${entry.name}`] != null && (
              <span className="text-mm-text-faint ml-1">
                ({(entry.payload[`_pct_${entry.name}`] as number).toFixed(DISPLAY_PRECISION)}%)
              </span>
            )}
          </span>
          {entry.payload[`_n_${entry.name}`] != null && (
            <span className="text-mm-text-faint ml-1">
              n={entry.payload[`_n_${entry.name}`] as number}
            </span>
          )}
        </div>
      ))}
    </div>
  )
}

/** An answer's bar colour — one source for the bar and the label drawn inside it (#1942). */
function answerFill(responseColors: Record<string, string>, label: string): string {
  return responseColors[label] || '#3b82f6'
}

function SingleFrequencyChart({
  metric,
  barData,
  display,
  showVariableN,
  chartN,
  responseColors,
  fmt,
  sectionLabel,
  fullLabel,
  responseLabels,
  isAnimationActive,
  onLayout,
}: {
  metric: MetricDefinitionResponse
  barData: BarDatum[]
  display: 'count' | 'percentage'
  showVariableN: VariableNMode
  chartN?: number
  responseColors: Record<string, string>
  fmt: ChartFormatting
  sectionLabel: string
  fullLabel: string
  responseLabels: string[]
  isAnimationActive: boolean | 'auto'
  /** What this section's value labels showed — the figure says it once, under every section. */
  onLayout?: (layout: BarLabelLayout) => void
}) {
  const sorted = useMemo(() => {
    // Build lookup from barData
    const barMap = new Map(barData.map(d => [d.label, d]))

    // Order bars by unified responseLabels
    const ordered: (BarDatum & { displayValue: number | null })[] = []
    // A category nobody chose is a real 0 — but a variable NOBODY ANSWERED has
    // no share at all (#1412): its bars carry `value: null` and draw nothing.
    // The count stays a real 0.
    const shown = (d: BarDatum) => display === 'count' ? (d.count ?? 0) : (d.value == null ? null : (d.percentage ?? d.value))
    for (const label of responseLabels) {
      const d = barMap.get(label)
      if (d) ordered.push({ ...d, displayValue: shown(d) })
    }
    // Append any bars not in responseLabels (edge case)
    for (const d of barData) {
      if (!responseLabels.includes(d.label)) {
        ordered.push({ ...d, displayValue: shown(d) })
      }
    }
    return ordered
  }, [barData, display, responseLabels])

  const colors = useChartColors()
  const formatValue = frequencyFormat(display)

  // Container measurement for data-width mode
  const containerRef = useRef<HTMLDivElement>(null)
  const [containerWidth, setContainerWidth] = useState<number>(0)
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const ro = new ResizeObserver(entries => {
      for (const entry of entries) setContainerWidth(entry.contentRect.width)
    })
    ro.observe(el)
    setContainerWidth(el.clientWidth)
    return () => ro.disconnect()
  }, [])

  const overrideWidth = computeYAxisWidth(containerWidth, fmt.dataWidth)

  const yAxisWidth = useMemo(() => {
    if (overrideWidth != null) return overrideWidth
    if (sorted.length === 0) return 120
    const longest = Math.max(...sorted.map(d => d.label.length))
    return nameColumnWidth(longest, containerWidth, { min: 100, max: 200 }) // #1924: a share of the chart, names wrap
  }, [sorted, overrideWidth, containerWidth])

  const maxCharsPerLine = useMemo(() => {
    const charWidth = (fmt.labelFontSize - 1) * 0.6
    return Math.max(10, Math.floor((yAxisWidth - 8) / charWidth))
  }, [yAxisWidth, fmt.labelFontSize])

  const rowHeight = Math.max(32, Math.max(...sorted.map(d => wrapLabel(d.label, maxCharsPerLine).length)) * (fmt.labelFontSize + 3) + 8)
  const chartHeight = Math.max(180, sorted.length * rowHeight)
  const n = metric.results[0]?.valid_n
  const showN = showVariableN === 'all' ||
    (showVariableN === 'differing' && n != null && n !== chartN)
  // #1330 (D54): a variable group's pooled frequency counts ANSWERS, several per
  // record — say so from the payload's `record_count` (absent before 1.5.9).
  const recordCount = (metric.results[0]?.result_data as { record_count?: unknown } | undefined)
    ?.record_count
  const nText = n != null && metric.input_source_type === 'dataset_domain'
    && typeof recordCount === 'number'
    ? pooledNLabel(n, recordCount)
    : n
  // #1412 — nobody answered: say so beside the name, in text (the PNG and a
  // reader both get it), rather than drawing a 0% per option. An undeclared
  // variable has no options at all then, and used to VANISH from the chart.
  const undef = metric.results[0] != null && frequencyUndefined(metric.results[0])
  const undefinedNote = undef && (display === 'percentage' || sorted.length === 0)
    ? `${NO_VALUE} ${undefinedTooltip(frequencyUndefinedReason(metric.results[0]))}`
    : null

  if (sorted.length === 0 && !undefinedNote) return null

  return (
    <div className="mb-4" ref={containerRef}>
      <div className="flex items-baseline gap-2 mb-1 px-1">
        <span className="text-sm font-medium truncate" title={fullLabel} style={{ color: colors.textDark }}>
          {sectionLabel}
        </span>
        {showN && n != null && (
          <span className="text-xs" style={{ color: colors.textMuted }}>
            (n={nText})
          </span>
        )}
        {undefinedNote && (
          <span data-undefined-statistic="" className="text-xs" style={{ color: colors.textMuted }}>
            {undefinedNote}
          </span>
        )}
      </div>
      {sorted.length > 0 && (
      <ResponsiveContainer width="100%" height={chartHeight}>
        <BarChart
          layout="vertical"
          data={sorted}
          margin={{ top: 2, right: frequencyRightMargin(fmt, sorted.map(d => d.displayValue), formatValue), bottom: 2, left: 0 }}
        >
          <CartesianGrid stroke={colors.grid} horizontal={false} />
          <XAxis
            type="number"
            tick={{ fontSize: fmt.axisFontSize - 1, fill: colors.text }}
            axisLine={{ stroke: colors.axis }}
            tickLine={{ stroke: colors.axis }}
            domain={display === 'percentage' ? [0, 100] : undefined}
            tickFormatter={display === 'percentage' ? (v: number) => `${v}%` : undefined}
          />
          <YAxis
            type="category"
            interval={0} // #1734: name every category; rows are sized to their labels
            dataKey="label"
            width={yAxisWidth}
            tick={(props: Record<string, unknown>) => {
              const { x, y, payload } = props as { x: number; y: number; payload: { value: string } }
              const label = payload.value as string
              const lines = wrapLabel(label, maxCharsPerLine)
              const lineHeight = (fmt.labelFontSize - 1) + 2
              const startY = y - ((lines.length - 1) * lineHeight) / 2
              return (
                <g>
                  <title>{label}</title>
                  {lines.map((line, i) => (
                    <text
                      key={i}
                      x={x}
                      y={startY + i * lineHeight}
                      textAnchor="end"
                      fill={colors.text}
                      style={{ fontSize: fmt.labelFontSize - 1 }}
                      dominantBaseline="central"
                    >
                      {line}
                    </text>
                  ))}
                </g>
              )
            }}
            axisLine={{ stroke: colors.axis }}
            tickLine={false}
          />
          <Tooltip content={<CustomTooltip />} />
          <Bar
            dataKey="displayValue"
            radius={[0, 2, 2, 0]}
            barSize={fmt.barSize - 4}
            isAnimationActive={isAnimationActive}
          >
            {sorted.map(entry => (
              <Cell
                key={entry.label}
                fill={answerFill(responseColors, entry.label)}
              />
            ))}
          </Bar>
          {/* Every value label of the section at once (Phase 3 step 3). #1412: a bar with no
              share draws no bar and no label — the header says why. */}
          <BarLabelLayer
            bars="horizontal"
            categories={sorted.map(d => d.label)}
            series={[sorted.map(d => d.displayValue)]}
            barSize={fmt.barSize - 4}
            mode={labelMode(fmt)}
            fontSize={fmt.dataLabelFontSize}
            fontWeight={500}
            color={colors.text}
            insideFill={(_, i) => answerFill(responseColors, sorted[i].label)}
            format={formatValue}
            onLayout={onLayout}
          />
        </BarChart>
      </ResponsiveContainer>
      )}
    </div>
  )
}

/** Where a frequency chart's value labels go. */
function labelMode(fmt: ChartFormatting): 'outside' | 'inside' | 'none' {
  return fmt.dataLabels === 'none' ? 'none' : fmt.dataLabels === 'inside' ? 'inside' : 'outside'
}

/** A frequency bar's value: a percentage to `DISPLAY_PRECISION`, a count whole. */
function frequencyFormat(display: 'count' | 'percentage'): (v: number) => string {
  return display === 'percentage' ? (v => `${v.toFixed(DISPLAY_PRECISION)}%`) : (v => v.toFixed(0))
}

/** The right margin for a section's labels (the 70 px it always had with labels, 30 without, or more). */
function frequencyRightMargin(fmt: ChartFormatting, values: readonly (number | null | undefined)[], format: (v: number) => string): number {
  const mode = labelMode(fmt)
  if (mode !== 'outside') return mode === 'none' ? 30 : 70
  return horizontalLabelMargin(values.flatMap(v => (v == null ? [] : [{ value: format(v) }])), fmt.dataLabelFontSize, 500, 70)
}

function GroupedSingleFrequencyChart({
  section,
  groupValues,
  groupFills,
  groupTextColors,
  display,
  showVariableN,
  chartN,
  fmt,
  responseLabels: responseLabelsFromParent,
  isAnimationActive,
  onLayout,
}: {
  section: GroupedFrequencySection
  groupValues: string[]
  groupFills: Record<string, SeriesFill>
  groupTextColors: Record<string, string>
  display: 'count' | 'percentage'
  showVariableN: VariableNMode
  chartN?: number
  fmt: ChartFormatting
  responseLabels: string[]
  isAnimationActive: boolean | 'auto'
  /** What this section's value labels showed — the figure says it once, under every section. */
  onLayout?: (layout: BarLabelLayout) => void
}) {
  const chartData = useMemo(() => {
    if (responseLabelsFromParent.length === 0) return []

    const labels = responseLabelsFromParent

    return labels.map(label => {
      const entry: ChartDataRow = { label }
      for (const gv of groupValues) {
        const group = section.groups.find(g => g.groupValue === gv)
        const bar = group?.bars.find(b => b.label === label)
        // #1412 — three cases, and only the last is a number: a group with no
        // result for this variable (absent) and a group nobody answered (0/0)
        // draw NOTHING; a group with answers that chose none of this option is
        // a real 0. Never `?? 0` across all three.
        const absent = !group || (group.bars.length === 0 && !group.undefinedStatistic)
        const pct = absent || group.undefinedStatistic ? null : (bar?.percentage ?? 0)
        const count = absent ? null : (bar?.count ?? 0)
        entry[gv] = display === 'count' ? count : pct
        entry[`_count_${gv}`] = count
        entry[`_pct_${gv}`] = pct
        entry[`_n_${gv}`] = bar?.n ?? 0
      }
      return entry
    })
  }, [section, groupValues, display, responseLabelsFromParent])

  // #1412 — the groups nobody answered, said once in text beside the name.
  const undefinedNote = display === 'percentage'
    ? undefinedGroupsNote(section.groups
      .filter(g => g.undefinedStatistic && groupValues.includes(g.groupValue))
      .map(g => ({ group: g.groupValue, reason: g.undefinedReason })))
    : null

  const colors = useChartColors()
  // Each section is its own <svg>, so each carries the patterns its bars use.
  const fillList = useMemo(() => groupValues.map(gv => groupFills[gv]), [groupValues, groupFills])
  const pat = usePatternPaint(fillList)
  // The value labels, laid out by `BarLabelLayer` (Phase 3 step 3, 2026-12-08c).
  const formatValue = frequencyFormat(display)
  const series = useMemo(
    () => groupValues.map(gv => chartData.map(r => r[gv] as number | null | undefined)),
    [groupValues, chartData],
  )

  // Container measurement for data-width mode
  const containerRef = useRef<HTMLDivElement>(null)
  const [containerWidth, setContainerWidth] = useState<number>(0)
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const ro = new ResizeObserver(entries => {
      for (const entry of entries) setContainerWidth(entry.contentRect.width)
    })
    ro.observe(el)
    setContainerWidth(el.clientWidth)
    return () => ro.disconnect()
  }, [])

  const overrideWidth = computeYAxisWidth(containerWidth, fmt.dataWidth)

  const yAxisWidth = useMemo(() => {
    if (overrideWidth != null) return overrideWidth
    if (chartData.length === 0) return 120
    const longest = Math.max(...chartData.map(d => (d.label as string).length))
    return nameColumnWidth(longest, containerWidth, { min: 100, max: 200 }) // #1924: a share of the chart, names wrap
  }, [chartData, overrideWidth, containerWidth])

  const maxCharsPerLine = useMemo(() => {
    const charWidth = (fmt.labelFontSize - 1) * 0.6
    return Math.max(10, Math.floor((yAxisWidth - 8) / charWidth))
  }, [yAxisWidth, fmt.labelFontSize])

  const barSize = Math.max(12, fmt.barSize - 8)
  const rowHeight = Math.max(groupedBandHeight(groupValues.length, barSize), Math.max(...chartData.map(d => wrapLabel(d.label as string, maxCharsPerLine).length)) * (fmt.labelFontSize + 3) + 8)
  // Every row its full band: the chart's 2 + 2 px margins and its x axis come on top
  // (`groupedBandHeight` — without them recharts squeezed the bars of a long section).
  const chartHeight = Math.max(180, chartData.length * rowHeight + 4 + X_AXIS_HEIGHT)

  // Show per-group n in header
  const groupNs = groupValues.map(gv => {
    const group = section.groups.find(g => g.groupValue === gv)
    return group?.bars[0]?.n
  })
  const showN = showVariableN === 'all' ||
    (showVariableN === 'differing' && groupNs.some(n => n != null && n !== chartN))

  if (chartData.length === 0) return null

  return (
    <div className="mb-4" ref={containerRef}>
      <div className="flex items-baseline gap-2 mb-1 px-1">
        <span className="text-sm font-medium truncate" title={section.metricFullLabel ?? section.metricName} style={{ color: colors.textDark }}>
          {section.metricName}
        </span>
        {showN && (
          <span className="text-xs" style={{ color: colors.textMuted }}>
            ({groupValues.map((gv, i) => (
              <span key={gv}>
                {i > 0 && ', '}
                <span style={{ color: groupTextColors[gv] }}>{gv}</span>: n={groupNs[i] ?? 0}
              </span>
            ))})
          </span>
        )}
        {undefinedNote && (
          <span data-undefined-statistic="" className="text-xs" style={{ color: colors.textMuted }}>
            {undefinedNote}
          </span>
        )}
      </div>
      <ResponsiveContainer width="100%" height={chartHeight}>
        <BarChart
          layout="vertical"
          data={chartData}
          margin={{ top: 2, right: frequencyRightMargin(fmt, series.flat(), formatValue), bottom: 2, left: 0 }}
        >
          {pat.defs}
          <CartesianGrid stroke={colors.grid} horizontal={false} />
          <XAxis
            type="number"
            tick={{ fontSize: fmt.axisFontSize - 1, fill: colors.text }}
            axisLine={{ stroke: colors.axis }}
            tickLine={{ stroke: colors.axis }}
            domain={display === 'percentage' ? [0, 100] : undefined}
            tickFormatter={display === 'percentage' ? (v: number) => `${v}%` : undefined}
          />
          <YAxis
            type="category"
            interval={0} // #1734: name every category; rows are sized to their labels
            dataKey="label"
            width={yAxisWidth}
            tick={(props: Record<string, unknown>) => {
              const { x, y, payload } = props as { x: number; y: number; payload: { value: string } }
              const label = payload.value as string
              const lines = wrapLabel(label, maxCharsPerLine)
              const lineHeight = (fmt.labelFontSize - 1) + 2
              const startY = y - ((lines.length - 1) * lineHeight) / 2
              return (
                <g>
                  <title>{label}</title>
                  {lines.map((line, i) => (
                    <text
                      key={i}
                      x={x}
                      y={startY + i * lineHeight}
                      textAnchor="end"
                      fill={colors.text}
                      style={{ fontSize: fmt.labelFontSize - 1 }}
                      dominantBaseline="central"
                    >
                      {line}
                    </text>
                  ))}
                </g>
              )
            }}
            axisLine={{ stroke: colors.axis }}
            tickLine={false}
          />
          <Tooltip content={<GroupedTooltip />} />
          {groupValues.map(gv => (
            <Bar
              key={gv}
              dataKey={gv}
              fill={pat.paint(groupFills[gv])}
              {...outlineProps(groupFills[gv])}
              radius={[0, 2, 2, 0]}
              barSize={barSize}
              isAnimationActive={isAnimationActive}
            />
          ))}
          {/* Every value label of the section at once (Phase 3 step 3). */}
          <BarLabelLayer
            bars="horizontal"
            categories={chartData.map(d => String(d.label))}
            series={series}
            barSize={barSize}
            mode={labelMode(fmt)}
            fontSize={fmt.dataLabelFontSize}
            fontWeight={500}
            color={colors.text}
            insideFill={s => fillList[s]}
            format={formatValue}
            onLayout={onLayout}
          />
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
}

export default function FrequencyBarChart({
  metrics,
  display = 'percentage',
  sortOrder = 'none',
  showVariableN = 'off',
  chartN,
  formatting: fmtProp,
  hiddenLabels,
  categoryOrder,
  labelMap,
  hiddenGroupValues,
  isAnimationActive = 'auto',
}: FrequencyBarChartProps) {
  const fmt = mergeFormatting(fmtProp)

  const isGrouped = useMemo(
    () => isGroupedMetrics(metrics),
    [metrics],
  )

  // Unified label ordering for ungrouped frequency bars
  const unifiedLabels = useMemo(() => {
    if (isGrouped) return []
    const shapeOpts = (hiddenLabels?.length || categoryOrder)
      ? { hiddenLabels, categoryOrder }
      : undefined
    return buildUnifiedLabels(metrics, shapeOpts)
  }, [metrics, hiddenLabels, categoryOrder, isGrouped])

  // Resolve per-response colors from palette + custom overrides.
  // #417: numeric-valued frequency bars render in a single color (distinguished
  // by axis position, not hue) unless the user picked an explicit palette/custom
  // colors — see resolveFrequencyBarColors.
  const responseColors = useMemo(
    () => resolveFrequencyBarColors(unifiedLabels, fmt.colorPalette, fmt.customColors ?? {}),
    [unifiedLabels, fmt.colorPalette, fmt.customColors],
  )

  // Ungrouped sections
  const sections = useMemo(() => {
    if (isGrouped) return []
    const shapeOpts = (hiddenLabels?.length || categoryOrder)
      ? { hiddenLabels, categoryOrder }
      : undefined
    return metrics
      .filter(m => m.results.length > 0)
      .map(m => {
        const fl = metricDisplayLabel(m)
        return {
          metric: m,
          barData: shapeFrequencyBars(m, shapeOpts),
          sectionLabel: labelMap?.get(m.id) ?? fl,
          fullLabel: fl,
        }
      })
  }, [metrics, hiddenLabels, categoryOrder, isGrouped, labelMap])

  // Grouped sections
  const groupValues = useMemo(() => {
    if (!isGrouped) return []
    const all = getGroupValues(metrics)
    const filtered = hiddenGroupValues?.length ? all.filter(gv => !hiddenGroupValues.includes(gv)) : all
    return sortGroupValues(filtered, sortOrder, metrics)
  }, [metrics, isGrouped, hiddenGroupValues, sortOrder])

  // D3 (2026-12-08): each group's colour, and its pattern once the colours run out — or, under
  // the *Patterns* option, from the first group (with colour) or in ink (black and white). Only
  // the grouped arm reads the option; one variable's bars are each named on the axis.
  const chartColors = useChartColors()
  const isDark = chartIsDark(chartColors)
  const groupFills = useMemo(
    () => resolveGroupFills(groupValues, fmt.colorPalette, fmt.patterns, isDark),
    [groupValues, fmt.colorPalette, fmt.patterns, isDark],
  )
  const groupTextColors = useMemo(
    () => groupNameColors(groupValues, fmt.colorPalette, fmt.patterns, isDark, chartColors.text),
    [groupValues, fmt.colorPalette, fmt.patterns, isDark, chartColors.text],
  )

  const groupedSections = useMemo(() => {
    if (!isGrouped) return []
    // #1737: the legend's labels rank by the groups SHOWN, as the section's bars do.
    const shapeOpts = (hiddenLabels?.length || categoryOrder)
      ? { hiddenLabels, categoryOrder, hiddenGroupValues }
      : undefined
    return metrics
      .filter(m => m.results.length > 0)
      .map(m => ({
        section: shapeGroupedFrequencyBars(m, groupValues, shapeOpts, labelMap),
        responseLabels: buildUnifiedLabels([m], shapeOpts),
      }))
  }, [metrics, groupValues, hiddenLabels, categoryOrder, hiddenGroupValues, isGrouped, labelMap])

  // Each section is its own chart with its own label layer; the figure says once, under all of
  // them, how many values it shows (D1's line — in the app and in every export).
  const labels = useSectionLabelLayouts(isGrouped
    ? groupedSections.map(s => String(s.section.metricId))
    : sections.map(s => String(s.metric.id)))

  if (!isGrouped && sections.length === 0) return null
  if (isGrouped && groupedSections.length === 0) return null

  if (isGrouped) {
    return (
      <ChartFigure label={`Grouped frequency bar charts by ${groupValues.join(', ')}`}>
        {/* Shared group legend — it wraps (#1889 (d)) */}
        <GroupLegend
          align="start"
          className="px-1 mb-3 text-xs"
          items={groupValues.map(gv => ({ key: gv, swatch: <FillSwatch fill={groupFills[gv]} size={swatchSize(fmt.patterns, 12)} />, label: gv, textColor: groupTextColors[gv] }))}
        />
        {groupedSections.map(({ section, responseLabels: rl }) => (
          <GroupedSingleFrequencyChart
            key={section.metricId}
            section={section}
            groupValues={groupValues}
            groupFills={groupFills}
            groupTextColors={groupTextColors}
            display={display}
            showVariableN={showVariableN}
            chartN={chartN}
            fmt={fmt}
            responseLabels={rl}
            isAnimationActive={isAnimationActive}
            onLayout={labels.reporters[String(section.metricId)]}
          />
        ))}
        <HiddenValuesNote shown={labels.shown} total={labels.total} />
      </ChartFigure>
    )
  }

  return (
    <ChartFigure label="Frequency bar charts">
      {sections.map(({ metric, barData, sectionLabel, fullLabel }) => (
        <SingleFrequencyChart
          key={metric.id}
          metric={metric}
          barData={barData}
          display={display}
          showVariableN={showVariableN}
          chartN={chartN}
          responseColors={responseColors}
          fmt={fmt}
          sectionLabel={sectionLabel}
          fullLabel={fullLabel}
          responseLabels={unifiedLabels}
          isAnimationActive={isAnimationActive}
          onLayout={labels.reporters[String(metric.id)]}
        />
      ))}
      <HiddenValuesNote shown={labels.shown} total={labels.total} />
    </ChartFigure>
  )
}
