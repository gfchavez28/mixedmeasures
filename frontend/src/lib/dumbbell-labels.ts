/**
 * Where a dumbbell's inline value labels go — the single-line dumbbell's half of the
 * chart (#787, #1889, #1431). Since D2 (the chart-legibility build, Phase 3,
 * 2026-12-07e) a dumbbell draws ONE line per variable only for two groups without
 * intervals, or for one group; anything more gets a lane per group
 * (`dumbbell-lanes.ts`), whose values sit in a column and are never hidden.
 *
 * 🔴 **The history this replaced, kept because it keeps recurring.** #428(c) hid a
 * row's labels behind a PROXY (`isJittered && dots > 5`), which never fired on the
 * four-group repro that printed `65.5665.7.4`. #787 measured the labels instead, per
 * LABEL, and hid BOTH of a colliding pair. Phase 1 (2026-12-07c) gave it the measured
 * font, and found the old over-wide estimate had been standing in for a test nobody
 * wrote — labels against the other groups' DOTS. Phase 3 hands every label to the
 * shared `placeLabels` with the whole chart's marks: one label of a pair keeps its
 * place, the other tries the far side of its dot before it is hidden, and the chart
 * counts what it hid and says so (`hiddenValuesNote`).
 *
 * ⚠️ **The chart's whole set of labels is placed at once**, not row by row: a label
 * below one row's lower dot and a label above the next row's upper dot can meet
 * across the boundary — the three-group chart printed *"67.0"* on *"71.0"* that way
 * (Phase 3's before-sweep).
 *
 * ⚠️ **A label stays inside the plot's width.** A dot at the axis's start would centre
 * its label half in the name gutter, on the row's name or #1431's "Group —" mark; the
 * label slides right until it clears the gutter, still above or below its own dot.
 */
import type { LabelPosition, LabelRequest, Mark } from './chart-text-layout'
import { estimateTextWidth } from './chart-text-layout'

/**
 * The weight the dumbbell draws its value labels in. The renderer and the width
 * estimate both read it, so a bolder label cannot be judged at a lighter width.
 */
export const DOT_LABEL_FONT_WEIGHT = 600

/** Space required between a dumbbell label and any other label or mark (#787's). */
export const DOT_LABEL_GAP = 3

/**
 * Space between a dot's edge and its label's line box, above or below it. ⚠️ Never less
 * than `DOT_LABEL_GAP`: a label sits this far above its OWN dot, so a neighbour's dot at
 * the same height is the same distance away — at 2 px against a 3-px gap, two unjittered
 * dots blocked each other's labels on both sides and the row printed no values at all
 * (found by this file's component test, 2026-12-07e).
 */
export const DOT_LABEL_OFFSET = DOT_LABEL_GAP

/** Space between a dot's edge and a label beside it (a middle dot of a jittered row). */
const DOT_LABEL_SIDE_OFFSET = 4

export interface DotRowGeometry {
  /** Identifies the row; each label's key is `${row}:${dot index}`. */
  row: string | number
  /** Each dot's x centre, in dot order. */
  pixelXs: readonly number[]
  /** Vertical jitter per dot; all zeros when the row did not jitter. */
  jitterOffsets: readonly number[]
  /** The row's centre line. */
  baseY: number
  dotRadius: number
}

export const dotLabelKey = (row: string | number, i: number) => `${row}:${i}`

/**
 * The box each dot's marker occupies, owned by that dot's label (a label is never
 * judged against its own dot). Every marker shape — circle, square, triangle,
 * diamond — fits the square of side `2 * dotRadius` centred on the dot.
 */
export function dotMarks(g: DotRowGeometry): Mark[] {
  return g.pixelXs.map((cx, i) => {
    const cy = g.baseY + g.jitterOffsets[i]
    return {
      left: cx - g.dotRadius, top: cy - g.dotRadius, right: cx + g.dotRadius, bottom: cy + g.dotRadius,
      owner: dotLabelKey(g.row, i),
    }
  })
}

/**
 * One label request per dot. The ladder mirrors the jitter spread: the topmost dot
 * labels above (then below), the bottommost below (then above), a dot between them to
 * its right; an unjittered row labels above, then below. Priority is the VALUE, larger
 * first — D1's rule for the bars (2026-12-07d), so the two charts thin alike.
 *
 * `plotLeft` / `plotRight` keep a label above or below its dot inside the plot's width:
 * its centre slides inward until the whole label clears the edge.
 */
export function dotLabelRequests(params: DotRowGeometry & {
  /** Formatted label text per dot, in dot order. */
  texts: readonly string[]
  /** The value each label prints — its priority. */
  values: readonly number[]
  fontSize: number
  /** Default: `DOT_LABEL_FONT_WEIGHT`, the weight the chart draws. */
  fontWeight?: number
  plotLeft: number
  plotRight: number
}): LabelRequest[] {
  const { row, texts, values, pixelXs, jitterOffsets, baseY, dotRadius, fontSize, plotLeft, plotRight } = params
  const fontWeight = params.fontWeight ?? DOT_LABEL_FONT_WEIGHT
  const isJittered = jitterOffsets.some(o => o !== 0)
  const minOffset = Math.min(...jitterOffsets)
  const maxOffset = Math.max(...jitterOffsets)

  return texts.map((text, i) => {
    const cy = baseY + jitterOffsets[i]
    const width = estimateTextWidth(text, fontSize, fontWeight)
    const half = width / 2
    const x = Math.min(Math.max(pixelXs[i], plotLeft + half), plotRight - half)
    const above: LabelPosition = { x, y: cy - dotRadius, side: 'above', offset: DOT_LABEL_OFFSET }
    const below: LabelPosition = { x, y: cy + dotRadius, side: 'below', offset: DOT_LABEL_OFFSET }
    let positions: LabelPosition[]
    if (!isJittered || texts.length < 2 || jitterOffsets[i] === minOffset) positions = [above, below]
    else if (jitterOffsets[i] === maxOffset) positions = [below, above]
    else positions = [{ x: pixelXs[i] + dotRadius, y: cy, side: 'right', offset: DOT_LABEL_SIDE_OFFSET }]
    return { key: dotLabelKey(row, i), text, fontSize, fontWeight, priority: values[i], positions }
  })
}
