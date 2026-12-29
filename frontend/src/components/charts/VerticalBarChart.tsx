import { useCallback, useMemo, useState } from 'react'
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ErrorBar,
  ReferenceLine,
  ResponsiveContainer,
  Cell,
} from 'recharts'
import {
  DISPLAY_PRECISION,
  mergeFormatting,
  wrapLabel,
  resolveFrequencyBarColors,
  resolveColorPalette,
  computeLogDomain,
  undefinedGroupsNote,
  chartIsDark,
} from '@/lib/chart-data'
import type { ChartColorPalette } from '@/lib/chart-data'
import { useChartColors } from '@/lib/theme-context'
import { NO_VALUE, undefinedTooltip } from '@/lib/stat-format'
import type {
  BarDatum,
  GroupedFrequencySection,
  GroupedScalarSection,
  ChartFormatting,
  VariableNMode,
  SortOrder,
} from '@/lib/chart-data'
import type { RechartsTooltipProps, RechartsPayloadEntry, ChartDataRow } from '@/lib/chart-types'
import { estimateTextWidth, LINE_ASCENT_EM, LINE_DESCENT_EM } from '@/lib/chart-text-layout'
import { slantedTickDepth, slantedTickReach, type TickLine } from '@/lib/chart-bar-geometry'
import { outlineProps, resolveGroupFills, swatchSize, type SeriesFill } from '@/lib/chart-fills'
import { ChartFigure } from './ChartFigure'
import { sameBarLabelLayout, type BarLabelLayout } from '@/lib/bar-label-layout'
import { BarLabelLayer } from './BarLabelLayer'
import { HiddenValuesNote } from './HiddenValuesNote'
import { FillSwatch, PaintSwatch } from './ChartPatterns'
import { GroupLegend } from './GroupLegend'
import { usePatternPaint } from './usePatternPaint'

interface VerticalBarChartProps {
  /**
   * #522 — render as a HISTOGRAM: bars flush against each other, one colour for
   * the whole distribution, and a hairline separator so adjacent bins stay
   * readable.
   *
   * A histogram is one variable's distribution, so every bar is the SAME series.
   * The categorical path this component was written for encodes two conventions
   * that are wrong here, and both shipped visible before anyone looked: a FIXED
   * `barSize` (24px in a ~195px band — measured at 12% fill, 171px gaps) and a
   * per-LABEL colour (six palette hues across six bins, which reads as six
   * categories). Gaps and hue both mean "these are different things"; in a
   * histogram they are not.
   */
  histogram?: boolean
  frequencyData?: BarDatum[]
  groupedFrequencyData?: GroupedFrequencySection
  groupedScalarData?: GroupedScalarSection[]
  scalarData?: BarDatum[]
  display?: string
  sortOrder?: SortOrder
  showVariableN?: VariableNMode
  showCI?: boolean
  chartN?: number
  formatting?: Partial<ChartFormatting>
  metricType?: string
  responseLabels?: string[]
  groupValues?: string[]
  axisTransform?: 'linear' | 'log'
}

function VBarTooltip({ active, payload }: RechartsTooltipProps) {
  if (!active || !payload?.length) return null
  const d = payload[0].payload
  return (
    <div className="bg-mm-surface border rounded shadow-xs px-3 py-2 text-xs max-w-xs">
      <div className="font-medium mb-1 text-mm-text">{(d._fullLabel as string) || (d.label as string)}</div>
      {/* #1363: a scalar row whose statistic is undefined carries `value: null`. */}
      {d.value === null && (
        <div className="text-mm-text-muted">{NO_VALUE} {undefinedTooltip(d._undefinedReason as string | null | undefined)}</div>
      )}
      {payload.filter((e: RechartsPayloadEntry) => !String(e.dataKey).startsWith('_')).map((entry: RechartsPayloadEntry) => (
        <div key={entry.name} className="flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-sm flex-shrink-0" style={{ backgroundColor: entry.fill || entry.color }} />
          <span className="font-medium">
            {typeof entry.value === 'number' ? entry.value.toFixed(DISPLAY_PRECISION) : entry.value}
            {typeof d._suffix === 'string' && <span className="text-mm-text-faint ml-0.5">{d._suffix}</span>}
          </span>
        </div>
      ))}
      {d.n != null && <div className="text-mm-text-faint mt-1 pt-1 border-t">n = {d.n as number}</div>}
    </div>
  )
}

/** Tooltip for grouped modes — shows group values with individual n */
function GroupedVBarTooltip({ active, payload, label }: RechartsTooltipProps) {
  if (!active || !payload?.length) return null
  return (
    <div className="bg-mm-surface border rounded shadow-xs px-3 py-2 text-xs max-w-xs">
      <div className="font-medium mb-1 text-mm-text">{label}</div>
      {payload.filter((e: RechartsPayloadEntry) => !String(e.dataKey).startsWith('_')).map((entry: RechartsPayloadEntry) => {
        const d = entry.payload
        const n = d[`_n_${entry.dataKey}`] as number | undefined
        return (
          <div key={entry.dataKey} className="flex items-center gap-1.5">
            <PaintSwatch paint={entry.fill || entry.color} />
            <span>
              <span className="font-medium">{entry.name}: </span>
              {/* #1363: an undefined group reads `—` and why, never a blank or a 0. */}
              {typeof entry.value === 'number'
                ? entry.value.toFixed(DISPLAY_PRECISION)
                : entry.value == null
                  ? `${NO_VALUE} ${undefinedTooltip(d[`_undefinedReason_${entry.dataKey}`] as string | null | undefined)}`
                  : entry.value}
              {n != null && <span className="text-mm-text-faint ml-1">(n={n})</span>}
            </span>
          </div>
        )
      })}
    </div>
  )
}

// ── The slanted category names (#1911 (a), (c)) ─────────────────────────
// `renderXTick` draws each name's lines at these baselines, turned by this angle about the
// tick point; `xTickGeometry` reads the same constants, so the axis it sizes is the axis drawn.

/** The angle the names are turned by (`rotate(-35)`). */
const TICK_ANGLE = -35
/** The first line's baseline below the tick point; each further line `axisFontSize + 2` lower. */
const TICK_FIRST_BASELINE = 10
/**
 * MEASURED: recharts puts a tick's point 8 px below the axis line (its `tickSize` 6 plus
 * `tickMargin` 2) — read off three live charts, 2026-12-07d.
 */
const TICK_POINT_OFFSET = 8
/** Space between the deepest name and what is below it (the legend, or the chart's edge). */
const AXIS_PAD = 4
/**
 * The chart's bottom margin. It was 80: the names hung into it under a 30-px axis, and a
 * grouped chart's legend was placed under those 30 px — on the names (#1911 (c)). The axis
 * now takes the names' real depth (`xTickGeometry`), so the margin is only a margin.
 */
const BOTTOM_MARGIN = 8
/** The chart's left margin, as it always was — widened only for a first name that would run off. */
const LEFT_MARGIN = 20
/** recharts' y-axis width here (its default; the plot starts at 80 px with a 20-px margin, measured). */
const Y_AXIS_WIDTH = 60

/** The `(n=…)` line under a category's name, when the chart shows it; else null. */
function nLineFor(row: ChartDataRow | undefined, showVariableN?: VariableNMode, chartN?: number): number | null {
  if (!showVariableN || showVariableN === 'off' || !row) return null
  const n = row.n as number | undefined
  const show = showVariableN === 'all' || (showVariableN === 'differing' && n != null && n !== chartN)
  return show && n != null ? n : null
}

/**
 * How deep the x-axis must be for its slanted names, how wide the left margin must be for the
 * first one, and what the name thinning needs: each category's longest line and the deepest
 * block across its lines. Uses the same lines, baselines and sizes `renderXTick` draws (wrapped
 * at 20 characters, two lines, plus the `(n=…)` line), measured with the module's calibrated
 * width estimate.
 *
 * The left margin: the first name runs down and to the LEFT of its tick, which sits at least
 * `LEFT_MARGIN + Y_AXIS_WIDTH` in (half a band more, not counted — the band is not known until
 * recharts lays the chart out). *"Student Assessments:"* reaches 105 px and was cut at 368 px.
 */
function xTickGeometry(
  chartData: readonly ChartDataRow[],
  fmt: ChartFormatting,
  opts?: { showVariableN?: VariableNMode; chartN?: number },
): { height: number; widths: number[]; depth: number; leftMargin: number } {
  const fs = fmt.axisFontSize
  let deepest = 0
  let block = 0
  let firstReach = 0
  const widths: number[] = []
  for (const row of chartData) {
    const lines: TickLine[] = wrapLabel(String(row.label), 20, 2)
      .map((text, i) => ({ text, fontSize: fs, baseline: TICK_FIRST_BASELINE + i * (fs + 2) }))
    const n = nLineFor(row, opts?.showVariableN, opts?.chartN)
    if (n != null) {
      lines.push({ text: `(n=${n})`, fontSize: fs - 1, baseline: TICK_FIRST_BASELINE + lines.length * (fs + 2) + 2 })
    }
    deepest = Math.max(deepest, slantedTickDepth(lines, TICK_ANGLE, estimateTextWidth))
    if (widths.length === 0) firstReach = slantedTickReach(lines, TICK_ANGLE, estimateTextWidth)
    widths.push(Math.max(0, ...lines.map(l => estimateTextWidth(l.text, l.fontSize))))
    const last = lines[lines.length - 1]
    if (last) {
      block = Math.max(block, last.baseline - TICK_FIRST_BASELINE + LINE_ASCENT_EM * fs + LINE_DESCENT_EM * last.fontSize)
    }
  }
  return {
    height: Math.ceil(TICK_POINT_OFFSET + deepest + AXIS_PAD),
    widths,
    depth: block,
    leftMargin: Math.max(LEFT_MARGIN, Math.ceil(firstReach + 1 - Y_AXIS_WIDTH)),
  }
}

/** X-axis tick renderer with label wrapping, full-text title, and optional N display */
function renderXTick(
  props: Record<string, unknown>,
  fmt: ChartFormatting,
  colors: ChartColorPalette,
  opts?: {
    chartData?: ChartDataRow[]
    showVariableN?: VariableNMode
    chartN?: number
    /** Name every `tickStep`-th category (#1911 (a)); the rest keep their title and marks. */
    tickStep?: number
  },
) {
  const { x, y, payload, index } = props as { x: number; y: number; payload: { value: string }; index?: number }
  const step = opts?.tickStep ?? 1
  const named = step <= 1 || index == null || index % step === 0
  const lines = named ? wrapLabel(payload.value, 20, 2) : []
  const row = opts?.chartData?.find((d) => d.label === payload.value)
  const baseLabel = (row?._fullLabel as string) || payload.value
  // #1363: a scalar row with an undefined statistic draws no bar and so gets no
  // data label; it marks itself above its tick instead. `=== null` on purpose:
  // grouped rows have no `value` key at all (undefined), and are not this case.
  const isUndefined = row != null && row.value === null
  // …and a grouped row lists the groups it has no value for.
  const undefinedGroups = (row?._undefinedGroups as { group: string; reason: string | null }[] | undefined) ?? []
  const fullLabel = isUndefined
    ? `${baseLabel}: ${undefinedTooltip(row._undefinedReason as string | null | undefined)}`
    : undefinedGroups.length > 0
      ? `${baseLabel} — ${undefinedGroups.map(g => `${g.group}: ${undefinedTooltip(g.reason)}`).join('; ')}`
      : baseLabel

  let nLine: React.ReactNode = null
  const n = named ? nLineFor(row, opts?.showVariableN, opts?.chartN) : null
  if (n != null) {
    nLine = (
      <text x={0} y={TICK_FIRST_BASELINE + lines.length * (fmt.axisFontSize + 2) + 2} textAnchor="end" transform={`rotate(${TICK_ANGLE})`} fill={colors.textMuted} style={{ fontSize: fmt.axisFontSize - 1 }}>
        (n={n})
      </text>
    )
  }

  return (
    <g transform={`translate(${x},${y})`}>
      <title>{fullLabel}</title>
      {/* A grouped row's undefined groups are marked in their OWN slots by `BarLabelLayer`
          (#1430: on the tick's centre the mark sat on another group's bar); the title above
          still gives each one's reason. */}
      {isUndefined && (
        <text data-undefined-statistic="" x={0} y={-10} textAnchor="middle" fill={colors.textMuted} style={{ fontSize: fmt.dataLabelFontSize }}>
          {NO_VALUE}
        </text>
      )}
      {lines.map((line: string, i: number) => (
        <text key={i} x={0} y={TICK_FIRST_BASELINE + i * (fmt.axisFontSize + 2)} textAnchor="end" transform={`rotate(${TICK_ANGLE})`} fill={colors.text} style={{ fontSize: fmt.axisFontSize }}>
          {line}
        </text>
      ))}
      {nLine}
    </g>
  )
}

export default function VerticalBarChart({
  frequencyData,
  groupedFrequencyData,
  groupedScalarData,
  scalarData,
  display = 'percentage',
  sortOrder: _sortOrder = 'none',
  showVariableN = 'off',
  showCI = false,
  chartN,
  formatting: fmtProp,
  metricType,
  responseLabels = [],
  groupValues = [],
  axisTransform = 'linear',
  histogram = false,
}: VerticalBarChartProps) {
  const fmt = mergeFormatting(fmtProp)
  const colors = useChartColors()
  const suffix = metricType === 'mean' || metricType === 'domain_aggregate' ? '' : '%'
  const topMargin = fmt.dataLabels === 'outside' ? 30 : 20

  // Determine which data mode to use
  const mode = useMemo(() => {
    if (frequencyData) return 'freq' as const
    if (groupedFrequencyData) return 'grouped_freq' as const
    if (groupedScalarData) return 'grouped_scalar' as const
    if (scalarData) return 'scalar' as const
    return null
  }, [frequencyData, groupedFrequencyData, groupedScalarData, scalarData])

  const isLog = axisTransform === 'log'

  // ── Each group's colour, and its pattern once the colours run out (D3, 2026-12-08) ──
  // `lib/chart-fills.ts` decides them; the bars take `pat.paint(fill)` and `pat.defs` sits inside
  // each grouped arm's <BarChart>, so an image of the chart carries its patterns. The *Patterns*
  // option is read by the grouped arms only — the one-colour arms are not offered it.
  const isDark = chartIsDark(colors)
  const groupFills = useMemo(
    () => resolveGroupFills(groupValues, fmt.colorPalette, fmt.patterns, isDark),
    [groupValues, fmt.colorPalette, fmt.patterns, isDark],
  )
  const groupFillList = useMemo(() => groupValues.map(gv => groupFills[gv]), [groupValues, groupFills])
  // A label inside a grouped bar reads on its group's fill (#1942).
  const groupInsideFill = useCallback((s: number) => groupFillList[s], [groupFillList])
  const pat = usePatternPaint(groupFillList)
  const groupLegend = (
    <GroupLegend
      items={groupValues.map(gv => ({ key: gv, swatch: <FillSwatch fill={groupFills[gv]} size={swatchSize(fmt.patterns, 10)} />, label: gv }))}
      fontSize={fmt.labelFontSize - 1}
      color={colors.text}
      style={{ paddingTop: 8 }}
    />
  )

  // ── Value labels and names, laid out for the whole chart (#1911; D1, 2026-12-07d) ──
  // `BarLabelLayer` sits inside each arm's <BarChart>, places every value label at once and
  // reports what it showed and how many names fit; the chart says what it could not show.
  const [labelLayout, setLabelLayout] = useState<BarLabelLayout | null>(null)
  const onLabelLayout = useCallback((next: BarLabelLayout) => {
    setLabelLayout(prev => (sameBarLabelLayout(prev, next) ? prev : next))
  }, [])
  const tickStep = labelLayout?.tickStep ?? 1
  const labelMode = fmt.dataLabels === 'none' ? 'none' : fmt.dataLabels === 'inside' ? 'inside' : 'outside'
  // Inside the figure, so the page's PNG / SVG export and the Canvas capture carry it too.
  const hiddenNote = labelLayout ? <HiddenValuesNote shown={labelLayout.shown} total={labelLayout.total} /> : null
  const labelLayer = (
    chartData: readonly ChartDataRow[],
    series: ReadonlyArray<ReadonlyArray<number | null | undefined>>,
    labelSuffix: string,
    names: { widths: readonly number[]; depth: number },
    extra: {
      barSize?: number
      barCategoryGap?: number | string
      whiskers?: ReadonlyArray<ReadonlyArray<readonly [number, number] | null | undefined>>
      /** The bar a label sits inside: each arm answers from what it draws (#1942). */
      insideFill: (series: number, index: number) => SeriesFill | string
      missing?: ReadonlyArray<ReadonlyArray<boolean>>
    },
  ) => (
    <BarLabelLayer
      categories={chartData.map(d => String(d.label))}
      series={series}
      barSize={'barSize' in extra ? extra.barSize : fmt.barSize}
      barCategoryGap={extra.barCategoryGap}
      mode={labelMode}
      fontSize={fmt.dataLabelFontSize}
      color={colors.text}
      insideFill={extra.insideFill}
      format={v => `${v.toFixed(DISPLAY_PRECISION)}${labelSuffix}`}
      whiskers={extra.whiskers}
      missing={extra.missing}
      missingColor={colors.textMuted}
      names={{ ...names, angleDeg: TICK_ANGLE }}
      onLayout={onLabelLayout}
    />
  )
  /** A grouped row's undefined groups (#1363), as `renderXTick` reads them for its title. */
  const undefinedGroupsOf = (row: ChartDataRow) =>
    (row._undefinedGroups as { group: string; reason: string | null }[] | undefined) ?? []
  /**
   * #1430: an undefined group whose "—" found no room in its slot (bars squeezed narrower than
   * the dash) is named under the chart instead — never dropped, and never drawn on a neighbour.
   */
  const unplacedNote = (chartData: readonly ChartDataRow[]) => {
    const unplaced = labelLayout?.unplacedMissing ?? []
    if (unplaced.length === 0) return null
    const text = undefinedGroupsNote(unplaced.flatMap(({ index, series }) => {
      const row = chartData[index]
      const g = row ? undefinedGroupsOf(row).find(u => u.group === groupValues[series]) : undefined
      return row && g ? [{ group: `${String(row.label)}, ${g.group}`, reason: g.reason }] : []
    }))
    return text ? <p data-undefined-statistic="" className="text-xs text-mm-text-muted mt-1">{text}</p> : null
  }
  /** A bar's CI whisker in data units, from the `[below, above]` offsets its `<ErrorBar>` draws. */
  const whiskerOf = (value: unknown, ciError: unknown): readonly [number, number] | null =>
    typeof value === 'number' && Array.isArray(ciError) ? [value - (ciError[0] as number), value + (ciError[1] as number)] : null

  // Shared Y-axis domain builder (value axis)
  const buildYDomain = (isPercentage: boolean, values?: number[]) => {
    if (isLog && values) {
      const logDom = computeLogDomain(values)
      return logDom ?? undefined
    }
    if (fmt.xAxisMin != null || fmt.xAxisMax != null) {
      return [fmt.xAxisMin ?? 'auto', fmt.xAxisMax ?? 'auto'] as [number | 'auto', number | 'auto']
    }
    return isPercentage ? [0, 100] as [number, number] : undefined
  }

  // ── Frequency mode (single question) ────────────────────────────────
  if (mode === 'freq' && frequencyData) {
    // One colour under the default palette, as the horizontal chart (D3's second half, 2026-12-08).
    const barColors = resolveFrequencyBarColors(
      frequencyData.map(d => d.label),
      fmt.colorPalette,
      fmt.customColors,
    )
    // Declared BEFORE chartData, which reads it — a `const` referenced from an
    // earlier line is a temporal-dead-zone throw at runtime, and neither tsc
    // nor the unit suite caught it. The live re-check did.
    const histogramFill = resolveColorPalette(fmt.colorPalette)[0] ?? '#3b82f6'
    const chartData = frequencyData.map(d => ({
      label: d.label,
      _fullLabel: d.label,
      // #1412: `d.value` is null when nobody answered — `renderXTick` marks it.
      value: display === 'count' ? (d.count ?? 0) : d.value,
      _undefinedReason: d.undefinedReason,
      n: d.n,
      _suffix: display === 'count' ? '' : '%',
      // #522: one series, one colour — the palette's first hue, so the palette
      // picker still chooses WHICH colour without reintroducing six of them.
      fill: histogram ? histogramFill : (barColors[d.label] || '#3b82f6'),
      _ciError: showCI && d.value != null && d.ciLower != null && d.ciUpper != null
        ? [d.value - d.ciLower, d.ciUpper - d.value]
        : undefined,
    }))
    const yDomain = buildYDomain(display !== 'count')
    const ticks = xTickGeometry(chartData, fmt, { showVariableN, chartN })

    return (
      // #1408: a histogram is captioned as one, with its bin count — this branch
      // is the only one that renders `histogram`.
      <ChartFigure
        label={histogram ? 'Histogram' : 'Vertical bar chart'}
        count={histogram ? chartData.length : undefined}
        countNoun="bins"
      >
        <ResponsiveContainer width="100%" height={360}>
          {/* #522: `barCategoryGap={0}` AND no `barSize` — BOTH are needed, and
              measurement is what settled the order. A code read blamed recharts'
              default 10% category gap; the live rects were 24px in a ~195px
              band, so the fixed `barSize` was ~88% of the whitespace and the
              category gap the rounding error. Dropping `barSize` alone would
              still leave a visible 10% gutter. */}
          <BarChart
            data={chartData}
            margin={{ top: topMargin, right: 20, bottom: BOTTOM_MARGIN, left: ticks.leftMargin }}
            barCategoryGap={histogram ? 0 : undefined}
          >
            <CartesianGrid stroke={colors.grid} vertical={false} />
            <XAxis
              dataKey="label"
              tick={(props: Record<string, unknown>) => renderXTick(props, fmt, colors, { chartData, showVariableN, chartN, tickStep })}
              axisLine={{ stroke: colors.axis }}
              tickLine={false}
              interval={0}
              height={ticks.height}
            />
            <YAxis
              tick={{ fontSize: fmt.axisFontSize, fill: colors.text }}
              axisLine={{ stroke: colors.axis }}
              domain={yDomain}
            />
            <Tooltip content={<VBarTooltip />} />
            {fmt.referenceLine != null && (
              <ReferenceLine y={fmt.referenceLine} stroke={colors.textMuted} strokeDasharray="3 3" />
            )}
            <Bar
              dataKey="value"
              barSize={histogram ? undefined : fmt.barSize}
              isAnimationActive={false}
            >
              {chartData.map((entry, index) => (
                <Cell
                  key={index}
                  fill={entry.fill}
                  // Flush bars need a hairline or adjacent bins merge into one
                  // block. `grid` rather than a background colour: it is the same
                  // token the gridlines use, so the divider reads as chart
                  // furniture and is theme-aware in both modes.
                  stroke={histogram ? colors.grid : undefined}
                  strokeWidth={histogram ? 1 : undefined}
                />
              ))}
              {showCI && (
                <ErrorBar dataKey="_ciError" width={4} strokeWidth={1.5} stroke={colors.textDark} isAnimationActive={false} />
              )}
            </Bar>
            {labelLayer(chartData, [chartData.map(d => d.value)], display === 'count' ? '' : '%', ticks, {
              barSize: histogram ? undefined : fmt.barSize,
              barCategoryGap: histogram ? 0 : undefined,
              whiskers: [chartData.map(d => whiskerOf(d.value, d._ciError))],
              insideFill: (_, i) => chartData[i].fill,
            })}
          </BarChart>
        </ResponsiveContainer>
        {hiddenNote}
      </ChartFigure>
    )
  }

  // ── Scalar ungrouped ────────────────────────────────────────────────
  if (mode === 'scalar' && scalarData) {
    // #1757 AQ-6: a bar with no variable-group colour takes the palette's FIRST colour —
    // one series, one colour, the histogram's rule (#522) — so *Color palette* chooses
    // which colour, where it changed nothing. The default palette's first colour is the
    // blue these bars always drew, so an existing figure looks exactly as it did.
    const seriesFill = resolveColorPalette(fmt.colorPalette)[0] ?? '#3b82f6'
    const allData = scalarData.map(d => ({
      label: d.label,
      _fullLabel: d.fullLabel || d.label,
      value: d.value,
      _undefinedReason: d.undefinedReason,
      n: d.n,
      _suffix: suffix,
      fill: d.color || seriesFill,
      _ciError: showCI && d.value != null && d.ciLower != null && d.ciUpper != null
        ? [d.value - d.ciLower, d.ciUpper - d.value]
        : undefined,
    }))
    // #1363: an undefined row stays on the axis (marked) and is not a value "≤ 0".
    const chartData = isLog ? allData.filter(d => d.value == null || d.value > 0) : allData
    const logExcluded = allData.length - chartData.length
    const yDomain = buildYDomain(false, chartData.flatMap(d => (d.value == null ? [] : [d.value])))
    const ticks = xTickGeometry(chartData, fmt, { showVariableN, chartN })

    return (
      <ChartFigure label="Vertical bar chart">
        {isLog && logExcluded > 0 && (
          <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 dark:text-amber-400 dark:bg-amber-950/30 dark:border-amber-800 rounded px-2 py-1 mb-2">
            {logExcluded} value{logExcluded > 1 ? 's' : ''} ≤ 0 excluded from log scale
          </div>
        )}
        <ResponsiveContainer width="100%" height={360}>
          <BarChart data={chartData} margin={{ top: topMargin, right: 20, bottom: BOTTOM_MARGIN, left: ticks.leftMargin }}>
            <CartesianGrid stroke={colors.grid} vertical={false} />
            <XAxis
              dataKey="label"
              tick={(props: Record<string, unknown>) => renderXTick(props, fmt, colors, { chartData, showVariableN, chartN, tickStep })}
              axisLine={{ stroke: colors.axis }}
              tickLine={false}
              interval={0}
              height={ticks.height}
            />
            <YAxis
              tick={{ fontSize: fmt.axisFontSize, fill: colors.text }}
              axisLine={{ stroke: colors.axis }}
              domain={yDomain}
              {...(isLog && yDomain ? { scale: 'log', allowDataOverflow: true } : {})}
            />
            <Tooltip content={<VBarTooltip />} />
            {fmt.referenceLine != null && (
              <ReferenceLine y={fmt.referenceLine} stroke={colors.textMuted} strokeDasharray="3 3" />
            )}
            <Bar dataKey="value" barSize={fmt.barSize} isAnimationActive={false}>
              {chartData.map((entry, index) => (
                <Cell key={index} fill={entry.fill} />
              ))}
              {showCI && (
                <ErrorBar dataKey="_ciError" width={4} strokeWidth={1.5} stroke={colors.textDark} isAnimationActive={false} />
              )}
            </Bar>
            {labelLayer(chartData, [chartData.map(d => d.value)], suffix, ticks, {
              whiskers: [chartData.map(d => whiskerOf(d.value, d._ciError))],
              insideFill: (_, i) => chartData[i].fill,
            })}
          </BarChart>
        </ResponsiveContainer>
        {hiddenNote}
        {isLog && (
          <div className="text-[11px] text-mm-text-faint mt-1 text-right">Log scale</div>
        )}
      </ChartFigure>
    )
  }

  // ── Grouped scalar ──────────────────────────────────────────────────
  if (mode === 'grouped_scalar' && groupedScalarData && groupValues.length > 0) {
    const allValues: number[] = []
    const chartData = groupedScalarData.map(section => {
      const entry: ChartDataRow = {
        label: section.metricName,
        _fullLabel: section.metricFullLabel || section.metricName,
      }
      const undefinedGroups: { group: string; reason: string | null }[] = []
      entry._undefinedGroups = undefinedGroups
      for (const g of section.groups) {
        entry[g.groupValue] = g.value
        entry[`_undefinedReason_${g.groupValue}`] = g.undefinedReason
        entry[`_n_${g.groupValue}`] = g.n
        if (g.value == null) { // #1363: no bar, no interval, no axis pull
          undefinedGroups.push({ group: g.groupValue, reason: g.undefinedReason ?? null })
          continue
        }
        if (showCI && g.ciLower != null && g.ciUpper != null) {
          entry[`_ciError_${g.groupValue}`] = [g.value - g.ciLower, g.ciUpper - g.value]
        }
        if (isLog && g.value > 0) allValues.push(g.value)
        else if (!isLog) allValues.push(g.value)
      }
      return entry
    })
    const logExcludedScalar = isLog ? groupedScalarData.reduce((acc, s) => acc + s.groups.filter(g => g.value != null && g.value <= 0).length, 0) : 0
    const yDomain = buildYDomain(false, isLog ? allValues : undefined)
    // #1757 AQ-8: *Data labels* drew nothing on a grouped vertical bar — the layer draws them.
    const ticks = xTickGeometry(chartData, fmt, { showVariableN, chartN })

    return (
      <ChartFigure label="Vertical grouped bar chart">
        {isLog && logExcludedScalar > 0 && (
          <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 dark:text-amber-400 dark:bg-amber-950/30 dark:border-amber-800 rounded px-2 py-1 mb-2">
            {logExcludedScalar} value{logExcludedScalar > 1 ? 's' : ''} ≤ 0 excluded from log scale
          </div>
        )}
        <ResponsiveContainer width="100%" height={360}>
          <BarChart data={chartData} margin={{ top: topMargin, right: 20, bottom: BOTTOM_MARGIN, left: ticks.leftMargin }}>
            {pat.defs}
            <CartesianGrid stroke={colors.grid} vertical={false} />
            <XAxis
              dataKey="label"
              tick={(props: Record<string, unknown>) => renderXTick(props, fmt, colors, { chartData, showVariableN, chartN, tickStep })}
              axisLine={{ stroke: colors.axis }}
              tickLine={false}
              interval={0}
              height={ticks.height}
            />
            <YAxis
              tick={{ fontSize: fmt.axisFontSize, fill: colors.text }}
              axisLine={{ stroke: colors.axis }}
              domain={yDomain}
              {...(isLog && yDomain ? { scale: 'log', allowDataOverflow: true } : {})}
            />
            <Tooltip content={<GroupedVBarTooltip />} />
            <Legend content={() => groupLegend} />
            {fmt.referenceLine != null && (
              <ReferenceLine y={fmt.referenceLine} stroke={colors.textMuted} strokeDasharray="3 3" />
            )}
            {groupValues.map(gv => (
              <Bar key={gv} dataKey={gv} fill={pat.paint(groupFills[gv])} {...outlineProps(groupFills[gv])} barSize={fmt.barSize} isAnimationActive={false}>
                {showCI && <ErrorBar dataKey={`_ciError_${gv}`} width={4} strokeWidth={1.5} stroke={colors.textDark} isAnimationActive={false} />}
              </Bar>
            ))}
            {labelLayer(chartData, groupValues.map(gv => chartData.map(r => r[gv] as number | null | undefined)), suffix, ticks, {
              whiskers: groupValues.map(gv => chartData.map(r => whiskerOf(r[gv], r[`_ciError_${gv}`]))),
              insideFill: groupInsideFill,
              // #1430: each undefined group's "—" in its own slot.
              missing: groupValues.map(gv => chartData.map(r => undefinedGroupsOf(r).some(g => g.group === gv))),
            })}
          </BarChart>
        </ResponsiveContainer>
        {hiddenNote}
        {unplacedNote(chartData)}
        {isLog && (
          <div className="text-[11px] text-mm-text-faint mt-1 text-right">Log scale</div>
        )}
      </ChartFigure>
    )
  }

  // ── Grouped frequency ───────────────────────────────────────────────
  if (mode === 'grouped_freq' && groupedFrequencyData) {
    const labels = (groupedFrequencyData.groups[0]?.bars?.length ?? 0) > 0
      ? groupedFrequencyData.groups[0].bars.map(b => b.label)
      : responseLabels
    const chartData = labels.map(label => {
      const entry: ChartDataRow = { label, _fullLabel: label }
      for (const g of groupedFrequencyData.groups) {
        const bar = g.bars.find(b => b.label === label)
        // #1412: a group with no result here, or nobody answering, draws NO
        // bar (null); a group with answers that chose none of this is a real 0.
        entry[g.groupValue] = bar == null && g.bars.length === 0
          ? null
          : display === 'count' ? (bar?.count ?? 0) : (g.undefinedStatistic ? null : (bar?.value ?? 0))
        entry[`_undefinedReason_${g.groupValue}`] = g.undefinedReason
        entry[`_n_${g.groupValue}`] = bar?.n
      }
      return entry
    })
    const yDomain = buildYDomain(display !== 'count')
    // #1757 AQ-8: *Data labels* drew nothing on a grouped vertical frequency bar — the layer draws them.
    const ticks = xTickGeometry(chartData, fmt)
    // #1412 — the groups nobody answered, said once in text above the bars
    // (a per-tick mark would repeat on every category and sit on another
    // group's bar — #1430).
    const undefinedNote = display === 'count' ? null : undefinedGroupsNote(
      groupedFrequencyData.groups
        .filter(g => g.undefinedStatistic)
        .map(g => ({ group: g.groupValue, reason: g.undefinedReason })),
    )

    return (
      <ChartFigure label="Vertical grouped frequency bar chart">
        {undefinedNote && (
          <div data-undefined-statistic="" className="text-xs text-mm-text-muted mb-1">{undefinedNote}</div>
        )}
        <ResponsiveContainer width="100%" height={360}>
          <BarChart data={chartData} margin={{ top: topMargin, right: 20, bottom: BOTTOM_MARGIN, left: ticks.leftMargin }}>
            {pat.defs}
            <CartesianGrid stroke={colors.grid} vertical={false} />
            <XAxis
              dataKey="label"
              tick={(props: Record<string, unknown>) => renderXTick(props, fmt, colors, { tickStep })}
              axisLine={{ stroke: colors.axis }}
              tickLine={false}
              interval={0}
              height={ticks.height}
            />
            <YAxis
              tick={{ fontSize: fmt.axisFontSize, fill: colors.text }}
              axisLine={{ stroke: colors.axis }}
              domain={yDomain}
            />
            <Tooltip content={<GroupedVBarTooltip />} />
            <Legend content={() => groupLegend} />
            {fmt.referenceLine != null && (
              <ReferenceLine y={fmt.referenceLine} stroke={colors.textMuted} strokeDasharray="3 3" />
            )}
            {groupValues.map(gv => (
              <Bar key={gv} dataKey={gv} fill={pat.paint(groupFills[gv])} {...outlineProps(groupFills[gv])} barSize={fmt.barSize} isAnimationActive={false} />
            ))}
            {labelLayer(chartData, groupValues.map(gv => chartData.map(r => r[gv] as number | null | undefined)), display === 'count' ? '' : '%', ticks, {
              insideFill: groupInsideFill,
            })}
          </BarChart>
        </ResponsiveContainer>
        {hiddenNote}
      </ChartFigure>
    )
  }

  return null
}
