import { useMemo, useState } from 'react'
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceLine,
  Text,
  type TextProps,
} from 'recharts'
import { useChartColors } from '@/lib/theme-context'
import type { SaturationResponse } from '@/lib/api'
import type { RechartsTooltipProps } from '@/lib/chart-types'
import { ChartFigure } from '@/components/charts/ChartFigure'
import { SlantedNameStep } from '@/components/charts/SlantedNameStep'
import { estimateTextWidth, LINE_ASCENT_EM, LINE_DESCENT_EM } from '@/lib/chart-text-layout'
import { saturationAxisLabel, saturationCaveat } from '@/lib/saturation-ordering'
import { SATURATION_ANSWERS_NOTE, SATURATION_NO_PASSAGE } from '@/lib/qual-comparison'

interface SaturationCurveProps {
  data: SaturationResponse
  /**
   * #1544 — the selection holds survey questions. REQUIRED, so each mount (the analysis
   * page, the Canvas) decides: the curve walks passages only, and says so when questions
   * sit beside them — the rest of the page counts their answers.
   */
  answersSelected: boolean
  /** Whether the line draws itself in. A Canvas embed is photographed, so it says no (#2082). */
  isAnimationActive?: boolean | 'auto'
}

/** The "Total: N" label: drawn beside the reference line's right end, outside the plot. */
const TOTAL_LABEL_FONT_SIZE = 10
const TOTAL_LABEL_OFFSET = 5

/**
 * #1911 (d) = #1603: the chart's right margin, wide enough for its "Total: N" label.
 *
 * The label sits OUTSIDE the plot, `TOTAL_LABEL_OFFSET` px past the line's end, and the
 * margin was a fixed 24 px — so *"Total: 30"* (about 40 px at 10 px) read *"Tota"* at every
 * width, on screen and in every export (Phase 0 measured it at 1,427 to 368 px and saw it in
 * the Word image). The margin now takes the label's width from the chart-legibility module's
 * calibrated estimate, plus a pixel; it never shrinks below the old 24. Inside the plot was the
 * other option (#1603's Direction), but there it would sit where the curve ends — at the
 * total, on the line, at the right.
 */
function saturationRightMargin(totalLabel: string): number {
  return Math.max(24, Math.ceil(TOTAL_LABEL_OFFSET + estimateTextWidth(totalLabel, TOTAL_LABEL_FONT_SIZE) + 1))
}

/** The source names under the axis: one line each, turned −45°. */
const NAME_FONT_SIZE = 10
const NAME_ANGLE = -45
/** One name's thickness across its line — `slantedTickStep`'s `depth`. */
const NAME_DEPTH = (LINE_ASCENT_EM + LINE_DESCENT_EM) * NAME_FONT_SIZE

function SaturationTooltip({ active, payload, label }: RechartsTooltipProps) {
  if (!active || !payload?.length) return null
  const point = payload[0]?.payload as unknown as SaturationResponse['points'][number] | undefined
  if (!point) return null
  return (
    <div className="bg-mm-surface border rounded shadow-xs px-3 py-2 text-xs max-w-xs">
      <div className="font-medium mb-1 text-mm-text">{label}</div>
      <div className="space-y-0.5 text-mm-text-secondary">
        <div>Cumulative codes: <span className="font-medium text-mm-text">{point.cumulative_unique_codes}</span></div>
        <div>New codes: <span className="font-medium text-mm-text">{point.new_codes_this_source}</span></div>
        {point.new_code_names.length > 0 && (
          <div className="text-mm-text-faint">{point.new_code_names.join(', ')}</div>
        )}
      </div>
    </div>
  )
}

export default function SaturationCurve({ data, answersSelected, isAnimationActive = 'auto' }: SaturationCurveProps) {
  const chartTheme = useChartColors()

  const chartData = useMemo(() => {
    return data.points.map((pt, i) => ({
      ...pt,
      index: i + 1,
      label: pt.source_label.length > 20
        ? pt.source_label.slice(0, 17) + '\u2026'
        : pt.source_label,
    }))
  }, [data.points])

  // #1927: name every `nameStep`-th source, the first always: the vertical bars' rule (D1). A
  // curve is drawn BECAUSE there are many sources, and every name at every width ran into one
  // band. The unnamed sources keep their tick and their point; the tooltip names each.
  const [nameStep, setNameStep] = useState(1)
  const categories = useMemo(() => chartData.map(d => d.label), [chartData])
  const nameWidths = useMemo(() => categories.map(c => estimateTextWidth(c, NAME_FONT_SIZE)), [categories])

  // #1544: every source in scope is a point, coded or not, so no point means no
  // interview, document or clip in the selection (questions alone, say) — said as such,
  // where "No saturation data available." read as a fault.
  if (chartData.length === 0) {
    return <div className="text-center py-16 text-mm-text-muted">{SATURATION_NO_PASSAGE}</div>
  }

  const maxCodes = data.total_unique_codes
  const totalLabel = `Total: ${maxCodes}`

  // #708(i): the x-axis had NO label at all — only rotated source names — so
  // nothing on the chart said that the order is import order and that the curve
  // depends on it. The server names its ordering; this displays it.
  const axisLabel = saturationAxisLabel(data.ordering)
  const caveat = saturationCaveat(data.ordering)

  return (
    <div>
      {/* The caveat goes in the ACCESSIBLE caption too, not just the axis title:
          a screen-reader user never sees an SVG axis label, and they are reading
          the same curve for the same report. */}
      <ChartFigure
        label={
          'Saturation curve showing cumulative unique codes by source'
          + (caveat ? `. ${caveat}` : '')
        }
      >
        <ResponsiveContainer width="100%" height={360}>
          <LineChart
            data={chartData}
            margin={{ top: 8, right: saturationRightMargin(totalLabel), bottom: axisLabel ? 56 : 40, left: 8 }}
          >
            <CartesianGrid stroke={chartTheme.grid} strokeDasharray="3 3" />
            <XAxis
              dataKey="label"
              // recharts' own drawing of a name (its `Text`), for the named sources only.
              tick={(props: TextProps & { index?: number; payload?: { value?: unknown } }) => {
                const { index, payload, ...text } = props
                if (nameStep > 1 && index != null && index % nameStep !== 0) return <g />
                return <Text {...text} fontSize={NAME_FONT_SIZE} fill={chartTheme.text}>{String(payload?.value ?? '')}</Text>
              }}
              axisLine={{ stroke: chartTheme.axis }}
              tickLine={{ stroke: chartTheme.axis }}
              angle={NAME_ANGLE}
              textAnchor="end"
              height={60}
              interval={0}
              label={
                axisLabel
                  ? {
                      value: axisLabel,
                      position: 'insideBottom',
                      offset: -48,
                      style: { fontSize: 11, fill: chartTheme.textMuted },
                    }
                  : undefined
              }
            />
            <YAxis
              tick={{ fontSize: 11, fill: chartTheme.text }}
              axisLine={{ stroke: chartTheme.axis }}
              tickLine={{ stroke: chartTheme.axis }}
              domain={[0, maxCodes + 1]}
              allowDecimals={false}
              label={{
                value: 'Unique Codes',
                angle: -90,
                position: 'insideLeft',
                offset: 0,
                style: { fontSize: 11, fill: chartTheme.textMuted },
              }}
            />
            <Tooltip content={<SaturationTooltip />} />
            <ReferenceLine
              y={maxCodes}
              stroke={chartTheme.textMuted}
              strokeDasharray="5 5"
              label={{
                value: totalLabel,
                position: 'right',
                offset: TOTAL_LABEL_OFFSET,
                style: { fontSize: TOTAL_LABEL_FONT_SIZE, fill: chartTheme.textMuted },
              }}
            />
            <Line
              type="monotone"
              dataKey="cumulative_unique_codes"
              stroke={chartTheme.accent}
              strokeWidth={2}
              dot={{ fill: chartTheme.accent, r: 3 }}
              activeDot={{ r: 5 }}
              isAnimationActive={isAnimationActive}
            />
            <SlantedNameStep categories={categories} widths={nameWidths} depth={NAME_DEPTH} angleDeg={NAME_ANGLE} onStep={setNameStep} />
          </LineChart>
        </ResponsiveContainer>
      </ChartFigure>

      <div className="mt-3 text-xs text-mm-text-muted space-y-1">
        <p>
          {data.total_sources} source{data.total_sources !== 1 ? 's' : ''} analyzed.{' '}
          {data.total_unique_codes} unique {data.category_level ? 'categories' : 'codes'} found.
        </p>
        {answersSelected && <p>{SATURATION_ANSWERS_NOTE}</p>}
        {chartData.length >= 2 && chartData[chartData.length - 1].new_codes_this_source === 0 && (
          <p className="text-emerald-600 dark:text-emerald-400">
            No new codes in the last source — potential saturation reached.
          </p>
        )}
        {/* #708(i): stated NEXT TO the saturation claim above, not only on the
            axis. "Potential saturation reached" is the sentence a reader will
            carry into a report, and it is the one the ordering qualifies. */}
        {caveat && <p className="text-mm-text-faint">{caveat}</p>}
      </div>
    </div>
  )
}
