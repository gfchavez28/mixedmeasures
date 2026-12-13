import { useMemo } from 'react'
import type { DumbbellData, ChartFormatting, VariableNMode } from '@/lib/chart-data'
import { DISPLAY_PRECISION, mergeFormatting, resolveGroupColors, computeLogDomain, computeDumbbellAxis, chartIsDark, NAME_COLUMN_MAX_SHARE } from '@/lib/chart-data'
import { groupNameColors, inkOr } from '@/lib/chart-fills'
import { ciLabel } from '@/lib/ci-label'
import { NO_VALUE, undefinedTooltip } from '@/lib/stat-format'
import {
  estimateTextWidth, hiddenValuesNote, placeLabels, textBoxAt, truncateToWidth,
  LINE_ASCENT_EM, LINE_DESCENT_EM, type LabelRequest, type Mark,
} from '@/lib/chart-text-layout'
import { DOT_LABEL_FONT_WEIGHT, DOT_LABEL_GAP, dotLabelKey, dotLabelRequests, dotMarks } from '@/lib/dumbbell-labels'
import {
  dumbbellUsesLanes, layoutLanes, laneNText, valueCellWidth, valueColumnMargin,
} from '@/lib/dumbbell-lanes'
import { linearDumbbellTicks, logDumbbellTicks } from '@/lib/dumbbell-ticks'
import { useChartColors } from '@/lib/theme-context'
import { ChartFigure } from './ChartFigure'
import { DotShape } from './DotShape'
import { DumbbellLanes } from './DumbbellLanes'
import { useDrawWidth } from './useDrawWidth'

interface DumbbellChartProps {
  data: DumbbellData
  xAxisMax?: number
  showLegend?: boolean
  showGroupN?: boolean
  showVariableN?: VariableNMode
  chartN?: number
  groupNs?: Record<string, number>
  hasVaryingGroupN?: Record<string, boolean>
  showCI?: boolean
  formatting?: Partial<ChartFormatting>
  metricType?: string
  axisTransform?: 'linear' | 'log'
}

/**
 * The drawing's natural width. A narrower container lays the chart out in its own width, so its
 * text is drawn at the size it is set (#1932, `useDrawWidth`): before, the whole 700-px drawing
 * was scaled down, to 6 px text in a 640-px window.
 */
const CHART_WIDTH = 700
/**
 * The name column (row names, lane names, the legend's start). #1932: never more than
 * `NAME_COLUMN_MAX_SHARE` of the chart — the bar charts' rule (#1924) — so in a 368-px chart it
 * is 147 px and the plot keeps room; at 618 px and wider it is the 220 it always was.
 */
const LEFT_MARGIN = 220
const RIGHT_MARGIN = 50
/** A row's name never runs left of this. */
const NAME_LEFT_LIMIT = 8
const BASE_ROW_HEIGHT = 48
/**
 * A two-group row (the only grouped row a one-line dumbbell still draws, D2). When its
 * dots jitter apart (±5 px), the upper one labels above and the lower one below, so a row
 * needs 2 × (5 jitter + 6 radius + 3 offset + 15.1 line box) = 58.2 px, plus the 3-px
 * `DOT_LABEL_GAP` between one row's lower label and the next row's upper one: 62. At the
 * old 56 they met across the rows' boundary (the three-group chart printed "67.0" on
 * "71.0" that way) — the default 12-px text and 6-px dot.
 */
const GROUPED_ROW_HEIGHT = 62
const BASE_TOP_PADDING = 40
const LEGEND_ROW_HEIGHT = 20
const BOTTOM_PADDING = 40
const AXIS_Y_OFFSET = 20
/** The row's name: right-aligned this far left of the plot. */
const ROW_LABEL_GAP = 12

/**
 * Compute vertical jitter offsets for dots that overlap on the x-axis.
 * Dots within `threshold` pixels of each other are grouped into clusters
 * and spread symmetrically around the row centerline.
 */
function computeJitterOffsets(
  pixelXs: number[],
  threshold: number,
  step: number,
): number[] {
  const offsets = new Array(pixelXs.length).fill(0)
  const assigned = new Set<number>()

  for (let i = 0; i < pixelXs.length; i++) {
    if (assigned.has(i)) continue
    // Build cluster: all dots within threshold of any cluster member
    const cluster = [i]
    assigned.add(i)
    for (let j = i + 1; j < pixelXs.length; j++) {
      if (assigned.has(j)) continue
      if (cluster.some(ci => Math.abs(pixelXs[j] - pixelXs[ci]) < threshold)) {
        cluster.push(j)
        assigned.add(j)
      }
    }
    if (cluster.length <= 1) continue
    const totalSpan = (cluster.length - 1) * step
    cluster.forEach((idx, pos) => {
      offsets[idx] = -totalSpan / 2 + pos * step
    })
  }
  return offsets
}

/**
 * The per-question n under a one-line row's dot: the lanes' rule (`laneNText`), suppressed
 * when the row jitters (too cluttered there; the n is in the tooltip and the legend).
 */
function showDotN(dot: { groupValue: string; n: number }, isJittered: boolean, opts: Parameters<typeof laneNText>[1]): boolean {
  return !isJittered && laneNText(dot, opts) != null
}

export default function DumbbellChart({
  data,
  xAxisMax: xAxisMaxProp,
  showLegend = true,
  showGroupN = false,
  showVariableN = 'off',
  chartN,
  groupNs,
  hasVaryingGroupN,
  showCI = false,
  formatting: fmtProp,
  metricType,
  axisTransform = 'linear',
}: DumbbellChartProps) {
  const fmt = mergeFormatting(fmtProp)
  const colors = useChartColors()
  const { ref: figureRef, width: chartWidth } = useDrawWidth(CHART_WIDTH)
  const nameColumn = Math.min(LEFT_MARGIN, Math.round(chartWidth * NAME_COLUMN_MAX_SHARE))
  const suffix = metricType === 'mean' || metricType === 'domain_aggregate' ? '' : '%'
  const DOT_RADIUS = fmt.pointSize + 1 // pointSize=5 → DOT_RADIUS=6 (original default)
  const { rows, groupValues } = data
  const isDark = chartIsDark(colors)
  // Under *Black and white* every dot is ink and every name the text colour; the dots keep their
  // shapes. *With color* adds nothing here: a dot has no fill to pattern, and each lane is named.
  const groupColors = useMemo(() => {
    const own = resolveGroupColors(groupValues, fmt.colorPalette)
    if (fmt.patterns !== 'bw') return own
    return Object.fromEntries(groupValues.map(gv => [gv, inkOr(own[gv], 'bw', isDark)]))
  }, [groupValues, fmt.colorPalette, fmt.patterns, isDark])
  const groupTextColors = useMemo(
    () => groupNameColors(groupValues, fmt.colorPalette, fmt.patterns, isDark, colors.text),
    [groupValues, fmt.colorPalette, fmt.patterns, isDark, colors.text],
  )

  const isLog = axisTransform === 'log'

  // Use taller rows when dots need jitter (multiple groups)
  const hasGroupedDots = rows.some(r => r.dots.length > 1)
  const rowHeight = hasGroupedDots ? GROUPED_ROW_HEIGHT : BASE_ROW_HEIGHT

  // Log scale: compute domain from all positive dot values
  const logDomain = useMemo(() => {
    if (!isLog) return null
    const values: number[] = []
    for (const row of rows) {
      for (const dot of row.dots) {
        if (dot.value != null && dot.value > 0) values.push(dot.value)
      }
    }
    return computeLogDomain(values)
  }, [isLog, rows])

  const logExcludedCount = useMemo(() => {
    if (!isLog) return 0
    let count = 0
    for (const row of rows) {
      for (const dot of row.dots) {
        if (dot.value != null && dot.value <= 0) count++ // #1363: undefined is not "≤ 0"
      }
    }
    return count
  }, [isLog, rows])

  // Filter rows where ALL dots are non-positive in log mode
  const filteredRows = useMemo(() => {
    if (!isLog) return rows
    return rows.filter(r => r.dots.some(d => d.value == null || d.value > 0))
  }, [isLog, rows])

  // D2 (2026-12-07e): a lane per group from three groups, and at two when intervals are
  // drawn — `lib/dumbbell-lanes.ts` says why. Each lane's dots in the chart's group order.
  const intervalsDrawn = showCI && filteredRows.some(r => r.dots.some(d => d.value != null && d.ciLower != null && d.ciUpper != null))
  const lanes = dumbbellUsesLanes(groupValues.length, intervalsDrawn)
  const laneDots = useMemo(
    () => filteredRows.map(r => [...r.dots].sort((a, b) => groupValues.indexOf(a.groupValue) - groupValues.indexOf(b.groupValue))),
    [filteredRows, groupValues],
  )

  // #431: fit the axis to the means + typical CIs (forest-plot convention);
  // pathologically wide CIs are clipped + arrowed in the whisker rendering
  // below rather than allowed to dominate the scale. Log mode keeps its own
  // positive-value domain; explicit fmt.xAxisMin/Max (or xAxisMaxProp) win.
  const { xMin, xMax } = useMemo(() => {
    if (isLog && logDomain) return { xMin: logDomain[0], xMax: logDomain[1] }
    return computeDumbbellAxis(rows, {
      showCI,
      xAxisMin: fmt.xAxisMin,
      xAxisMax: fmt.xAxisMax ?? xAxisMaxProp,
    })
  }, [isLog, logDomain, rows, showCI, fmt.xAxisMin, fmt.xAxisMax, xAxisMaxProp])

  // Lanes print every value in a column at the right, as wide as the widest value needs.
  const rightMargin = useMemo(() => {
    if (!lanes) return RIGHT_MARGIN
    const widths = laneDots.flat().map(d => d.value == null
      ? estimateTextWidth(NO_VALUE, fmt.dataLabelFontSize, DOT_LABEL_FONT_WEIGHT)
      : valueCellWidth(
        `${d.value.toFixed(DISPLAY_PRECISION)}${suffix}`,
        laneNText(d, { showVariableN, groupNs, chartN }),
        fmt.dataLabelFontSize, DOT_LABEL_FONT_WEIGHT,
      ))
    return valueColumnMargin(widths)
  }, [lanes, laneDots, suffix, showVariableN, groupNs, chartN, fmt.dataLabelFontSize])
  const plotWidth = chartWidth - nameColumn - rightMargin

  // ── Legend row layout ──────────────────────────────────────────────
  // The one-line chart's only: a lane names its group itself, so the lanes draw no legend.
  const legendRows = useMemo(() => {
    if (!showLegend || groupValues.length === 0) return []
    const legendFontSize = fmt.labelFontSize - 1
    const charWidth = legendFontSize * 0.6
    const dotWidth = fmt.pointSize * 2
    const itemGap = 16

    const items = groupValues.map((gv, gi) => {
      const nSuffix = showGroupN && groupNs?.[gv] != null
        ? ` (n=${groupNs[gv]}${hasVaryingGroupN?.[gv] ? '*' : ''})`
        : ''
      const fullText = gv + nSuffix
      const textWidth = fullText.length * charWidth
      const totalWidth = dotWidth + 10 + textWidth + itemGap
      return { gv, gi, fullText, totalWidth }
    })

    // Bin items into rows that fit within plotWidth
    const binned: typeof items[] = []
    let currentRow: typeof items = []
    let currentWidth = 0
    for (const item of items) {
      if (currentRow.length > 0 && currentWidth + item.totalWidth > plotWidth) {
        binned.push(currentRow)
        currentRow = [item]
        currentWidth = item.totalWidth
      } else {
        currentRow.push(item)
        currentWidth += item.totalWidth
      }
    }
    if (currentRow.length > 0) binned.push(currentRow)
    return binned
  }, [showLegend, groupValues, showGroupN, groupNs, hasVaryingGroupN, fmt.labelFontSize, fmt.pointSize, plotWidth])

  const laneLayout = useMemo(
    () => lanes
      ? layoutLanes(laneDots.map(d => d.length), { labelFontSize: fmt.labelFontSize, valueFontSize: fmt.dataLabelFontSize, dotRadius: DOT_RADIUS })
      : null,
    [lanes, laneDots, fmt.labelFontSize, fmt.dataLabelFontSize, DOT_RADIUS],
  )

  const topPadding = legendRows.length > 0 ? BASE_TOP_PADDING + (legendRows.length - 1) * LEGEND_ROW_HEIGHT : BASE_TOP_PADDING
  const chartHeight = laneLayout
    ? laneLayout.plotBottom + BOTTOM_PADDING
    : Math.max(200, filteredRows.length * rowHeight + topPadding + BOTTOM_PADDING)
  const plotTop = laneLayout ? laneLayout.plotTop : topPadding
  const plotBottom = laneLayout ? laneLayout.plotBottom : chartHeight - BOTTOM_PADDING

  const xScale = useMemo(() => {
    if (isLog && xMin > 0 && xMax > xMin) {
      const logMin = Math.log10(xMin)
      const logMax = Math.log10(xMax)
      const logRange = logMax - logMin || 1
      return (v: number) => nameColumn + ((Math.log10(Math.max(v, xMin)) - logMin) / logRange) * plotWidth
    }
    const xRange = xMax - xMin
    return (v: number) => nameColumn + ((v - xMin) / (xRange || 1)) * plotWidth
  }, [isLog, xMin, xMax, plotWidth, nameColumn])

  // #1932: as many ticks as fit the plot's width — `lib/dumbbell-ticks.ts`.
  const ticks = useMemo(() => {
    const tickOpts = { xMin, xMax, x: xScale, label: (t: number) => `${t}${suffix}`, fontSize: fmt.axisFontSize - 1 }
    return isLog && xMin > 0 ? logDumbbellTicks(tickOpts) : linearDumbbellTicks(tickOpts)
  }, [xMax, xMin, isLog, xScale, suffix, fmt.axisFontSize])

  // ── The one-line rows: geometry, then every value label placed at once ──
  // (#787 → #1889 → Phase 3: through the shared `placeLabels`, against every dot, the
  // per-question n and a reference line's label, chart-wide — `dumbbell-labels.ts`.)
  const lineRows = useMemo(() => {
    if (lanes) return null
    const markFont = fmt.dataLabelFontSize - 1
    return filteredRows.map((row, ri) => {
      const y = plotTop + ri * rowHeight + rowHeight / 2
      // #1363: a group whose statistic is undefined draws NO dot (a dot at 0
      // was a measured zero to every reader) and is named, with the reason,
      // in the row's own text instead.
      const drawn = row.dots.filter((d): d is typeof d & { value: number } => d.value != null)
      const missing = row.dots.filter(d => d.value == null)
      const pixelXs = drawn.map(d => xScale(d.value))
      const jitterOffsets = computeJitterOffsets(pixelXs, DOT_RADIUS * 2, DOT_RADIUS + 4)
      // Still used for the per-question `n`, which is a DOT-density question.
      const isJittered = jitterOffsets.some(o => o !== 0)
      // #1932: cut to the name column's own width (it was 35 characters, whatever the width —
      // which a 147-px column at a 640 window could not hold).
      const rowLabel = truncateToWidth(row.label, nameColumn - ROW_LABEL_GAP - NAME_LEFT_LIMIT, fmt.labelFontSize)
      const rowLabelBaseline = y + 4
      // #1431: the "Group —" mark sits in the name gutter, under the row's name — never in
      // the plot, where it printed on another group's value label. The gutter needs no
      // collision test: every value label is kept inside the plot's width
      // (`dotLabelRequests`' plotLeft), and the row's name and this mark end left of it.
      let missingMark: { text: string; baseline: number } | null = null
      if (missing.length > 0) {
        const full = missing.map(d => `${d.groupValue} ${NO_VALUE}`).join(' · ')
        missingMark = {
          text: truncateToWidth(full, nameColumn - ROW_LABEL_GAP - NAME_LEFT_LIMIT, markFont),
          baseline: rowLabelBaseline + LINE_DESCENT_EM * fmt.labelFontSize + 2 + LINE_ASCENT_EM * markFont,
        }
      }
      return { row, y, drawn, missing, pixelXs, jitterOffsets, isJittered, rowLabel, rowLabelBaseline, missingMark }
    })
  }, [lanes, filteredRows, plotTop, rowHeight, xScale, DOT_RADIUS, fmt.labelFontSize, fmt.dataLabelFontSize, nameColumn])

  const labelLayout = useMemo(() => {
    if (!lineRows) return null
    const requests: LabelRequest[] = []
    const marks: Mark[] = []
    const nFont = fmt.dataLabelFontSize - 2
    for (const r of lineRows) {
      const geometry = { row: r.row.metricId, pixelXs: r.pixelXs, jitterOffsets: r.jitterOffsets, baseY: r.y, dotRadius: DOT_RADIUS }
      requests.push(...dotLabelRequests({
        ...geometry,
        texts: r.drawn.map(d => `${d.value.toFixed(DISPLAY_PRECISION)}${suffix}`),
        values: r.drawn.map(d => d.value),
        fontSize: fmt.dataLabelFontSize,
        plotLeft: nameColumn,
        plotRight: nameColumn + plotWidth,
      }))
      marks.push(...dotMarks(geometry))
      r.drawn.forEach((dot, di) => {
        if (!showDotN(dot, r.isJittered, { showVariableN, groupNs, chartN })) return
        marks.push(textBoxAt(estimateTextWidth(`n=${dot.n}`, nFont), nFont,
          r.pixelXs[di], r.y + r.jitterOffsets[di] + DOT_RADIUS + 10, 'middle'))
      })
    }
    if (fmt.referenceLine != null) {
      marks.push(textBoxAt(estimateTextWidth(String(fmt.referenceLine), fmt.dataLabelFontSize), fmt.dataLabelFontSize,
        xScale(fmt.referenceLine), plotTop - 4, 'middle'))
    }
    return placeLabels({
      labels: requests,
      marks,
      bounds: { left: 0, top: plotTop - 4, right: chartWidth, bottom: plotBottom },
      gap: DOT_LABEL_GAP,
    })
  }, [lineRows, DOT_RADIUS, suffix, fmt.dataLabelFontSize, fmt.referenceLine, plotWidth, plotTop, plotBottom, xScale, showVariableN, groupNs, chartN, nameColumn, chartWidth])
  const placedByKey = useMemo(
    () => new Map((labelLayout?.labels ?? []).map(l => [String(l.key), l])),
    [labelLayout],
  )

  if (filteredRows.length === 0) return null

  const logNote = isLog && logExcludedCount > 0 && (
    <div className="text-xs text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded px-2 py-1 mb-2">
      {logExcludedCount} value{logExcludedCount > 1 ? 's' : ''} ≤ 0 excluded from log scale
    </div>
  )
  const logScaleNote = isLog && (
    <div className="text-[11px] text-mm-text-faint mt-1 text-right">Log scale</div>
  )

  if (laneLayout) {
    return (
      <ChartFigure ref={figureRef} label="Dumbbell comparison chart" count={filteredRows.length} countNoun="rows">
        {logNote}
        <DumbbellLanes
          rows={filteredRows}
          lanes={laneDots}
          layout={laneLayout}
          chartWidth={chartWidth}
          chartHeight={chartHeight}
          plotLeft={nameColumn}
          plotRight={nameColumn + plotWidth}
          xScale={xScale}
          xMin={xMin}
          xMax={xMax}
          ticks={ticks}
          groupValues={groupValues}
          groupColors={groupColors}
          groupTextColors={groupTextColors}
          fmt={fmt}
          colors={colors}
          suffix={suffix}
          dotRadius={DOT_RADIUS}
          showCI={showCI}
          showGroupN={showGroupN}
          groupNs={groupNs}
          hasVaryingGroupN={hasVaryingGroupN}
          showVariableN={showVariableN}
          chartN={chartN}
        />
        {logScaleNote}
      </ChartFigure>
    )
  }

  return (
    <ChartFigure ref={figureRef} label="Dumbbell comparison chart" count={filteredRows.length} countNoun="rows">
      {logNote}
      <svg
        width="100%"
        viewBox={`0 0 ${chartWidth} ${chartHeight}`}
        style={{ maxWidth: chartWidth, fontSize: fmt.labelFontSize }}
      >
        <title>Dumbbell comparison chart</title>

        {/* Legend — wraps to multiple rows when items overflow */}
        {legendRows.length > 0 && (() => {
          const legendFontSize = fmt.labelFontSize - 1
          return (
            <g transform={`translate(${nameColumn}, 12)`}>
              {legendRows.map((rowItems, rowIdx) => {
                let xOff = 0
                return (
                  <g key={rowIdx} transform={`translate(0, ${rowIdx * LEGEND_ROW_HEIGHT})`}>
                    {rowItems.map(item => {
                      const color = groupColors[item.gv]
                      const x = xOff
                      xOff += item.totalWidth
                      return (
                        <g key={item.gv} transform={`translate(${x}, 0)`}>
                          <DotShape shape={item.gi} cx={6} cy={6} r={fmt.pointSize} fill={color} />
                          <text x={16} y={10} fill={groupTextColors[item.gv]} style={{ fontSize: legendFontSize }}>
                            {item.fullText}
                          </text>
                        </g>
                      )
                    })}
                  </g>
                )
              })}
            </g>
          )
        })()}

        {/* Grid lines */}
        {ticks.map(t => (
          <line
            key={t}
            x1={xScale(t)}
            y1={plotTop}
            x2={xScale(t)}
            y2={plotBottom}
            stroke={colors.grid}
            strokeWidth={1}
          />
        ))}

        {/* X axis */}
        <line
          x1={nameColumn}
          y1={plotBottom}
          x2={nameColumn + plotWidth}
          y2={plotBottom}
          stroke={colors.axis}
          strokeWidth={1}
        />
        {ticks.map(t => (
          <text
            key={t}
            x={xScale(t)}
            y={plotBottom + AXIS_Y_OFFSET}
            textAnchor="middle"
            fill={colors.text}
            style={{ fontSize: fmt.axisFontSize - 1 }}
          >
            {t}{suffix}
          </text>
        ))}

        {/* Reference line */}
        {fmt.referenceLine != null && (
          <g>
            <line
              x1={xScale(fmt.referenceLine)}
              y1={plotTop}
              x2={xScale(fmt.referenceLine)}
              y2={plotBottom}
              stroke={colors.reference}
              strokeWidth={1.5}
              strokeDasharray="4,3"
            />
            <text
              x={xScale(fmt.referenceLine)}
              y={plotTop - 4}
              textAnchor="middle"
              fill={colors.textMuted}
              style={{ fontSize: fmt.dataLabelFontSize }}
            >
              {fmt.referenceLine}
            </text>
          </g>
        )}

        {/* Rows */}
        {lineRows!.map(r => {
          const { row, y, drawn, pixelXs, jitterOffsets, isJittered } = r
          const dotValues = drawn.map(d => d.value)
          const minVal = Math.min(...dotValues)
          const maxVal = Math.max(...dotValues)

          return (
            <g key={row.metricId}>
              {/* Row label */}
              <text
                x={nameColumn - ROW_LABEL_GAP}
                y={r.rowLabelBaseline}
                textAnchor="end"
                fill={colors.text}
                style={{ fontSize: fmt.labelFontSize }}
              >
                {(r.rowLabel !== row.label || (row.fullLabel && row.fullLabel !== row.label)) && <title>{row.fullLabel || row.label}</title>}
                {r.rowLabel}
              </text>

              {/* Connecting line — stays on row centerline */}
              {drawn.length > 1 && minVal !== maxVal && (
                <line
                  x1={xScale(minVal)}
                  y1={y}
                  x2={xScale(maxVal)}
                  y2={y}
                  stroke={colors.axis}
                  strokeWidth={2}
                />
              )}

              {r.missingMark && (
                <text
                  data-undefined-statistic=""
                  x={nameColumn - ROW_LABEL_GAP}
                  y={r.missingMark.baseline}
                  textAnchor="end"
                  fill={colors.textMuted}
                  style={{ fontSize: fmt.dataLabelFontSize - 1 }}
                >
                  <title>{r.missing.map(d => `${d.groupValue}: ${undefinedTooltip(d.undefinedReason)}, n = ${d.n}`).join('; ')}</title>
                  {r.missingMark.text}
                </text>
              )}

              {/* Dots */}
              {drawn.map((dot, di) => {
                const gi = groupValues.indexOf(dot.groupValue)
                const color = groupColors[dot.groupValue]
                const cx = pixelXs[di]
                const dy = y + jitterOffsets[di]
                const showN = showDotN(dot, isJittered, { showVariableN, groupNs, chartN })
                const hasCI = showCI && dot.ciLower != null && dot.ciUpper != null
                const logSuffix = isLog && dot.value > 0 ? `, log₁₀ = ${Math.log10(dot.value).toFixed(2)}` : ''
                const ciTitle = hasCI
                  ? `${dot.groupValue}: ${dot.value.toFixed(DISPLAY_PRECISION)}${suffix}${logSuffix}, ${ciLabel(dot.ciMethod)}: [${dot.ciLower!.toFixed(DISPLAY_PRECISION)}${suffix}, ${dot.ciUpper!.toFixed(DISPLAY_PRECISION)}${suffix}], n = ${dot.n}`
                  : `${dot.groupValue}: ${dot.value.toFixed(DISPLAY_PRECISION)}${suffix}${logSuffix}, n = ${dot.n}`

                // Placed chart-wide above (`labelLayout`): one source for where a label
                // sits and for whether it is drawn at all.
                const placed = placedByKey.get(dotLabelKey(row.metricId, di))

                return (
                  <g key={dot.groupValue}>
                    <title>{ciTitle}</title>
                    {/* CI whisker lines — follow jittered y. #431: a CI that
                        extends past the fitted axis is clipped at the edge and
                        capped with an arrowhead (forest-plot convention) so one
                        wide CI can't dominate the scale; the exact bounds stay
                        in the point's title (its name, with the interval's method).
                        The lines carry no name of their own (#1909 b: a hard-coded
                        "95%" label nested a second, disagreeing claim inside it). A
                        one-line row draws an interval only for a single group (D2:
                        two or more groups with intervals take lanes). */}
                    {hasCI && (() => {
                      const ciLo = dot.ciLower!
                      const ciHi = dot.ciUpper!
                      const loClipped = ciLo < xMin
                      const hiClipped = ciHi > xMax
                      const xLo = xScale(Math.max(ciLo, xMin))
                      const xHi = xScale(Math.min(ciHi, xMax))
                      const ARROW = 5
                      return (
                        <g data-ci="">
                          <line
                            x1={xLo} y1={dy} x2={xHi} y2={dy}
                            stroke={colors.reference} strokeWidth={1.5} strokeDasharray="3,2"
                          />
                          {loClipped ? (
                            <polygon
                              points={`${xLo},${dy} ${xLo + ARROW},${dy - ARROW} ${xLo + ARROW},${dy + ARROW}`}
                              fill={colors.reference}
                            />
                          ) : (
                            <line
                              x1={xLo} y1={dy - 3} x2={xLo} y2={dy + 3}
                              stroke={colors.reference} strokeWidth={1.5}
                            />
                          )}
                          {hiClipped ? (
                            <polygon
                              points={`${xHi},${dy} ${xHi - ARROW},${dy - ARROW} ${xHi - ARROW},${dy + ARROW}`}
                              fill={colors.reference}
                            />
                          ) : (
                            <line
                              x1={xHi} y1={dy - 3} x2={xHi} y2={dy + 3}
                              stroke={colors.reference} strokeWidth={1.5}
                            />
                          )}
                        </g>
                      )
                    })()}
                    <DotShape shape={gi} cx={cx} cy={dy} r={DOT_RADIUS} fill={color} />
                    {placed?.shown && placed.render && (
                      <text
                        x={placed.render.x}
                        y={placed.render.y}
                        textAnchor={placed.render.textAnchor}
                        fill={colors.textDark}
                        style={{ fontSize: fmt.dataLabelFontSize, fontWeight: DOT_LABEL_FONT_WEIGHT }}
                      >
                        {placed.text}
                      </text>
                    )}
                    {showN && (
                      <text
                        x={cx}
                        y={dy + DOT_RADIUS + 10}
                        textAnchor="middle"
                        fill={colors.textMuted}
                        style={{ fontSize: fmt.dataLabelFontSize - 2 }}
                      >
                        n={dot.n}
                      </text>
                    )}
                  </g>
                )
              })}
            </g>
          )
        })}
      </svg>
      {/* Inside the figure, so the page's PNG export and the Canvas capture carry it too. */}
      {labelLayout && labelLayout.shown < labelLayout.total && (
        <p data-hidden-values-note="" className="text-xs text-mm-text-muted mt-1">
          {hiddenValuesNote(labelLayout.shown, labelLayout.total)}
        </p>
      )}
      {logScaleNote}
    </ChartFigure>
  )
}
