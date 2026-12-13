import { useCallback, useMemo, useRef, useState, useEffect } from 'react'
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ReferenceLine,
  ResponsiveContainer,
} from 'recharts'
import { DISPLAY_PRECISION, mergeFormatting, computeYAxisWidth, nameColumnWidth, wrapLabel, chartIsDark } from '@/lib/chart-data'
import type { ChartColorPalette } from '@/lib/chart-data'
import { insideLabelPaint, outlineProps, resolveSegmentFills, swatchSize, type SeriesFill } from '@/lib/chart-fills'
import { useChartColors } from '@/lib/theme-context'
import { FillSwatch } from './ChartPatterns'
import { usePatternPaint } from './usePatternPaint'
import { NO_VALUE, undefinedTooltip } from '@/lib/stat-format'
import type { StackedBarData, DivergingStackedBarData, ChartFormatting, VariableNMode, SortOrder } from '@/lib/chart-data'
import type { RechartsTooltipProps, RechartsPayloadEntry, ChartDataRow } from '@/lib/chart-types'
import { sameBarLabelLayout, type BarLabelLayout } from '@/lib/bar-label-layout'
import { ChartFigure } from './ChartFigure'
import { HiddenValuesNote } from './HiddenValuesNote'
import { StackedBarLabelLayer } from './StackedBarLabelLayer'

interface StackedHorizontalBarChartProps {
  data: StackedBarData
  mode: '100%' | 'count'
  sortOrder?: SortOrder
  showVariableN?: VariableNMode
  chartN?: number
  formatting?: Partial<ChartFormatting>
  divergingData?: DivergingStackedBarData | null
}

function CustomTooltip({ active, payload, label }: RechartsTooltipProps) {
  if (!active || !payload?.length) return null
  // Hide tooltip for separator rows
  if (payload[0]?.payload._metricId === -1) return null
  return (
    <div className="bg-mm-surface border rounded shadow-xs px-3 py-2 text-xs max-w-xs">
      <div className="font-medium mb-1 text-mm-text">{label}</div>
      {payload.map((entry: RechartsPayloadEntry) => (
        <div key={entry.name} className="flex items-center gap-1.5">
          <span
            className="w-2 h-2 rounded-sm flex-shrink-0"
            style={{ backgroundColor: entry.fill }}
          />
          <span className="text-mm-text-secondary">{entry.name}:</span>
          <span className="font-medium">
            {(entry.payload[`_count_${entry.name}`] as number) ?? entry.value}
            {entry.payload[`_pct_${entry.name}`] != null && (
              <span className="text-mm-text-faint ml-1">
                ({(entry.payload[`_pct_${entry.name}`] as number).toFixed(DISPLAY_PRECISION)}%)
              </span>
            )}
          </span>
        </div>
      ))}
      {payload[0]?.payload._totalN != null && (
        <div className="text-mm-text-faint mt-1 pt-1 border-t">n = {payload[0].payload._totalN as number}</div>
      )}
    </div>
  )
}

export function DivergingTooltip({ active, payload, label, order }: RechartsTooltipProps & { order?: readonly string[] }) {
  if (!active || !payload?.length) return null
  if (payload[0]?.payload._metricId === -1) return null
  const row = payload[0]?.payload
  if (!row) return null
  // Collect all unique labels from the rendered payload (dedupe center halves)
  const seenLabels = new Set<string>()
  let items: { label: string; pct: number | null; count: number; fill: string }[] = []
  for (const entry of payload) {
    // Strip _left/_right suffix for center label deduplication
    let displayName = entry.name as string
    if (displayName.endsWith('_left') || displayName.endsWith('_right')) {
      displayName = displayName.replace(/_left$|_right$/, '')
    }
    if (seenLabels.has(displayName)) continue
    seenLabels.add(displayName)
    const pct = row[`_pct_${displayName}`] as number | null | undefined
    items.push({
      label: displayName,
      // #1412: `null` is an undefined share (nobody answered) — never 0.0%.
      pct: pct === null ? null : (pct ?? Math.abs(Number(entry.value) || 0)),
      count: (row[`_count_${displayName}`] as number) ?? 0,
      fill: entry.fill ?? '',
    })
  }
  // The answers in the scale's order. The payload follows the STACKING order, which runs
  // outwards from 0 on each side (the middle answer first), not along the scale.
  if (order) {
    const rank = (l: string) => { const i = order.indexOf(l); return i < 0 ? order.length : i }
    items = [...items].sort((a, b) => rank(a.label) - rank(b.label))
  }
  return (
    <div className="bg-mm-surface border rounded shadow-xs px-3 py-2 text-xs max-w-xs">
      <div className="font-medium mb-1 text-mm-text">{label}</div>
      {items.map(item => (
        <div key={item.label} className="flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-sm flex-shrink-0" style={{ backgroundColor: item.fill }} />
          <span className="text-mm-text-secondary">{item.label}:</span>
          <span className="font-medium">
            {item.count}
            <span className="text-mm-text-faint ml-1">({item.pct == null ? NO_VALUE : `${item.pct.toFixed(DISPLAY_PRECISION)}%`})</span>
          </span>
        </div>
      ))}
      {row._totalN != null && (
        <div className="text-mm-text-faint mt-1 pt-1 border-t">n = {row._totalN as number}</div>
      )}
    </div>
  )
}

export default function StackedHorizontalBarChart({
  data,
  mode,
  sortOrder: _sortOrder = 'none',
  showVariableN = 'off',
  chartN,
  formatting: fmtProp,
  divergingData,
}: StackedHorizontalBarChartProps) {
  const fmt = mergeFormatting(fmtProp)

  // ── Diverging rendering path ──────────────────────────────────────────
  if (divergingData) {
    return (
      <DivergingRenderer
        data={divergingData}
        showVariableN={showVariableN}
        chartN={chartN}
        fmt={fmt}
      />
    )
  }

  // ── Standard stacked bar rendering ────────────────────────────────────
  return (
    <StandardRenderer
      data={data}
      mode={mode}
      showVariableN={showVariableN}
      chartN={chartN}
      fmt={fmt}
    />
  )
}

/**
 * Each answer's segment fill (`chart-fills.ts::resolveSegmentFills`): its colour — a custom one
 * included — and, under Off, a pattern once the palette comes round again (D3, as a group's bar);
 * under the *Patterns* option a pattern from the first answer, or ink on paper. The `<defs>` go
 * inside the chart's own svg, so an image of it carries its patterns.
 */
function useSegmentPaint(responseLabels: string[], colors: Record<string, string>, fmt: ChartFormatting, theme: ChartColorPalette) {
  const isDark = chartIsDark(theme)
  const fills = useMemo(
    () => resolveSegmentFills(responseLabels, colors, fmt.colorPalette, fmt.patterns, isDark),
    [responseLabels, colors, fmt.colorPalette, fmt.patterns, isDark],
  )
  const fillList = useMemo(() => responseLabels.map(l => fills[l]), [responseLabels, fills])
  const pat = usePatternPaint(fillList)
  return { fills, pat }
}

// ── Standard (non-diverging) renderer ───────────────────────────────────────

function StandardRenderer({
  data,
  mode,
  showVariableN,
  chartN,
  fmt,
}: {
  data: StackedBarData
  mode: '100%' | 'count'
  showVariableN: VariableNMode
  chartN?: number
  fmt: ChartFormatting
}) {
  const { rows, responseLabels, colors } = data
  const chartTheme = useChartColors()
  const isGrouped = useMemo(() => rows.some(r => r.groupLabel), [rows])
  const seg = useSegmentPaint(responseLabels, colors, fmt, chartTheme)

  const chartData = useMemo(() => {
    const processed = rows.map(row => {
      const entry: ChartDataRow = {
        label: row.label,
        _fullLabel: row.fullLabel,
        _metricLabel: row.metricLabel,
        _groupColor: row.groupColor,
        _groupDotColor: row.groupDotColor,
        _totalN: row.totalN,
        _metricId: row.metricId,
        _groupLabel: row.groupLabel,
        _isGroupEnd: row.isGroupEnd,
        // #1412 — read by `StackedYAxisTick` (the `—` mark) in the 100% mode only:
        // in count mode the empty stack is a real count of 0.
        _undefinedStatistic: mode === '100%' && row.undefinedStatistic === true,
        _undefinedReason: row.undefinedReason,
      }
      for (const seg of row.segments) {
        entry[seg.label] = mode === '100%' ? seg.percentage : seg.count
        entry[`_count_${seg.label}`] = seg.count
        entry[`_pct_${seg.label}`] = seg.percentage
      }
      return entry
    })

    if (isGrouped) {
      const withSeparators: typeof processed = []
      for (let i = 0; i < processed.length; i++) {
        withSeparators.push(processed[i])
        if (processed[i]._isGroupEnd && i < processed.length - 1) {
          const separator: ChartDataRow = {
            label: ` ‎${i}`,
            _totalN: 0,
            _metricId: -1,
          }
          for (const rl of responseLabels) {
            separator[rl] = 0
            separator[`_count_${rl}`] = 0
            separator[`_pct_${rl}`] = 0
          }
          withSeparators.push(separator)
        }
      }
      return withSeparators
    }

    return processed
  }, [rows, mode, responseLabels, isGrouped])

  const containerRef = useRef<HTMLElement>(null)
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
    const longest = Math.max(...chartData.map((d) => ((d._metricLabel || d.label) as string).length))
    return nameColumnWidth(longest, containerWidth, { min: 120, max: 350 }) // #1924: a share of the chart, names wrap
  }, [chartData, overrideWidth, containerWidth])

  const maxCharsPerLine = useMemo(() => {
    const charWidth = fmt.labelFontSize * 0.6
    return Math.max(10, Math.floor((yAxisWidth - 8) / charWidth))
  }, [yAxisWidth, fmt.labelFontSize])

  const groupIndicatorHeight = isGrouped ? (fmt.labelFontSize - 1) + 6 : 0
  const rowHeight = Math.max(36, Math.max(...chartData.map((d) => {
    const label = (d._metricLabel || d.label) as string
    return wrapLabel(label, maxCharsPerLine).length
  })) * (fmt.labelFontSize + 4) + 8 + groupIndicatorHeight)
  const chartHeight = Math.max(300, chartData.length * rowHeight)

  // ── The segment labels, laid out by `StackedBarLabelLayer` (Phase 3 step 3, part 2, 2026-12-08d) ──
  // Read from each row by POSITION (#1314: never recharts' label index, which the all-zero
  // separator rows and empty segments shift); the label states the row's own share or count. A
  // segment of no length — an empty answer, a separator row — is not drawn, so it has no label.
  const labelSeries = useMemo(
    () => responseLabels.map(l => chartData.map(r => r[l] as number | null | undefined)),
    [responseLabels, chartData],
  )
  const labelTexts = useMemo(() => responseLabels.map(l => chartData.map(row => {
    if (fmt.dataLabels === 'none') return null
    const val = row[mode === '100%' ? `_pct_${l}` : `_count_${l}`] as number | null | undefined
    if (val == null) return null
    return mode === '100%' ? `${val.toFixed(DISPLAY_PRECISION)}%` : val.toFixed(0)
  })), [responseLabels, chartData, mode, fmt.dataLabels])
  const labelPaint = useMemo(
    () => responseLabels.map(l => insideLabelPaint(seg.fills[l])),
    [responseLabels, seg.fills],
  )
  const [labelLayout, setLabelLayout] = useState<BarLabelLayout | null>(null)
  const onLabelLayout = useCallback((next: BarLabelLayout) => {
    setLabelLayout(prev => (sameBarLabelLayout(prev, next) ? prev : next))
  }, [])

  if (chartData.length === 0 || responseLabels.length === 0) return null

  return (
    <ChartFigure ref={containerRef} label="Stacked horizontal bar chart">
      <ResponsiveContainer width="100%" height={chartHeight}>
        <BarChart
          layout="vertical"
          data={chartData}
          margin={{ top: 4, right: 40, bottom: 4, left: 0 }}
        >
          {seg.pat.defs}
          <CartesianGrid stroke={chartTheme.grid} horizontal={false} />
          <XAxis
            type="number"
            tick={{ fontSize: fmt.axisFontSize, fill: chartTheme.text }}
            axisLine={{ stroke: chartTheme.axis }}
            tickLine={{ stroke: chartTheme.axis }}
            domain={mode === '100%' ? [0, 100] : undefined}
            // #1914: the 100 % axis ends AT 100. A row's shares are rounded, so they can sum to
            // 100.01; recharts widened the axis to it and ended it "100.01" at every width (on a
            // 618-px Canvas, printed on "90"). Held, the 0.01 overflow is clipped — under a pixel.
            allowDataOverflow={mode === '100%'}
            label={
              mode === '100%'
                ? { value: '%', position: 'insideBottomRight', offset: -4, fontSize: fmt.axisFontSize - 1, fill: chartTheme.textMuted }
                : undefined
            }
          />
          <YAxis
            type="category"
            interval={0} // #1734: name every category; rows are sized to their labels
            dataKey="label"
            width={yAxisWidth}
            tick={(props: Record<string, unknown>) => <StackedYAxisTick {...(props as StackedYAxisTickProps)} chartData={chartData} showVariableN={showVariableN} chartN={chartN} fmt={fmt} maxCharsPerLine={maxCharsPerLine} isGrouped={isGrouped} colors={chartTheme} />}
            axisLine={{ stroke: chartTheme.axis }}
            tickLine={false}
          />
          <Tooltip content={<CustomTooltip />} />
          <Legend
            content={() => (
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: '12px', fontSize: fmt.labelFontSize - 1, color: chartTheme.text, paddingTop: 8 }}>
                {responseLabels.map(label => (
                  <span key={label} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <FillSwatch fill={seg.fills[label]} size={swatchSize(fmt.patterns, 10)} />
                    {label}
                  </span>
                ))}
              </div>
            )}
          />
          {responseLabels.map(label => (
            <Bar
              key={label}
              dataKey={label}
              stackId="stack"
              fill={seg.pat.paint(seg.fills[label])}
              {...outlineProps(seg.fills[label])}
              barSize={fmt.barSize}
              isAnimationActive={false}
            />
          ))}
          <StackedBarLabelLayer
            categories={chartData.map(d => String(d.label))}
            series={labelSeries}
            texts={labelTexts}
            barSize={fmt.barSize}
            fontSize={fmt.dataLabelFontSize}
            paint={labelPaint}
            onLayout={onLabelLayout}
          />
        </BarChart>
      </ResponsiveContainer>
      {labelLayout && <HiddenValuesNote shown={labelLayout.shown} total={labelLayout.total} />}
    </ChartFigure>
  )
}

// ── Diverging renderer ──────────────────────────────────────────────────────

function DivergingRenderer({
  data,
  showVariableN,
  chartN,
  fmt,
}: {
  data: DivergingStackedBarData
  showVariableN: VariableNMode
  chartN?: number
  fmt: ChartFormatting
}) {
  const { rows, responseLabels, leftLabels, rightLabels, centerLabel, centerMode, colors, maxExtent, hasMixedScales } = data
  const chartTheme = useChartColors()
  const isGrouped = useMemo(() => rows.some(r => r.groupLabel), [rows])
  const seg = useSegmentPaint(responseLabels, colors, fmt, chartTheme)

  const chartData = useMemo(() => {
    const processed = rows.map(row => {
      const entry: ChartDataRow = {
        label: row.label,
        _fullLabel: row.fullLabel,
        _metricLabel: row.metricLabel,
        _groupColor: row.groupColor,
        _groupDotColor: row.groupDotColor,
        _totalN: row.totalN,
        _metricId: row.metricId,
        _groupLabel: row.groupLabel,
        _isGroupEnd: row.isGroupEnd,
        _undefinedStatistic: row.undefinedStatistic === true, // #1412
        _undefinedReason: row.undefinedReason,
      }
      // Copy all segment values (already signed)
      for (const [key, val] of Object.entries(row.segments)) {
        entry[key] = val
      }
      // Add unsigned counts and percentages for tooltip
      for (const [key, val] of Object.entries(row.counts)) {
        entry[`_count_${key}`] = val
      }
      for (const [key, val] of Object.entries(row.percentages)) {
        entry[`_pct_${key}`] = val
      }
      return entry
    })

    if (isGrouped) {
      // Collect all segment keys from first row for separator population
      const segmentKeys = processed.length > 0
        ? Object.keys(processed[0]).filter(k => !k.startsWith('_') && k !== 'label')
        : []
      const withSeparators: typeof processed = []
      for (let i = 0; i < processed.length; i++) {
        withSeparators.push(processed[i])
        if (processed[i]._isGroupEnd && i < processed.length - 1) {
          const separator: ChartDataRow = {
            label: ` ‎${i}`,
            _totalN: 0,
            _metricId: -1,
          }
          for (const key of segmentKeys) {
            separator[key] = 0
          }
          withSeparators.push(separator)
        }
      }
      return withSeparators
    }
    return processed
  }, [rows, isGrouped])

  const containerRef = useRef<HTMLElement>(null)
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
    const longest = Math.max(...chartData.map((d) => ((d._metricLabel || d.label) as string).length))
    return nameColumnWidth(longest, containerWidth, { min: 120, max: 350 }) // #1924: a share of the chart, names wrap
  }, [chartData, overrideWidth, containerWidth])

  const maxCharsPerLine = useMemo(() => {
    const charWidth = fmt.labelFontSize * 0.6
    return Math.max(10, Math.floor((yAxisWidth - 8) / charWidth))
  }, [yAxisWidth, fmt.labelFontSize])

  const groupIndicatorHeight = isGrouped ? (fmt.labelFontSize - 1) + 6 : 0
  const rowHeight = Math.max(36, Math.max(1, ...chartData.map((d) => {
    const label = (d._metricLabel || d.label) as string
    return wrapLabel(label, maxCharsPerLine).length
  })) * (fmt.labelFontSize + 4) + 8 + groupIndicatorHeight)
  const chartHeight = Math.max(300, chartData.length * rowHeight)

  // The bars, in STACKING order. Under `stackOffset="sign"` each side stacks outwards from 0 in
  // this order (`chart-bar-geometry.ts::rechartsStack`), so the middle answer's two halves come
  // FIRST — one each side of 0, together one segment across it — and then each side's answers
  // from 0 outwards (`leftLabels` is already inside-out). #1923: the halves came after the left
  // answers, so the left half was drawn at the far left end of every bar.
  const barDefs = useMemo(() => {
    const defs: { dataKey: string; stackId: string; fill: SeriesFill; displayLabel: string }[] = []
    if (centerLabel && centerMode === 'center') {
      defs.push({ dataKey: `${centerLabel}_left`, stackId: 'stack', fill: seg.fills[centerLabel], displayLabel: centerLabel })
      defs.push({ dataKey: `${centerLabel}_right`, stackId: 'stack', fill: seg.fills[centerLabel], displayLabel: centerLabel })
    }
    for (const label of leftLabels) defs.push({ dataKey: label, stackId: 'stack', fill: seg.fills[label], displayLabel: label })
    for (const label of rightLabels) defs.push({ dataKey: label, stackId: 'stack', fill: seg.fills[label], displayLabel: label })
    return defs
  }, [centerLabel, centerMode, leftLabels, rightLabels, seg.fills])

  // ── The segment labels, laid out by `StackedBarLabelLayer` (Phase 3 step 3, part 2, 2026-12-08d) ──
  // Each answer's share, read from its row by POSITION (#1314). The middle answer has ONE label,
  // in its right-hand half (its left half has none), clear of the zero line.
  const labelSeries = useMemo(
    () => barDefs.map(def => chartData.map(r => r[def.dataKey] as number | null | undefined)),
    [barDefs, chartData],
  )
  const labelTexts = useMemo(() => barDefs.map(def => chartData.map(row => {
    if (fmt.dataLabels === 'none' || def.dataKey === `${centerLabel}_left`) return null
    const pct = row[`_pct_${def.displayLabel}`] as number | null | undefined
    return pct == null ? null : `${pct.toFixed(DISPLAY_PRECISION)}%`
  })), [barDefs, chartData, fmt.dataLabels, centerLabel])
  const labelPaint = useMemo(() => barDefs.map(def => insideLabelPaint(def.fill)), [barDefs])
  const [labelLayout, setLabelLayout] = useState<BarLabelLayout | null>(null)
  const onLabelLayout = useCallback((next: BarLabelLayout) => {
    setLabelLayout(prev => (sameBarLabelLayout(prev, next) ? prev : next))
  }, [])

  if (chartData.length === 0 || responseLabels.length === 0) return null

  return (
    <ChartFigure ref={containerRef} label="Diverging stacked bar chart">
      {hasMixedScales && (
        <div className="flex items-center gap-2 px-3 py-2 mb-2 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded text-xs text-amber-700 dark:text-amber-400">
          Variables have different response scales — diverging center may not align across rows
        </div>
      )}
      <ResponsiveContainer width="100%" height={chartHeight}>
        <BarChart
          layout="vertical"
          data={chartData}
          margin={{ top: 4, right: 40, bottom: 4, left: 0 }}
          stackOffset="sign"
        >
          {seg.pat.defs}
          <CartesianGrid stroke={chartTheme.grid} horizontal={false} />
          <XAxis
            type="number"
            tick={{ fontSize: fmt.axisFontSize, fill: chartTheme.text }}
            axisLine={{ stroke: chartTheme.axis }}
            tickLine={{ stroke: chartTheme.axis }}
            domain={[-maxExtent, maxExtent]}
            tickFormatter={(v: number) => `${Math.abs(v).toFixed(0)}%`}
          />
          <YAxis
            type="category"
            interval={0} // #1734: name every category; rows are sized to their labels
            dataKey="label"
            width={yAxisWidth}
            tick={(props: Record<string, unknown>) => <StackedYAxisTick {...(props as StackedYAxisTickProps)} chartData={chartData} showVariableN={showVariableN} chartN={chartN} fmt={fmt} maxCharsPerLine={maxCharsPerLine} isGrouped={isGrouped} colors={chartTheme} />}
            axisLine={{ stroke: chartTheme.axis }}
            tickLine={false}
          />
          <Tooltip content={<DivergingTooltip order={responseLabels} />} />
          <ReferenceLine x={0} stroke={chartTheme.axis} strokeWidth={1.5} />
          <Legend
            content={() => (
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: '12px', fontSize: fmt.labelFontSize - 1, color: chartTheme.text, paddingTop: 8 }}>
                {responseLabels.map(label => (
                  <span key={label} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <FillSwatch fill={seg.fills[label]} size={swatchSize(fmt.patterns, 10)} />
                    {label}
                  </span>
                ))}
              </div>
            )}
          />
          {barDefs.map(def => (
            <Bar
              key={def.dataKey}
              dataKey={def.dataKey}
              stackId={def.stackId}
              fill={seg.pat.paint(def.fill)}
              {...outlineProps(def.fill)}
              barSize={fmt.barSize}
              isAnimationActive={false}
            />
          ))}
          <StackedBarLabelLayer
            categories={chartData.map(d => String(d.label))}
            series={labelSeries}
            texts={labelTexts}
            offset="sign"
            barSize={fmt.barSize}
            fontSize={fmt.dataLabelFontSize}
            paint={labelPaint}
            referenceX={0}
            onLayout={onLabelLayout}
          />
        </BarChart>
      </ResponsiveContainer>
      {labelLayout && <HiddenValuesNote shown={labelLayout.shown} total={labelLayout.total} />}
    </ChartFigure>
  )
}

// ── Shared Y-axis tick component ────────────────────────────────────────────

interface StackedYAxisTickProps {
  x: number
  y: number
  payload: { value: string | number }
  chartData: ChartDataRow[]
  showVariableN: VariableNMode
  chartN?: number
  fmt: ChartFormatting
  maxCharsPerLine: number
  isGrouped: boolean
  colors: { text: string; textMuted: string; [key: string]: string }
  [key: string]: unknown
}

function StackedYAxisTick(props: StackedYAxisTickProps) {
  const { x, y, payload, chartData, showVariableN, chartN, fmt, maxCharsPerLine, isGrouped, colors } = props
  const row = chartData.find((d) => d.label === payload.value)
  if (row?._metricId === -1) return <g aria-hidden="true" />
  // #1412 — a row nobody answered stacks nothing; mark it `—` where its bar
  // would start, with the reason in the tick's title (#1363's tick idiom).
  const undef = row?._undefinedStatistic === true
  const baseLabel = (row?._fullLabel as string) || String(payload.value)
  const fullLabel = undef ? `${baseLabel}: ${undefinedTooltip(row?._undefinedReason as string | null | undefined)}` : baseLabel
  const undefMark = undef ? (
    <text data-undefined-statistic="" x={x + 8} y={y} textAnchor="start" fill={colors.textMuted} style={{ fontSize: fmt.dataLabelFontSize }} dominantBaseline="central">
      {NO_VALUE}
    </text>
  ) : null
  const n = row?._totalN as number | undefined
  const showN = showVariableN === 'all' ||
    (showVariableN === 'differing' && n != null && n !== chartN)

  const groupLabel = row?._groupLabel as string | undefined
  // Black and white colours no name: a group's name takes the text colour.
  const groupColor = fmt.patterns === 'bw' ? colors.text : row?._groupColor as string | undefined
  // The dot carries the group's colour where the name may not (a chosen palette's names are in the
  // text colour, #1918): the row's dot colour, else the name's.
  const groupDot = fmt.patterns === 'bw' ? colors.text : (row?._groupDotColor as string | undefined) ?? groupColor
  const metricLabel = row?._metricLabel as string | undefined

  if (isGrouped && groupLabel && metricLabel) {
    const lines = wrapLabel(metricLabel, maxCharsPerLine)
    const lineHeight = fmt.labelFontSize + 2
    const groupFontSize = fmt.labelFontSize - 1
    const groupLineHeight = groupFontSize + 4
    const isGroupFirst = baseLabel.startsWith(groupLabel)
    const metricBlockHeight = lines.length * lineHeight
    const totalHeight = metricBlockHeight + groupLineHeight
    const blockStartY = y - totalHeight / 2

    if (isGroupFirst) {
      const groupY = blockStartY + groupFontSize / 2 + 2
      const metricStartY = blockStartY + groupLineHeight
      return (
        <g>
          <title>{fullLabel}</title>
          <circle cx={x - 4} cy={groupY} r={3} fill={groupDot || colors.textMuted} />
          <text x={x - 12} y={groupY} textAnchor="end" fill={groupColor || colors.textMuted} style={{ fontSize: groupFontSize, fontStyle: 'italic' }} dominantBaseline="central">
            {groupLabel.length > maxCharsPerLine ? groupLabel.slice(0, maxCharsPerLine - 3) + '...' : groupLabel}
          </text>
          {lines.map((line: string, i: number) => (
            <text key={i} x={x} y={metricStartY + i * lineHeight + lineHeight / 2} textAnchor="end" fill={colors.text} style={{ fontSize: fmt.labelFontSize }} dominantBaseline="central">{line}</text>
          ))}
          {showN && n != null && (
            <text x={x} y={metricStartY + lines.length * lineHeight + lineHeight / 2} textAnchor="end" fill={colors.textMuted} style={{ fontSize: fmt.dataLabelFontSize }} dominantBaseline="central">(n={n})</text>
          )}
          {undefMark}
        </g>
      )
    }

    const metricStartY = blockStartY
    const groupY = blockStartY + metricBlockHeight + groupFontSize / 2 + 2
    return (
      <g>
        <title>{fullLabel}</title>
        {lines.map((line: string, i: number) => (
          <text key={i} x={x} y={metricStartY + i * lineHeight + lineHeight / 2} textAnchor="end" fill={colors.text} style={{ fontSize: fmt.labelFontSize }} dominantBaseline="central">{line}</text>
        ))}
        <circle cx={x - 4} cy={groupY} r={3} fill={groupDot || colors.textMuted} />
        <text x={x - 12} y={groupY} textAnchor="end" fill={groupColor || colors.textMuted} style={{ fontSize: groupFontSize, fontStyle: 'italic' }} dominantBaseline="central">
          {groupLabel.length > maxCharsPerLine ? groupLabel.slice(0, maxCharsPerLine - 3) + '...' : groupLabel}
        </text>
        {showN && n != null && (
          <text x={x} y={groupY + groupLineHeight} textAnchor="end" fill={colors.textMuted} style={{ fontSize: fmt.dataLabelFontSize }} dominantBaseline="central">(n={n})</text>
        )}
        {undefMark}
      </g>
    )
  }

  // Ungrouped fallback
  const label = payload.value as string
  const lines = wrapLabel(label, maxCharsPerLine)
  const lineHeight = fmt.labelFontSize + 2
  const startY = y - ((lines.length - 1) * lineHeight) / 2
  return (
    <g>
      <title>{fullLabel}</title>
      {lines.map((line: string, i: number) => (
        <text key={i} x={x} y={startY + i * lineHeight} textAnchor="end" fill={colors.text} style={{ fontSize: fmt.labelFontSize }} dominantBaseline="central">{line}</text>
      ))}
      {showN && n != null && (
        <text x={x} y={startY + lines.length * lineHeight} textAnchor="end" fill={colors.textMuted} style={{ fontSize: fmt.dataLabelFontSize }} dominantBaseline="central">(n={n})</text>
      )}
      {undefMark}
    </g>
  )
}
