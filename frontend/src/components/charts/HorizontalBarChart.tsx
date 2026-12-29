import { useCallback, useMemo, useRef, useState, useEffect } from 'react'
import {
  ComposedChart,
  Bar,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
  ErrorBar,
  ReferenceLine,
} from 'recharts'
import { DISPLAY_PRECISION, mergeFormatting, computeYAxisWidth, nameColumnWidth, axisBelowZero, wrapLabel, resolveColorPalette, computeLogDomain, formatScalar } from '@/lib/chart-data'
import { ciLabel, ciCaveat } from '@/lib/ci-label'
import { NO_VALUE, undefinedTooltip } from '@/lib/stat-format'
import { useChartColors } from '@/lib/theme-context'
import type { BarDatum, ChartFormatting, VariableNMode, SortOrder } from '@/lib/chart-data'
import { ChartFigure } from './ChartFigure'
import { HiddenValuesNote } from './HiddenValuesNote'
import { horizontalLabelMargin, sameBarLabelLayout, type BarLabelLayout } from '@/lib/bar-label-layout'
import { BarLabelLayer } from './BarLabelLayer'
import { ReferenceLabelLayer } from './ReferenceLabelLayer'
import { referenceLabelRowsHeight } from '@/lib/reference-label-layout'

interface HorizontalBarChartProps {
  data: BarDatum[]
  sortOrder?: SortOrder
  showPercentage?: boolean
  fixedDimensions?: { width: number; height: number }
  /** Whether bars and whiskers grow in. A Canvas embed is photographed, so it says no (#2082). */
  isAnimationActive?: boolean | 'auto'
  showVariableN?: VariableNMode
  chartN?: number
  showCI?: boolean
  formatting?: Partial<ChartFormatting>
  metricType?: string
  lineOverlay?: boolean
  axisTransform?: 'linear' | 'log'
}

function CustomTooltip({ active, payload, isLog }: { active?: boolean; payload?: { payload: BarDatum & { _ciLower?: number; _ciUpper?: number } }[]; isLog?: boolean }) {
  if (!active || !payload?.length) return null
  const d = payload[0].payload as BarDatum & { _ciLower?: number; _ciUpper?: number }
  return (
    <div className="bg-mm-surface border rounded shadow-xs px-3 py-2 text-xs">
      <div className="font-medium mb-1 text-mm-text">{d.label}</div>
      {/* #1363: an undefined statistic says so, in the server's words when it sent them. */}
      {d.value == null && <div className="text-mm-text-muted">{NO_VALUE} {undefinedTooltip(d.undefinedReason)}</div>}
      {d.percentage != null && <div>Percentage: {d.percentage.toFixed(DISPLAY_PRECISION)}%</div>}
      {d.count != null && <div>Count: {d.count}</div>}
      {isLog && d.value != null && d.value > 0 && (
        <div className="text-mm-text-muted">log₁₀ = {Math.log10(d.value).toFixed(2)}</div>
      )}
      {d._ciLower != null && d._ciUpper != null && (
        <div className="text-mm-text-muted" title={ciCaveat(d.ciMethod)}>
          {ciLabel(d.ciMethod)}: [{d._ciLower.toFixed(DISPLAY_PRECISION)}, {d._ciUpper.toFixed(DISPLAY_PRECISION)}]
        </div>
      )}
      {d.n != null && <div className="text-mm-text-muted">n = {d.n}</div>}
    </div>
  )
}

export default function HorizontalBarChart({
  data,
  sortOrder: _sortOrder = 'desc',
  fixedDimensions,
  isAnimationActive = true,
  showVariableN = 'off',
  chartN,
  showCI = false,
  formatting: fmtProp,
  metricType,
  lineOverlay = false,
  axisTransform = 'linear',
}: HorizontalBarChartProps) {
  const fmt = mergeFormatting(fmtProp)
  const colors = useChartColors()
  const fallbackPalette = useMemo(() => resolveColorPalette(fmt.colorPalette), [fmt.colorPalette])
  const suffix = metricType === 'mean' || metricType === 'domain_aggregate' ? '' : '%'
  const sorted = useMemo(() => {
    // Variable ordering is handled upstream by orderedMetrics; just add CI error range
    return data.map(d => {
      const hasCI = showCI && d.value != null && d.ciLower != null && d.ciUpper != null
      return {
        ...d,
        _ciLower: d.ciLower,
        _ciUpper: d.ciUpper,
        errorRange: hasCI ? [d.value! - d.ciLower!, d.ciUpper! - d.value!] : undefined,
      }
    })
  }, [data, showCI])

  // Log scale: filter non-positive values and compute domain. #1363: an
  // UNDEFINED row stays (it draws nothing either way) and is not counted as a
  // value "≤ 0" — it has no value.
  const isLog = axisTransform === 'log'
  const logFiltered = useMemo(() => {
    if (!isLog) return sorted
    return sorted.filter(d => d.value == null || d.value > 0)
  }, [sorted, isLog])
  const logExcludedCount = isLog ? sorted.length - logFiltered.length : 0
  const logDomain = useMemo(() => {
    if (!isLog) return null
    return computeLogDomain(logFiltered.flatMap(d => (d.value == null ? [] : [d.value])))
  }, [isLog, logFiltered])

  const chartData = isLog ? logFiltered : sorted
  // A bar's colour — one source for the bar and the label inside it (#1942).
  const barFill = (i: number): string => chartData[i]?.color || fallbackPalette[i % fallbackPalette.length]

  // Container measurement for data-width mode
  const containerRef = useRef<HTMLElement>(null)
  const [containerWidth, setContainerWidth] = useState<number>(0)
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    let rafId: number | null = null
    const ro = new ResizeObserver(entries => {
      if (rafId) cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(() => {
        for (const entry of entries) setContainerWidth(entry.contentRect.width)
      })
    })
    ro.observe(el)
    setContainerWidth(el.clientWidth)
    return () => {
      if (rafId) cancelAnimationFrame(rafId)
      ro.disconnect()
    }
  }, [])

  const overrideWidth = computeYAxisWidth(containerWidth, fmt.dataWidth)

  const yAxisWidth = useMemo(() => {
    if (overrideWidth != null) return overrideWidth
    if (chartData.length === 0) return 120
    const longest = Math.max(...chartData.map(d => d.label.length))
    return nameColumnWidth(longest, containerWidth, { min: 120, max: 350 }) // #1924: a share of the chart, names wrap
  }, [chartData, overrideWidth, containerWidth])

  // Max characters per line for label wrapping (approximate: 1 char ≈ 0.6 * fontSize)
  const maxCharsPerLine = useMemo(() => {
    const charWidth = fmt.labelFontSize * 0.6
    return Math.max(10, Math.floor((yAxisWidth - 8) / charWidth))
  }, [yAxisWidth, fmt.labelFontSize])

  // Compute XAxis domain, accounting for CI upper bounds and explicit axis range
  const xDomainMin = isLog && logDomain ? logDomain[0] : fmt.xAxisMin
  const xDomainMax = useMemo(() => {
    if (isLog && logDomain) return logDomain[1]
    if (fmt.xAxisMax != null) return fmt.xAxisMax
    if (!showCI) return undefined  // let recharts auto-compute
    let max = 0
    for (const d of chartData) {
      if (d.value != null && d.value > max) max = d.value
      if (d._ciUpper != null && d._ciUpper > max) max = d._ciUpper
    }
    return max > 0 ? Math.ceil(max * 1.05) : undefined  // 5% padding
  }, [chartData, showCI, fmt.xAxisMax, isLog, logDomain])
  // #1914: a FIXED axis (intervals shown, or a researcher's Max) over a value below zero gets round
  // ends and round ticks through 0; with neither, recharts' own automatic axis already does.
  const belowZero = useMemo(() => (isLog || xDomainMax == null ? null : axisBelowZero(
    chartData.flatMap(d => [d.value, showCI ? d._ciLower : null]),
    xDomainMax,
    { min: fmt.xAxisMin, max: fmt.xAxisMax },
  )), [isLog, xDomainMax, chartData, showCI, fmt.xAxisMin, fmt.xAxisMax])

  // Row height increases when labels wrap to multiple lines
  const rowHeight = Math.max(36, Math.max(...chartData.map(d => wrapLabel(d.label, maxCharsPerLine).length)) * (fmt.labelFontSize + 4) + 8)
  // #1931: a reference line's value stands above the plot, on its line, in a row of its own
  // (`ReferenceLabelLayer`) — recharts drew it above the line's end into a 4-px margin, so the
  // whole number fell outside the chart. The chart grows by the row; the plot keeps its height.
  const topMargin = fmt.referenceLine != null ? Math.max(4, Math.ceil(referenceLabelRowsHeight(fmt.dataLabelFontSize, 1))) : 4
  const chartHeight = Math.max(300, chartData.length * rowHeight) + (topMargin - 4)

  // ── The value labels and their `(n=…)`, laid out by `BarLabelLayer` (Phase 3 step 3, 2026-12-08c) ──
  // A label outside starts past its CI whisker (the old renderer put it 4 px past the bar, and the
  // whisker ran through it); a label inside that does not fit is hidden and counted, where
  // `width > 40` hid it silently. The `(n=…)` rides after its value as one run.
  const labelMode = fmt.dataLabels === 'none' ? 'none' : fmt.dataLabels === 'inside' ? 'inside' : 'outside'
  const formatValue = (v: number) => `${formatScalar(v)}${suffix}`
  const nNotes = chartData.map(entry =>
    showVariableN !== 'off' && entry.n != null && !(showVariableN === 'differing' && entry.n === chartN) ? `(n=${entry.n})` : null)
  const [labelLayout, setLabelLayout] = useState<BarLabelLayout | null>(null)
  const onLabelLayout = useCallback((next: BarLabelLayout) => {
    setLabelLayout(prev => (sameBarLabelLayout(prev, next) ? prev : next))
  }, [])
  // Room on the right for the widest run outside (never less than the margin it always had).
  const rightMargin = horizontalLabelMargin(
    chartData.flatMap((d, i) => (d.value == null ? [] : [{
      value: labelMode === 'outside' ? formatValue(d.value) : '',
      note: nNotes[i],
    }])),
    fmt.dataLabelFontSize, 500, labelMode === 'none' ? 40 : 70,
  )

  if (chartData.length === 0) return null

  const barChart = (
    <ComposedChart
      layout="vertical"
      data={chartData}
      margin={{ top: topMargin, right: rightMargin, bottom: 4, left: 0 }}
      // #1734: never shorter than the rows need. Every label is drawn now
      // (`interval={0}`), so a caller's fixed height below the row rule — the
      // chart export's 36 px a bar — would overlap labels that wrap.
      {...(fixedDimensions ? { width: fixedDimensions.width, height: Math.max(fixedDimensions.height, chartHeight) } : {})}
    >
      <CartesianGrid stroke={colors.grid} horizontal={false} />
      <XAxis
        type="number"
        tick={{ fontSize: fmt.axisFontSize, fill: colors.text }}
        axisLine={{ stroke: colors.axis }}
        tickLine={{ stroke: colors.axis }}
        tickFormatter={(v: number) => `${v}${suffix}`}
        domain={belowZero ? belowZero.domain : xDomainMax != null || xDomainMin != null ? [xDomainMin ?? 0, xDomainMax ?? 'auto'] : undefined}
        ticks={belowZero?.ticks}
        {...(isLog && logDomain ? { scale: 'log', allowDataOverflow: true } : {})}
      />
      <YAxis
        type="category"
        // #1734: every category named — recharts' default thins labels it thinks
        // collide, and the rows are already sized to their labels.
        interval={0}
        dataKey="label"
        width={yAxisWidth}
        tick={(props: Record<string, unknown>) => {
          const { x, y, payload } = props as { x: number; y: number; payload: { value: string } }
          const label = payload.value
          const row = chartData.find(d => d.label === label)
          const fullLabel = row?.fullLabel || label
          const lines = wrapLabel(label, maxCharsPerLine)
          const lineHeight = fmt.labelFontSize + 2
          const startY = y - ((lines.length - 1) * lineHeight) / 2
          // #1363: an undefined statistic draws no bar, and recharts draws no
          // label for a bar it did not draw (bar-row-label.ts) — so the row
          // marks itself here, where a zero-length bar would begin.
          const isUndefined = row != null && row.value == null
          return (
            <g>
              <title>{isUndefined ? `${fullLabel}: ${undefinedTooltip(row.undefinedReason)}` : fullLabel}</title>
              {isUndefined && (
                <text
                  data-undefined-statistic=""
                  x={x + 12}
                  y={y}
                  textAnchor="start"
                  fill={colors.textMuted}
                  style={{ fontSize: fmt.dataLabelFontSize }}
                  dominantBaseline="central"
                >
                  {NO_VALUE}
                </text>
              )}
              {lines.map((line, i) => (
                <text
                  key={i}
                  x={x}
                  y={startY + i * lineHeight}
                  textAnchor="end"
                  fill={colors.text}
                  style={{ fontSize: fmt.labelFontSize }}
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
      <Tooltip content={<CustomTooltip isLog={isLog} />} />
      {fmt.referenceLine != null && (
        <ReferenceLine
          x={fmt.referenceLine}
          stroke={colors.reference}
          strokeDasharray="4 3"
          strokeWidth={1.5}
        />
      )}
      <Bar
        dataKey="value"
        radius={[0, 2, 2, 0]}
        barSize={fmt.barSize}
        isAnimationActive={isAnimationActive}
      >
        {chartData.map((entry, i) => (
          <Cell
            key={entry.label}
            fill={barFill(i)}
          />
        ))}
        {showCI && (
          <ErrorBar
            dataKey="errorRange"
            direction="x"
            width={3}
            stroke={colors.reference}
            strokeWidth={1.5}
            isAnimationActive={isAnimationActive !== false}
          />
        )}
      </Bar>
      {lineOverlay && (
        <Line
          dataKey="value"
          type="linear"
          stroke={colors.lineOverlay}
          strokeWidth={1.5}
          dot={false}
          isAnimationActive={false}
        />
      )}
      {/* Every value label and its `(n=…)` at once, past the bar's whisker (Phase 3 step 3).
          Reads its rows from `chartData` by position — never recharts' label `index` (#1314). */}
      <BarLabelLayer
        bars="horizontal"
        categories={chartData.map(d => d.label)}
        series={[chartData.map(d => d.value)]}
        barSize={fmt.barSize}
        mode={labelMode}
        fontSize={fmt.dataLabelFontSize}
        fontWeight={500}
        color={colors.text}
        insideFill={(_, i) => barFill(i)}
        format={formatValue}
        whiskers={[chartData.map(d => (d.errorRange && d.value != null ? [d.value - d.errorRange[0], d.value + d.errorRange[1]] as const : null))]}
        notes={[nNotes]}
        noteColor={colors.textMuted}
        onLayout={onLabelLayout}
      />
      {fmt.referenceLine != null && (
        <ReferenceLabelLayer lines={[{ x: fmt.referenceLine, text: String(fmt.referenceLine) }]} fontSize={fmt.dataLabelFontSize} fill={colors.textMuted} />
      )}
    </ComposedChart>
  )

  return (
    <ChartFigure ref={containerRef} label="Horizontal bar chart" count={chartData.length} countNoun="bars">
      {isLog && logExcludedCount > 0 && (
        <div className="text-xs text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded px-2 py-1 mb-2">
          {logExcludedCount} value{logExcludedCount > 1 ? 's' : ''} ≤ 0 excluded from log scale
        </div>
      )}
      {fixedDimensions ? barChart : (
        <ResponsiveContainer width="100%" height={chartHeight}>
          {barChart}
        </ResponsiveContainer>
      )}
      {labelLayout && <HiddenValuesNote shown={labelLayout.shown} total={labelLayout.total} />}
      {isLog && (
        <div className="text-[11px] text-mm-text-faint mt-1 text-right">Log scale</div>
      )}
    </ChartFigure>
  )
}
