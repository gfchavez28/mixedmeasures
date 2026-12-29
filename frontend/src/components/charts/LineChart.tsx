import { useMemo, useState } from 'react'
import {
  ComposedChart,
  Line,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ErrorBar,
  ReferenceLine,
  ResponsiveContainer,
} from 'recharts'
import {
  DISPLAY_PRECISION,
  mergeFormatting,
  wrapLabel,
  resolveGroupColors,
  resolveColorPalette,
  computeLogDomain,
  formatScalar,
  chartIsDark,
} from '@/lib/chart-data'
import { groupPalette, inkOr, lineStyle as groupLineStyle, type LineMarker } from '@/lib/chart-fills'
import { estimateTextWidth, LINE_ASCENT_EM, LINE_DESCENT_EM } from '@/lib/chart-text-layout'
import { slantedTickDepth, slantedTickReach, type TickLine } from '@/lib/chart-bar-geometry'
import { LineSwatch, MarkerShape } from './ChartPatterns'
import { GroupLegend } from './GroupLegend'
import { SlantedNameStep } from './SlantedNameStep'
import { ciCaveat, ciQualifier } from '@/lib/ci-label'
import { useChartColors } from '@/lib/theme-context'
import { undefinedTooltip } from '@/lib/stat-format'

/** #1363 — a cell of the sr-only table: the value, or `—` and why. */
function lineCellText(value: unknown, reason: unknown): string {
  return typeof value === 'number'
    ? formatScalar(value)
    : `${formatScalar(null)} ${undefinedTooltip(reason as string | null | undefined)}`
}
import type {
  LineChartData,
  ChartFormatting,
  VariableNMode,
} from '@/lib/chart-data'
import type { RechartsTooltipProps, RechartsPayloadEntry, ChartDataRow } from '@/lib/chart-types'
import { ChartFigure } from './ChartFigure'

function CustomDot({ cx, cy, fill, shape, size }: { cx: number | null; cy: number | null; fill: string; shape: LineMarker; size: number }) {
  // #1363 — recharts passes `cy = null` for an undefined point (`value: null`). Draw
  // nothing: a circle without `cy` lands on the SVG's top edge, reading as a value
  // above the scale, and the other shapes build `NaN` points. The `—` is in the table.
  if (cx == null || cy == null || !Number.isFinite(cx) || !Number.isFinite(cy)) return null
  return <MarkerShape marker={shape} cx={cx} cy={cy} r={size} fill={fill} />
}

// ── The x-axis names (#1912 (b)(c)) ──────────────────────────────────────────
// Each name is drawn by the tick below: up to two lines of 20 characters, anchored at their END
// on the tick and turned −35°, the vertical bars' geometry (`VerticalBarChart`'s constants, Phase 2).
// The axis was recharts' default 30 px deep, so the legend below it sat on the names (3 overlaps at
// 1,427 px, 9 at 368, and through them in the Word image); and the first name ran past the chart's
// left edge (*"ent Assessments: Pre_Score"*). The axis is now as deep as the deepest name, and the
// left margin as wide as the first name's reach.
const TICK_ANGLE = -35
const TICK_FIRST_BASELINE = 10
/** The tick's point sits this far below the plot (recharts' tick offset + size). */
const TICK_POINT_OFFSET = 8
const AXIS_PAD = 4
const LEFT_MARGIN = 20
const Y_AXIS_WIDTH = 60
/** The plot's height before the legend takes its rows — what the chart drew before #1912. */
const PLOT_HEIGHT = 170
const TOP_MARGIN = 20
const BOTTOM_MARGIN = 8

function tickLines(label: string, fontSize: number): TickLine[] {
  return wrapLabel(label, 20, 2).map((text, i) => ({ text, fontSize, baseline: TICK_FIRST_BASELINE + i * (fontSize + 2) }))
}

/**
 * How deep the x-axis must be, and how wide the left margin, for every name to be drawn whole —
 * and, for #1929's thinning, each name's longest line and the thickest name block across its lines
 * (`slantedTickStep`'s `widths` and `depth`, as `VerticalBarChart` measures them).
 */
function lineTickGeometry(labels: readonly string[], fontSize: number): { height: number; leftMargin: number; widths: number[]; depth: number } {
  let deepest = 0
  let block = 0
  const widths: number[] = []
  for (const label of labels) {
    const lines = tickLines(label, fontSize)
    deepest = Math.max(deepest, slantedTickDepth(lines, TICK_ANGLE, estimateTextWidth))
    widths.push(Math.max(0, ...lines.map(l => estimateTextWidth(l.text, l.fontSize))))
    const last = lines[lines.length - 1]
    if (last) block = Math.max(block, last.baseline - TICK_FIRST_BASELINE + (LINE_ASCENT_EM + LINE_DESCENT_EM) * fontSize)
  }
  const firstReach = labels.length > 0 ? slantedTickReach(tickLines(labels[0], fontSize), TICK_ANGLE, estimateTextWidth) : 0
  return {
    height: Math.ceil(TICK_POINT_OFFSET + deepest + AXIS_PAD),
    leftMargin: Math.max(LEFT_MARGIN, Math.ceil(firstReach + 1 - Y_AXIS_WIDTH)),
    widths,
    depth: block,
  }
}

interface LineChartComponentProps {
  data: LineChartData
  showCI?: boolean
  showErrorBand?: boolean
  lineStyle?: 'connected' | 'markers'
  showVariableN?: VariableNMode
  showGroupN?: boolean
  chartN?: number
  groupNs?: Record<string, number>
  formatting?: Partial<ChartFormatting>
  metricType?: string
  axisTransform?: 'linear' | 'log'
}

function LineTooltip({ active, payload, label }: RechartsTooltipProps) {
  if (!active || !payload?.length) return null
  return (
    <div className="bg-mm-surface border rounded shadow-xs px-3 py-2 text-xs max-w-xs">
      <div className="font-medium mb-1 text-mm-text">{label}</div>
      {payload
        .filter((entry: RechartsPayloadEntry) => entry.dataKey && !String(entry.dataKey).startsWith('_band_'))
        .map((entry: RechartsPayloadEntry) => {
          const point = entry.payload
          const groupKey = entry.dataKey
          const n = (point[`_n_${groupKey}`] ?? point._n) as number | undefined
          const ciLower = (point[`_ciLower_${groupKey}`] ?? point._ciLower) as number | undefined
          const ciUpper = (point[`_ciUpper_${groupKey}`] ?? point._ciUpper) as number | undefined
          const ciMethod = (point[`_ciMethod_${groupKey}`] ?? point._ciMethod) as string | undefined
          return (
            <div key={entry.name} className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ backgroundColor: entry.color || entry.stroke }} />
              <span className="text-mm-text-secondary">{entry.name}:</span>
              <span className="font-medium">
                {lineCellText(entry.value, point[`_undefinedReason_${groupKey}`] ?? point._undefinedReason)}
              </span>
              {n != null && <span className="text-mm-text-faint">(n={n})</span>}
              {ciLower != null && ciUpper != null && (
                <span className="text-mm-text-faint" title={ciCaveat(ciMethod)}>
                  [{ciLower.toFixed(DISPLAY_PRECISION)}, {ciUpper.toFixed(DISPLAY_PRECISION)}]
                  {/* #715 — see GroupedScalarBarChart: a bare range must say what
                      kind it is, and the vocabulary lives in ONE place. */}
                  {ciQualifier(ciMethod)}
                </span>
              )}
            </div>
          )
        })}
    </div>
  )
}

export default function LineChartComponent({
  data,
  showCI = false,
  showErrorBand = false,
  lineStyle = 'connected',
  showVariableN: _showVariableN = 'off',
  showGroupN = false,
  chartN: _chartN,
  groupNs,
  formatting: fmtProp,
  metricType,
  axisTransform = 'linear',
}: LineChartComponentProps) {
  const fmt = mergeFormatting(fmtProp)
  const colors = useChartColors()
  const { series, xLabels } = data
  const isLog = axisTransform === 'log'
  const isGrouped = series.length > 1 || (series.length === 1 && series[0].groupValue != null)

  const groupValues = useMemo(() =>
    series.filter(s => s.groupValue != null).map(s => s.groupValue as string),
  [series])

  // Under *Black and white* every group's line, dots and band are ink. The *Patterns* option is
  // offered on a GROUPED line chart only, and only the grouped arm reads it (`groupColors`,
  // `styleOf`): one line, in `ungroupedColor`, has nothing to tell apart.
  const isDark = chartIsDark(colors)
  const patterns = fmt.patterns
  const groupColors = useMemo(() => {
    if (!isGrouped) return {}
    const own = resolveGroupColors(groupValues, fmt.colorPalette)
    if (patterns !== 'bw') return own
    return Object.fromEntries(groupValues.map(gv => [gv, inkOr(own[gv], 'bw', isDark)]))
  }, [isGrouped, groupValues, fmt.colorPalette, patterns, isDark])
  // #1912 (a), D3 (2026-12-08): a marker per group, and a dashed line once its colour comes round
  // again — under the *Patterns* option, a dash of its own from the first group.
  const paletteLength = groupPalette(fmt.colorPalette).length
  const styleOf = (gi: number) => groupLineStyle(gi, paletteLength, patterns)
  const ticks = useMemo(() => lineTickGeometry(xLabels, fmt.axisFontSize), [xLabels, fmt.axisFontSize])
  // #1929: name every `nameStep`-th variable, the first always — the vertical bars' rule (D1). In
  // a 640 window, six long wrapped names ran into their neighbours. The unnamed keep their point
  // and their `<title>`; the tooltip names each.
  const [nameStep, setNameStep] = useState(1)
  // #1757 AQ-6: the ungrouped line takes a variable group's colour, else the palette's
  // first — it was a fixed blue, so *Color palette* changed nothing here.
  const ungroupedColor = series[0]?.points[0]?.color || resolveColorPalette(fmt.colorPalette)[0] || '#3b82f6'

  // Build recharts-compatible flat data: one entry per X label
  const chartData = useMemo(() => {
    return xLabels.map((label, i) => {
      const entry: ChartDataRow = { label, _fullLabel: label }

      if (!isGrouped) {
        const point = series[0]?.points[i]
        if (point) {
          // #1363: `null` is a GAP in the line (recharts' default
          // `connectNulls={false}`), never a point at zero.
          entry.value = point.value
          entry._undefinedReason = point.undefinedReason
          entry._n = point.n
          entry._ciLower = point.ciLower
          entry._ciUpper = point.ciUpper
          entry._ciMethod = point.ciMethod
          if (point.value != null && point.ciLower != null && point.ciUpper != null) {
            entry._ciError = [point.value - point.ciLower, point.ciUpper - point.value]
            entry._band_value = [point.ciLower, point.ciUpper]
          }
        }
      } else {
        for (const s of series) {
          const gv = s.groupValue!
          const point = s.points[i]
          if (point) {
            entry[gv] = point.value
            entry[`_undefinedReason_${gv}`] = point.undefinedReason
            entry[`_n_${gv}`] = point.n
            entry[`_ciLower_${gv}`] = point.ciLower
            entry[`_ciUpper_${gv}`] = point.ciUpper
            entry[`_ciMethod_${gv}`] = point.ciMethod
            if (point.value != null && point.ciLower != null && point.ciUpper != null) {
              entry[`_ciError_${gv}`] = [point.value - point.ciLower, point.ciUpper - point.value]
              entry[`_band_${gv}`] = [point.ciLower, point.ciUpper]
            }
          }
        }
      }
      return entry
    })
  }, [xLabels, series, isGrouped])

  // Log scale: collect all positive values for domain computation
  const logDomain = useMemo(() => {
    if (!isLog) return null
    const values: number[] = []
    for (const s of series) {
      for (const p of s.points) {
        if (p.value != null && p.value > 0) values.push(p.value)
      }
    }
    return computeLogDomain(values)
  }, [isLog, series])

  const logExcludedCount = useMemo(() => {
    if (!isLog) return 0
    let count = 0
    for (const s of series) {
      for (const p of s.points) {
        if (p.value != null && p.value <= 0) count++ // #1363: undefined is not "≤ 0"
      }
    }
    return count
  }, [isLog, series])

  const yDomain = isLog && logDomain
    ? logDomain
    : fmt.xAxisMin != null || fmt.xAxisMax != null
      ? [fmt.xAxisMin ?? 'auto', fmt.xAxisMax ?? 'auto'] as [number | 'auto', number | 'auto']
      : undefined

  const suffix = metricType === 'mean' || metricType === 'domain_aggregate' ? '' : '%'
  const markersOnly = lineStyle === 'markers'

  return (
    <ChartFigure label="Line chart" count={chartData.length} countNoun="points">
      {isLog && logExcludedCount > 0 && (
        <div className="text-xs text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded px-2 py-1 mb-2">
          {logExcludedCount} value{logExcludedCount > 1 ? 's' : ''} ≤ 0 excluded from log scale
        </div>
      )}
      <ResponsiveContainer width="100%" height={TOP_MARGIN + PLOT_HEIGHT + BOTTOM_MARGIN + ticks.height}>
        <ComposedChart data={chartData} margin={{ top: TOP_MARGIN, right: 30, bottom: BOTTOM_MARGIN, left: ticks.leftMargin }}>
          <CartesianGrid stroke={colors.grid} />
          <XAxis
            dataKey="label"
            tick={(props: Record<string, unknown>) => {
              const { x, y, payload, index } = props as { x: number; y: number; payload: { value: string }; index?: number }
              const named = nameStep <= 1 || index == null || index % nameStep === 0
              const lines = named ? tickLines(payload.value, fmt.axisFontSize) : []
              return (
                <g transform={`translate(${x},${y})`}>
                  <title>{payload.value}</title>
                  {lines.map((line, i) => (
                    <text key={i} x={0} y={line.baseline} textAnchor="end" transform={`rotate(${TICK_ANGLE})`} fill={colors.text} style={{ fontSize: fmt.axisFontSize }}>
                      {line.text}
                    </text>
                  ))}
                </g>
              )
            }}
            axisLine={{ stroke: colors.axis }}
            tickLine={false}
            interval={0}
            height={ticks.height}
          />
          <YAxis
            tick={{ fontSize: fmt.axisFontSize, fill: colors.text }}
            axisLine={{ stroke: colors.axis }}
            domain={yDomain}
            tickFormatter={v => `${v}${suffix}`}
            {...(isLog && logDomain ? { scale: 'log', allowDataOverflow: true } : {})}
          />
          <Tooltip content={<LineTooltip />} />

          {fmt.referenceLine != null && (
            <ReferenceLine y={fmt.referenceLine} stroke={colors.textMuted} strokeDasharray="3 3" />
          )}

          {/* Error bands (rendered before lines so they appear behind) */}
          {showCI && showErrorBand && !isGrouped && (
            <Area
              dataKey="_band_value"
              type="linear"
              fill={ungroupedColor}
              fillOpacity={0.12}
              stroke="none"
              isAnimationActive={false}
            />
          )}
          {showCI && showErrorBand && isGrouped && groupValues.map(gv => (
            <Area
              key={`band_${gv}`}
              dataKey={`_band_${gv}`}
              type="linear"
              fill={groupColors[gv]}
              fillOpacity={0.12}
              stroke="none"
              isAnimationActive={false}
            />
          ))}

          {/* Lines */}
          {!isGrouped && (
            <Line
              dataKey="value"
              type="linear"
              stroke={ungroupedColor}
              strokeWidth={markersOnly ? 0 : 2}
              dot={(props: Record<string, unknown>) => {
                const { cx, cy } = props as { cx: number; cy: number }
                return <CustomDot cx={cx} cy={cy} fill={ungroupedColor} shape="circle" size={fmt.pointSize} />
              }}
              activeDot={{ r: fmt.pointSize + 2 }}
              isAnimationActive={false}
            >
              {showCI && !showErrorBand && (
                <ErrorBar dataKey="_ciError" width={4} strokeWidth={1.5} stroke={colors.textDark} isAnimationActive={false} />
              )}
            </Line>
          )}
          {isGrouped && groupValues.map((gv, gi) => (
            <Line
              key={gv}
              dataKey={gv}
              name={gv}
              type="linear"
              stroke={groupColors[gv]}
              strokeWidth={markersOnly ? 0 : 2}
              strokeDasharray={styleOf(gi).dash}
              dot={(props: Record<string, unknown>) => {
                const { cx, cy } = props as { cx: number; cy: number }
                return <CustomDot cx={cx} cy={cy} fill={groupColors[gv]} shape={styleOf(gi).marker} size={fmt.pointSize} />
              }}
              activeDot={{ r: fmt.pointSize + 2 }}
              isAnimationActive={false}
            >
              {showCI && !showErrorBand && (
                <ErrorBar dataKey={`_ciError_${gv}`} width={4} strokeWidth={1.5} stroke={colors.textDark} isAnimationActive={false} />
              )}
            </Line>
          ))}

          <SlantedNameStep categories={xLabels} widths={ticks.widths} depth={ticks.depth} angleDeg={TICK_ANGLE} onStep={setNameStep} />

          {isGrouped && (
            <Legend
              content={() => (
                <GroupLegend
                  fontSize={fmt.labelFontSize - 1}
                  color={colors.text}
                  style={{ paddingTop: 8 }}
                  items={groupValues.map((gv, gi) => ({
                    key: gv,
                    // #1434: the swatch draws the line's own dash and marker.
                    swatch: <LineSwatch color={groupColors[gv]} marker={styleOf(gi).marker} dash={styleOf(gi).dash} line={!markersOnly} />,
                    label: gv,
                    after: showGroupN && groupNs?.[gv] != null
                      ? <span style={{ color: colors.textMuted }}>(n={groupNs[gv]})</span>
                      : undefined,
                  }))}
                />
              )}
            />
          )}
        </ComposedChart>
      </ResponsiveContainer>
      {isLog && (
        <div className="text-[11px] text-mm-text-faint mt-1 text-right">Log scale</div>
      )}

      {/* sr-only data table */}
      <table className="sr-only">
        <caption>Line chart data</caption>
        <thead>
          <tr>
            <th>Variable</th>
            {isGrouped ? groupValues.map(gv => <th key={gv}>{gv}</th>) : <th>Value</th>}
          </tr>
        </thead>
        <tbody>
          {chartData.map((d: ChartDataRow, i: number) => (
            <tr key={i}>
              <td>{d.label as string}</td>
              {isGrouped
                ? groupValues.map(gv => <td key={gv}>{lineCellText(d[gv], d[`_undefinedReason_${gv}`])}</td>)
                : <td>{lineCellText(d.value, d._undefinedReason)}</td>
              }
            </tr>
          ))}
        </tbody>
      </table>
    </ChartFigure>
  )
}
