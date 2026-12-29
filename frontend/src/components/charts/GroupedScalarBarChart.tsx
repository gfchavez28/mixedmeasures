import { useMemo, useRef, useState, useEffect } from 'react'
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ErrorBar,
  ReferenceLine,
} from 'recharts'
import {
  DISPLAY_PRECISION,
  mergeFormatting,
  computeYAxisWidth,
  nameColumnWidth,
  axisBelowZero,
  wrapLabel,
  computeLogDomain,
  chartIsDark,
} from '@/lib/chart-data'
import { groupNameColors, outlineProps, resolveGroupFills, swatchSize, type SeriesFill } from '@/lib/chart-fills'
import { groupedBandHeight, horizontalLabelMargin, X_AXIS_HEIGHT, type BarLabelLayout } from '@/lib/bar-label-layout'
import { BarLabelLayer } from './BarLabelLayer'
import { ReferenceLabelLayer } from './ReferenceLabelLayer'
import { referenceLabelRowsHeight } from '@/lib/reference-label-layout'
import { HiddenValuesNote } from './HiddenValuesNote'
import { useSectionLabelLayouts } from './useSectionLabelLayouts'
import { FillSwatch, PaintSwatch } from './ChartPatterns'
import { GroupLegend } from './GroupLegend'
import { usePatternPaint } from './usePatternPaint'
import { ciCaveat, ciQualifier } from '@/lib/ci-label'
import { useChartColors } from '@/lib/theme-context'
import { NO_VALUE, undefinedTooltip } from '@/lib/stat-format'
import type { GroupedScalarSection, ChartFormatting, VariableNMode, SortOrder } from '@/lib/chart-data'
import type { RechartsTooltipProps, RechartsPayloadEntry, ChartDataRow } from '@/lib/chart-types'
import { ChartFigure } from './ChartFigure'

interface GroupedScalarBarChartProps {
  sections: GroupedScalarSection[]
  groupValues: string[]
  sortOrder?: SortOrder
  showVariableN?: VariableNMode
  chartN?: number
  showCI?: boolean
  formatting?: Partial<ChartFormatting>
  metricType?: string
  axisTransform?: 'linear' | 'log'
  /** Whether bars and whiskers grow in. A Canvas embed is photographed, so it says no (#2082). */
  isAnimationActive?: boolean | 'auto'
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
            {/* #1363: `Number(null)` is 0 — an undefined group printed "0.0" here. */}
            {typeof entry.value === 'number'
              ? <>{entry.value.toFixed(DISPLAY_PRECISION)}{(entry.payload[`_suffix`] as string) || ''}</>
              : `${NO_VALUE} ${undefinedTooltip(entry.payload[`_undefinedReason_${entry.name}`] as string | null | undefined)}`}
          </span>
          {entry.payload[`_n_${entry.name}`] != null && (
            <span className="text-mm-text-faint ml-1">
              n={entry.payload[`_n_${entry.name}`] as number}
            </span>
          )}
          {entry.payload[`_ciLower_${entry.name}`] != null && entry.payload[`_ciUpper_${entry.name}`] != null && (
            <span
              className="text-mm-text-faint ml-1"
              title={ciCaveat(entry.payload[`_ciMethod_${entry.name}`] as string | undefined)}
            >
              [{(entry.payload[`_ciLower_${entry.name}`] as number).toFixed(DISPLAY_PRECISION)}, {(entry.payload[`_ciUpper_${entry.name}`] as number).toFixed(DISPLAY_PRECISION)}]
              {/* #715: this tooltip shows a bare range, so a qualified interval needs
                  the qualifier spelled out — an ordinary one stays uncluttered.
                  Read from `ciQualifier`, never re-tested here: this site
                  hand-rolled `isItemLevelCi(...) && ' across items'`, which meant
                  a method added later rendered as the ordinary case (queue #42). */}
              {ciQualifier(entry.payload[`_ciMethod_${entry.name}`] as string | undefined)}
            </span>
          )}
        </div>
      ))}
    </div>
  )
}

function SingleGroupedScalarChart({
  section,
  groupValues,
  groupFills,
  groupTextColors,
  showVariableN,
  chartN,
  showCI,
  fmt,
  suffix,
  axisTransform = 'linear',
  isAnimationActive,
  onLayout,
}: {
  section: GroupedScalarSection
  groupValues: string[]
  groupFills: Record<string, SeriesFill>
  groupTextColors: Record<string, string>
  showVariableN: VariableNMode
  chartN?: number
  showCI: boolean
  fmt: ChartFormatting
  suffix: string
  axisTransform?: 'linear' | 'log'
  isAnimationActive: boolean | 'auto'
  /** What this section's value labels showed — the figure says it once, under every section. */
  onLayout?: (layout: BarLabelLayout) => void
}) {
  const isLog = axisTransform === 'log'
  const colors = useChartColors()
  // Each section is its own <svg>, so each carries the patterns its bars use.
  const fillList = useMemo(() => groupValues.map(gv => groupFills[gv]), [groupValues, groupFills])
  const pat = usePatternPaint(fillList)
  const chartData = useMemo(() => {
    if (section.groups.length === 0) return []

    // Single row per metric, with one bar per group
    const entry: ChartDataRow = { label: section.metricName, _suffix: suffix }
    for (const gv of groupValues) {
      const g = section.groups.find(gr => gr.groupValue === gv)
      // #1363: no value is `null` (no bar) — never `?? 0`, which drew a zero for
      // both an undefined statistic and a group this metric has no result for.
      entry[gv] = g?.value ?? null
      entry[`_undefinedReason_${gv}`] = g?.undefinedReason ?? null
      entry[`_n_${gv}`] = g?.n ?? 0
      entry[`_ciLower_${gv}`] = g?.ciLower ?? undefined
      entry[`_ciUpper_${gv}`] = g?.ciUpper ?? undefined
      entry[`_ciMethod_${gv}`] = g?.ciMethod ?? undefined
      if (showCI && g?.value != null && g?.ciLower != null && g?.ciUpper != null) {
        entry[`_error_${gv}`] = [g.value - g.ciLower, g.ciUpper - g.value]
      }
    }
    return [entry]
  }, [section, groupValues, showCI, suffix])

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
    return nameColumnWidth(section.metricName.length, containerWidth, { min: 120, max: 350 }) // #1924
  }, [section.metricName, overrideWidth, containerWidth])

  const maxCharsPerLine = useMemo(() => {
    const charWidth = fmt.labelFontSize * 0.6
    return Math.max(10, Math.floor((yAxisWidth - 8) / charWidth))
  }, [yAxisWidth, fmt.labelFontSize])

  // Compute XAxis domain accounting for CI, explicit axis range, and log scale
  const logDomain = useMemo(() => {
    if (!isLog) return null
    const values = section.groups.flatMap(g => (g.value != null && g.value > 0 ? [g.value] : []))
    return computeLogDomain(values)
  }, [isLog, section])

  const xDomainMin = isLog && logDomain ? logDomain[0] : fmt.xAxisMin
  const xDomainMax = useMemo(() => {
    if (isLog && logDomain) return logDomain[1]
    if (fmt.xAxisMax != null) return fmt.xAxisMax
    let max = 0
    for (const g of section.groups) {
      if (g.value != null && g.value > max) max = g.value
      if (showCI && g.ciUpper != null && g.ciUpper > max) max = g.ciUpper
    }
    return max > 0 ? Math.ceil(max * 1.05) : undefined
  }, [section, showCI, fmt.xAxisMax, isLog, logDomain])
  // #1914: a mean below zero gets round ends and round ticks through 0 (not the value's own)
  const belowZero = useMemo(() => (isLog ? null : axisBelowZero(
    section.groups.flatMap(g => [g.value, showCI ? g.ciLower : null]),
    xDomainMax,
    { min: fmt.xAxisMin, max: fmt.xAxisMax },
  )), [isLog, section, showCI, xDomainMax, fmt.xAxisMin, fmt.xAxisMax])

  // ── The value labels, laid out by `BarLabelLayer` (Phase 3 step 3, 2026-12-08c) ──
  // Each label starts past its bar's CI whisker — the old renderer put it 4 px past the bar's
  // end, and the whisker ran on through it (Phase 0's comparison grouped bar).
  const labelMode = fmt.dataLabels === 'none' ? 'none' : fmt.dataLabels === 'inside' ? 'inside' : 'outside'
  const formatValue = (v: number) => `${v.toFixed(DISPLAY_PRECISION)}${suffix}`
  const series = useMemo(
    () => groupValues.map(gv => [(chartData[0]?.[gv] as number | null | undefined) ?? null]),
    [groupValues, chartData],
  )
  const whiskers = useMemo(() => groupValues.map(gv => {
    const g = section.groups.find(gr => gr.groupValue === gv)
    return [g?.value != null && g.ciLower != null && g.ciUpper != null ? [g.ciLower, g.ciUpper] as const : null]
  }), [groupValues, section])
  // Room on the right for the widest label outside (never less than the 70 px it always had).
  const rightMargin = labelMode === 'none' ? 40 : labelMode === 'inside' ? 70 : horizontalLabelMargin(
    series.flatMap(s => (s[0] == null ? [] : [{ value: formatValue(s[0]) }])), fmt.dataLabelFontSize, 500, 70,
  )

  const barSize = Math.max(12, fmt.barSize - 4)
  const rowHeight = Math.max(groupedBandHeight(groupValues.length, barSize), wrapLabel(section.metricName, maxCharsPerLine).length * (fmt.labelFontSize + 4) + 8)
  // The plot is the chart less its 2 + 2 px margins and its x axis — the band is the plot here
  // (one category), so without the axis recharts squeezed every bar (`groupedBandHeight`).
  // #1931: a reference line's value stands above the plot in a row of its own (`ReferenceLabelLayer`)
  // — recharts drew it above the line's end into the 2-px margin, outside the chart. Each section
  // grows by the row; its plot keeps its height.
  const topMargin = fmt.referenceLine != null ? Math.max(2, Math.ceil(referenceLabelRowsHeight(fmt.dataLabelFontSize, 1))) : 2
  const chartHeight = Math.max(80, rowHeight + 4 + X_AXIS_HEIGHT) + (topMargin - 2)

  // Show per-group n in header
  const groupNs = groupValues.map(gv => {
    const g = section.groups.find(gr => gr.groupValue === gv)
    return g?.n
  })
  const showN = showVariableN === 'all' ||
    (showVariableN === 'differing' && groupNs.some(n => n != null && n !== chartN))
  // #1363: a group whose statistic is undefined draws no bar — exactly what a
  // real 0 draws — so the section names it, with the reason, beside its title.
  const undefinedGroups = section.groups.filter(g => g.value == null)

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
        {undefinedGroups.length > 0 && (
          <span
            data-undefined-statistic=""
            className="text-xs"
            style={{ color: colors.textMuted }}
            title={undefinedGroups.map(g => `${g.groupValue}: ${undefinedTooltip(g.undefinedReason)}`).join('\n')}
          >
            {undefinedGroups.map(g => `${g.groupValue} ${NO_VALUE}`).join(' · ')}
            <span className="sr-only">
              {undefinedGroups.map(g => ` ${g.groupValue}: ${undefinedTooltip(g.undefinedReason)}`).join(';')}
            </span>
          </span>
        )}
      </div>
      <ResponsiveContainer width="100%" height={chartHeight}>
        <BarChart
          layout="vertical"
          data={chartData}
          margin={{ top: topMargin, right: rightMargin, bottom: 2, left: 0 }}
        >
          {pat.defs}
          <CartesianGrid stroke={colors.grid} horizontal={false} />
          <XAxis
            type="number"
            tick={{ fontSize: fmt.axisFontSize - 1, fill: colors.text }}
            axisLine={{ stroke: colors.axis }}
            tickLine={{ stroke: colors.axis }}
            domain={belowZero ? belowZero.domain : xDomainMax != null || xDomainMin != null ? [xDomainMin ?? 0, xDomainMax ?? 'auto'] : undefined}
            ticks={belowZero?.ticks}
            tickFormatter={suffix ? (v: number) => `${v}${suffix}` : undefined}
            {...(isLog && logDomain ? { scale: 'log', allowDataOverflow: true } : {})}
          />
          <YAxis
            type="category"
            interval={0} // #1734: name every category; rows are sized to their labels
            dataKey="label"
            width={yAxisWidth}
            tick={(props: Record<string, unknown>) => {
              const { x, y, payload } = props as { x: number; y: number; payload: { value: string } }
              const label = payload.value
              const fullLabel = section.metricFullLabel || label
              const lines = wrapLabel(label, maxCharsPerLine)
              const lineHeight = fmt.labelFontSize + 2
              const startY = y - ((lines.length - 1) * lineHeight) / 2
              return (
                <g>
                  <title>{fullLabel}</title>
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
          <Tooltip content={<GroupedTooltip />} />
          {fmt.referenceLine != null && (
            <ReferenceLine
              x={fmt.referenceLine}
              stroke={colors.reference}
              strokeDasharray="4 3"
              strokeWidth={1.5}
            />
          )}
          {groupValues.map(gv => (
            <Bar
              key={gv}
              dataKey={gv}
              fill={pat.paint(groupFills[gv])}
              {...outlineProps(groupFills[gv])}
              radius={[0, 2, 2, 0]}
              barSize={barSize}
              isAnimationActive={isAnimationActive}
            >
              {showCI && <ErrorBar dataKey={`_error_${gv}`} direction="x" width={3} stroke={colors.reference} strokeWidth={1.5} isAnimationActive={isAnimationActive !== false} />}
            </Bar>
          ))}
          {/* Every value label of the section at once, past its whisker (Phase 3 step 3). */}
          <BarLabelLayer
            bars="horizontal"
            categories={chartData.map(d => String(d.label))}
            series={series}
            barSize={barSize}
            mode={labelMode}
            fontSize={fmt.dataLabelFontSize}
            fontWeight={500}
            color={colors.text}
            insideFill={s => groupFills[groupValues[s]]}
            format={formatValue}
            whiskers={showCI ? whiskers : undefined}
            onLayout={onLayout}
          />
          {fmt.referenceLine != null && (
            <ReferenceLabelLayer lines={[{ x: fmt.referenceLine, text: String(fmt.referenceLine) }]} fontSize={fmt.dataLabelFontSize} fill={colors.textMuted} />
          )}
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
}

export default function GroupedScalarBarChart({
  sections,
  groupValues,
  sortOrder: _sortOrder = 'none',
  showVariableN = 'off',
  chartN,
  showCI = false,
  formatting: fmtProp,
  metricType,
  axisTransform = 'linear',
  isAnimationActive = 'auto',
}: GroupedScalarBarChartProps) {
  const fmt = mergeFormatting(fmtProp)
  const suffix = metricType === 'mean' || metricType === 'domain_aggregate' ? '' : '%'

  // D3 (2026-12-08): each group's colour, and its pattern once the colours run out — or, under
  // the *Patterns* option, from the first group (with colour) or in ink (black and white).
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

  // Variable ordering is handled upstream by orderedMetrics
  const orderedSections = sections

  // Each section is its own chart with its own label layer; the figure says once, under all of
  // them, how many values it shows (D1's line — in the app and in every export).
  const labels = useSectionLabelLayouts(orderedSections.map(s => String(s.metricId)))

  if (orderedSections.length === 0) return null

  return (
    <ChartFigure label={`Grouped bar charts by ${groupValues.join(', ')}`}>
      {/* Shared group legend — it wraps (#1889 (d)) */}
      <GroupLegend
        align="start"
        className="px-1 mb-3 text-xs"
        items={groupValues.map(gv => ({ key: gv, swatch: <FillSwatch fill={groupFills[gv]} size={swatchSize(fmt.patterns, 12)} />, label: gv, textColor: groupTextColors[gv] }))}
      />
      {orderedSections.map(section => (
        <SingleGroupedScalarChart
          key={section.metricId}
          section={section}
          groupValues={groupValues}
          groupFills={groupFills}
          groupTextColors={groupTextColors}
          showVariableN={showVariableN}
          chartN={chartN}
          showCI={showCI}
          fmt={fmt}
          suffix={suffix}
          axisTransform={axisTransform}
          isAnimationActive={isAnimationActive}
          onLayout={labels.reporters[String(section.metricId)]}
        />
      ))}
      <HiddenValuesNote shown={labels.shown} total={labels.total} />
    </ChartFigure>
  )
}
