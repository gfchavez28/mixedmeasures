/**
 * A dumbbell's LANES — one line per group inside each variable's block (#1889, #1431;
 * the chart-legibility build, Phase 3, decision D2, 2026-12-07e: *"Yes that works for
 * D2"*).
 *
 * 🔴 **Why lanes.** The dumbbell drew every group of a variable on one 56-px row: nine
 * schools put nine dashed 95 % intervals on top of one another, labels on other groups'
 * dots and on the next row's labels, and four colours × four shapes made three schools
 * the same purple circle (#1889). Two groups WITH intervals failed too: when the dots
 * are apart, both intervals lie on the one centre line, so neither end can be read. A
 * lane gives each group its own line — its name at the left, its dot and interval on
 * the line, its value in a column at the right — the forest-plot layout research
 * readers know. Measured on the example (Phase 3's D2 sheets): the nine-school
 * comparison printed 5 of 9 values, three variables × nine schools 7 of 27; with lanes
 * every value prints and no interval shares a line.
 *
 * **D2's rule** (`dumbbellUsesLanes`): lanes from three groups, and at two groups when
 * intervals are drawn. Only two groups without intervals (the classic dumbbell, which
 * reads cleanly) and a single group keep the one-line row.
 *
 * ⚠️ **What a lane gives up:** the connecting line (a dumbbell's bar has nothing to join
 * across lanes) and the legend (every lane is named). The chart grows taller with the
 * groups — 3 × 9 is 748 px at its full 700-px width (288 before).
 *
 * Everything here is in the chart's own SVG units (its `viewBox` is 700 wide).
 */
import type { VariableNMode } from './chart-data'
import { estimateTextWidth, lineHeight, LINE_ASCENT_EM } from './chart-text-layout'

/** D2: does a dumbbell with this many groups give each its own lane? */
export function dumbbellUsesLanes(groupCount: number, intervalsDrawn: boolean): boolean {
  return groupCount >= 3 || (groupCount === 2 && intervalsDrawn)
}

/** Space above the first block: room for a reference line's label (drawn 4 px above the plot). */
export const LANE_TOP_PADDING = 24
/** Space between one variable's block and the next (a rule is drawn in its middle). */
export const LANE_BLOCK_GAP = 10
/** Below the last lane: the axis line sits this far under it. */
export const LANE_AXIS_GAP = 4
/** The space a value column keeps from the chart's right edge, and from the plot. */
export const VALUE_COLUMN_INSET = 6
export const VALUE_COLUMN_GAP = 12
/** The plot's right margin when the values are short — the one-line chart's own. */
export const MIN_RIGHT_MARGIN = 50

export interface LaneFonts {
  /** The group names and the variable header. */
  labelFontSize: number
  /** The values in the right-hand column. */
  valueFontSize: number
  dotRadius: number
}

/**
 * One lane's height: whichever is tallest of a name's line, a value's line and a dot,
 * plus room to breathe — 22 px at the default 12-px text. A lane is never shorter than
 * what it holds, so lanes cannot overlap at any font size the formatting allows.
 */
export function laneHeight(f: LaneFonts): number {
  const tallest = Math.max(lineHeight(f.labelFontSize), lineHeight(f.valueFontSize), 2 * f.dotRadius)
  return Math.ceil(tallest + 6)
}

/** The variable's header line above its lanes — 22 px at the default 12-px text, like a lane. */
export function headerHeight(f: LaneFonts): number {
  return Math.ceil(lineHeight(f.labelFontSize) + 6)
}

export interface LaneBlock {
  /** The block's top: its header's line box starts here. */
  top: number
  /** The header's baseline. */
  headerBaseline: number
  /** Where the lanes start (the grid lines run from here to `bottom`). */
  lanesTop: number
  /** Each lane's centre line, in the block's group order. */
  laneYs: number[]
  /** The bottom of the last lane. */
  bottom: number
}

export interface LaneLayout {
  blocks: LaneBlock[]
  laneHeight: number
  /** The plot's top (reference lines start here) and its axis line. */
  plotTop: number
  plotBottom: number
}

/** Lay out one block per variable, `laneCounts[i]` lanes in block `i`, top to bottom. */
export function layoutLanes(laneCounts: readonly number[], f: LaneFonts): LaneLayout {
  const h = laneHeight(f)
  const head = headerHeight(f)
  // The header's line box starts 3 px into its block and ends above the first lane's line box.
  const ascent = LINE_ASCENT_EM * f.labelFontSize
  let cursor = LANE_TOP_PADDING
  const blocks = laneCounts.map(count => {
    const top = cursor
    const lanesTop = top + head
    const laneYs = Array.from({ length: count }, (_, k) => lanesTop + k * h + h / 2)
    const bottom = lanesTop + count * h
    cursor = bottom + LANE_BLOCK_GAP
    return { top, headerBaseline: top + 3 + ascent, lanesTop, laneYs, bottom }
  })
  const last = blocks.length > 0 ? blocks[blocks.length - 1].bottom : LANE_TOP_PADDING
  return { blocks, laneHeight: h, plotTop: LANE_TOP_PADDING, plotBottom: last + LANE_AXIS_GAP }
}

/**
 * The plot's right margin when the values stand in a column: wide enough for the
 * widest value (and its `n`, when one is shown) with `VALUE_COLUMN_GAP` before it and
 * `VALUE_COLUMN_INSET` after — never narrower than the one-line chart's margin.
 */
export function valueColumnMargin(cellWidths: readonly number[]): number {
  const widest = Math.max(0, ...cellWidths)
  return Math.max(MIN_RIGHT_MARGIN, Math.ceil(widest + VALUE_COLUMN_GAP + VALUE_COLUMN_INSET))
}

/** The width of a value cell: the value at the column's weight, then its `n` when shown. */
export function valueCellWidth(
  value: string,
  nText: string | null,
  valueFontSize: number,
  valueFontWeight: number,
): number {
  const v = estimateTextWidth(value, valueFontSize, valueFontWeight)
  return nText == null ? v : v + estimateTextWidth(` ${nText}`, nCellFontSize(valueFontSize), 400)
}

/**
 * The `n` a lane prints beside its value, or null — the one-line chart's per-question rule
 * (*Show n*: every value, or only where it differs from the group's or the chart's n). A lane
 * has room for it whatever the jitter, so it never suppresses it the way a crowded row did.
 */
export function laneNText(
  dot: { groupValue: string; n: number },
  opts: { showVariableN: VariableNMode; groupNs?: Record<string, number>; chartN?: number },
): string | null {
  const refN = opts.groupNs?.[dot.groupValue] ?? opts.chartN
  const shows = opts.showVariableN === 'all' || (opts.showVariableN === 'differing' && refN != null && dot.n !== refN)
  return shows ? `n=${dot.n}` : null
}

/** The `n` beside a value is drawn two sizes smaller, as the one-line chart draws its `n`. */
export function nCellFontSize(valueFontSize: number): number {
  return valueFontSize - 2
}
