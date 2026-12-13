import type { ChartColorPalette, ChartFormatting, DumbbellRow, VariableNMode } from '@/lib/chart-data'
import { DISPLAY_PRECISION } from '@/lib/chart-data'
import { ciLabel } from '@/lib/ci-label'
import { NO_VALUE, undefinedTooltip } from '@/lib/stat-format'
import { estimateTextWidth, positionLabel, truncateToWidth } from '@/lib/chart-text-layout'
import { DOT_LABEL_FONT_WEIGHT } from '@/lib/dumbbell-labels'
import { LANE_BLOCK_GAP, VALUE_COLUMN_INSET, laneNText, nCellFontSize, valueCellWidth, type LaneLayout } from '@/lib/dumbbell-lanes'
import { DotShape } from './DotShape'

/** Space between a lane's name and the plot. */
const NAME_GAP = 10
/** A name never runs left of this. */
const NAME_LEFT_LIMIT = 8
/** The variable's header starts here. */
const HEADER_X = 8
const AXIS_Y_OFFSET = 20
/** A capped interval end: half its height. Clipped ends draw an arrowhead instead (#431). */
const CAP = 4
const ARROW = 5

export interface LaneDot {
  groupValue: string
  value: number | null
  undefinedReason?: string | null
  n: number
  ciLower?: number
  ciUpper?: number
  ciMethod?: string
}

/**
 * The dumbbell drawn in LANES (D2, 2026-12-07e — `lib/dumbbell-lanes.ts` says why and
 * when): per variable, a header, then one line per group — its name at the left, its
 * dot and interval on the line, its value in a column at the right. Every value is
 * printed; a group with no value keeps its lane, "—" in the column, the reason in the
 * tooltip (#1363, and #1431's mark can no longer land on another group's label).
 *
 * Renders the `<svg>` only; `DumbbellChart` owns the figure, the axis maths and the notes.
 */
export function DumbbellLanes(p: {
  rows: DumbbellRow[]
  /** Each row's lanes, in the chart's group order (one per dot the row has). */
  lanes: LaneDot[][]
  layout: LaneLayout
  chartWidth: number
  chartHeight: number
  plotLeft: number
  plotRight: number
  xScale: (v: number) => number
  xMin: number
  xMax: number
  ticks: number[]
  groupValues: string[]
  groupColors: Record<string, string>
  groupTextColors: Record<string, string>
  fmt: ChartFormatting
  colors: ChartColorPalette
  suffix: string
  dotRadius: number
  showCI: boolean
  showGroupN: boolean
  groupNs?: Record<string, number>
  hasVaryingGroupN?: Record<string, boolean>
  showVariableN: VariableNMode
  chartN?: number
}) {
  const { rows, lanes, layout, chartWidth, chartHeight, plotLeft, plotRight, xScale, xMin, xMax, ticks, fmt, colors, suffix, dotRadius } = p
  const valueFont = fmt.dataLabelFontSize
  const nameFont = fmt.labelFontSize
  const valueRight = chartWidth - VALUE_COLUMN_INSET
  const nameRight = plotLeft - NAME_GAP
  const valueText = (v: number) => `${v.toFixed(DISPLAY_PRECISION)}${suffix}`

  const groupName = (gv: string) => {
    const nSuffix = p.showGroupN && p.groupNs?.[gv] != null
      ? ` (n=${p.groupNs[gv]}${p.hasVaryingGroupN?.[gv] ? '*' : ''})`
      : ''
    return gv + nSuffix
  }

  return (
    <svg width="100%" viewBox={`0 0 ${chartWidth} ${chartHeight}`} style={{ maxWidth: chartWidth, fontSize: nameFont }}>
      <title>Dumbbell comparison chart</title>

      {/* Grid lines run through each block's lanes, not its header; a rule parts the blocks. */}
      {layout.blocks.map((b, bi) => (
        <g key={`grid-${rows[bi].metricId}`}>
          {bi > 0 && (
            <line x1={HEADER_X} x2={chartWidth - HEADER_X} y1={b.top - LANE_BLOCK_GAP / 2} y2={b.top - LANE_BLOCK_GAP / 2}
              stroke={colors.grid} strokeWidth={1} />
          )}
          {ticks.map(t => (
            <line key={t} x1={xScale(t)} x2={xScale(t)} y1={b.lanesTop} y2={b.bottom} stroke={colors.grid} strokeWidth={1} />
          ))}
        </g>
      ))}

      <line x1={plotLeft} y1={layout.plotBottom} x2={plotRight} y2={layout.plotBottom} stroke={colors.axis} strokeWidth={1} />
      {ticks.map(t => (
        <text key={t} x={xScale(t)} y={layout.plotBottom + AXIS_Y_OFFSET} textAnchor="middle" fill={colors.text}
          style={{ fontSize: fmt.axisFontSize - 1 }}>
          {t}{suffix}
        </text>
      ))}

      {fmt.referenceLine != null && (
        <g>
          <line x1={xScale(fmt.referenceLine)} y1={layout.plotTop} x2={xScale(fmt.referenceLine)} y2={layout.plotBottom}
            stroke={colors.reference} strokeWidth={1.5} strokeDasharray="4,3" />
          <text x={xScale(fmt.referenceLine)} y={layout.plotTop - 4} textAnchor="middle" fill={colors.textMuted}
            style={{ fontSize: fmt.dataLabelFontSize }}>
            {fmt.referenceLine}
          </text>
        </g>
      )}

      {rows.map((row, ri) => {
        const block = layout.blocks[ri]
        const header = truncateToWidth(row.label, chartWidth - 2 * HEADER_X, nameFont, 600)
        return (
          <g key={row.metricId}>
            <text x={HEADER_X} y={block.headerBaseline} fill={colors.text} style={{ fontSize: nameFont, fontWeight: 600 }}>
              {(header !== row.label || (row.fullLabel && row.fullLabel !== row.label)) && <title>{row.fullLabel || row.label}</title>}
              {header}
            </text>

            {lanes[ri].map((dot, k) => {
              const y = block.laneYs[k]
              const full = groupName(dot.groupValue)
              const name = truncateToWidth(full, nameRight - NAME_LEFT_LIMIT, nameFont, 400)
              const namePos = positionLabel(estimateTextWidth(name, nameFont, 400), nameFont, { x: nameRight, y, side: 'left' })

              if (dot.value == null) {
                const reason = `${dot.groupValue}: ${undefinedTooltip(dot.undefinedReason)}, n = ${dot.n}`
                const mark = positionLabel(estimateTextWidth(NO_VALUE, valueFont, DOT_LABEL_FONT_WEIGHT), valueFont,
                  { x: valueRight, y, side: 'left' })
                return (
                  <g key={dot.groupValue} data-lane={dot.groupValue}>
                    <text x={namePos.render.x} y={namePos.render.y} textAnchor={namePos.render.textAnchor} fill={colors.textMuted}
                      style={{ fontSize: nameFont }}>
                      <title>{reason}</title>
                      {name}
                    </text>
                    <text data-undefined-statistic="" x={mark.render.x} y={mark.render.y} textAnchor={mark.render.textAnchor}
                      fill={colors.textMuted} style={{ fontSize: valueFont }}>
                      <title>{reason}</title>
                      {NO_VALUE}
                    </text>
                  </g>
                )
              }

              const value = dot.value
              const cx = xScale(value)
              const gi = p.groupValues.indexOf(dot.groupValue)
              const hasCI = p.showCI && dot.ciLower != null && dot.ciUpper != null
              const title = hasCI
                ? `${dot.groupValue}: ${valueText(value)}, ${ciLabel(dot.ciMethod)}: [${dot.ciLower!.toFixed(DISPLAY_PRECISION)}${suffix}, ${dot.ciUpper!.toFixed(DISPLAY_PRECISION)}${suffix}], n = ${dot.n}`
                : `${dot.groupValue}: ${valueText(value)}, n = ${dot.n}`
              const vText = valueText(value)
              const nText = laneNText(dot, { showVariableN: p.showVariableN, groupNs: p.groupNs, chartN: p.chartN })
              const cell = positionLabel(valueCellWidth(vText, nText, valueFont, DOT_LABEL_FONT_WEIGHT), valueFont,
                { x: valueRight, y, side: 'left' })

              return (
                <g key={dot.groupValue} data-lane={dot.groupValue}>
                  <title>{title}</title>
                  <text x={namePos.render.x} y={namePos.render.y} textAnchor={namePos.render.textAnchor}
                    fill={p.groupTextColors[dot.groupValue]} style={{ fontSize: nameFont }}>
                    {name !== full && <title>{full}</title>}
                    {name}
                  </text>
                  {hasCI && (() => {
                    const lo = dot.ciLower!
                    const hi = dot.ciUpper!
                    const xLo = xScale(Math.max(lo, xMin))
                    const xHi = xScale(Math.min(hi, xMax))
                    return (
                      <g data-ci="">
                        {/* Solid in a lane: there is no connecting line to tell it from. #431's arrow marks a clipped end.
                            No name of its own: the lane's title already gives the interval, with its method (#1909 b). */}
                        <line x1={xLo} y1={y} x2={xHi} y2={y} stroke={colors.reference} strokeWidth={1.5} />
                        {lo < xMin
                          ? <polygon points={`${xLo},${y} ${xLo + ARROW},${y - ARROW} ${xLo + ARROW},${y + ARROW}`} fill={colors.reference} />
                          : <line x1={xLo} y1={y - CAP} x2={xLo} y2={y + CAP} stroke={colors.reference} strokeWidth={1.5} />}
                        {hi > xMax
                          ? <polygon points={`${xHi},${y} ${xHi - ARROW},${y - ARROW} ${xHi - ARROW},${y + ARROW}`} fill={colors.reference} />
                          : <line x1={xHi} y1={y - CAP} x2={xHi} y2={y + CAP} stroke={colors.reference} strokeWidth={1.5} />}
                      </g>
                    )
                  })()}
                  <DotShape shape={gi} cx={cx} cy={y} r={dotRadius} fill={p.groupColors[dot.groupValue]} />
                  <text data-lane-value="" x={cell.render.x} y={cell.render.y} textAnchor={cell.render.textAnchor} fill={colors.textDark}
                    style={{ fontSize: valueFont }}>
                    <tspan style={{ fontWeight: DOT_LABEL_FONT_WEIGHT }}>{vText}</tspan>
                    {nText && <tspan fill={colors.textMuted} style={{ fontSize: nCellFontSize(valueFont) }}>{` ${nText}`}</tspan>}
                  </text>
                </g>
              )
            })}
          </g>
        )
      })}
    </svg>
  )
}
