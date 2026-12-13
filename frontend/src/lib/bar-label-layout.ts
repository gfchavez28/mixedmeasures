/**
 * What `components/charts/BarLabelLayer.tsx` reports, and the room a horizontal bar chart keeps
 * for its labels (the chart-legibility build, Phase 3 step 3, 2026-12-08c). Kept out of the
 * component's file so that file exports only components (fast refresh).
 */
import { useEffect } from 'react'
import { estimateTextWidth } from '@/lib/chart-text-layout'

/** What the layer decided, reported to the chart so it can say so and thin its names. */
export interface BarLabelLayout {
  /** Value labels drawn, and value labels the chart has (one per drawn bar). */
  shown: number
  total: number
  /** Name every `tickStep`-th category (1 = every one). */
  tickStep: number
  /** #1430: the undefined groups whose "—" found no room in their slot — the chart names them. */
  unplacedMissing: ReadonlyArray<{ index: number; series: number }>
}

/** What a layer that draws nothing reports: no value labels, every name. */
export const NO_BAR_LABELS: BarLabelLayout = { shown: 0, total: 0, tickStep: 1, unplacedMissing: [] }

/**
 * #1963: a label layer that leaves takes its count with it. A figure drawn as several sections
 * (`useSectionLabelLayouts`) keeps each section's report until it is replaced, and a section
 * can stop drawing while its key stays: every answer hidden, every group hidden, no row left.
 * Without this, "N of M values shown" under the figure kept counting it. The layer is what
 * stops, whatever the reason, so the layer withdraws its report: when it unmounts, and when it
 * starts reporting somewhere else (the new reporter then hears its layout in the same commit).
 */
export function useWithdrawLayoutOnLeave(onLayout: ((layout: BarLabelLayout) => void) | undefined): void {
  useEffect(() => {
    if (!onLayout) return
    return () => onLayout(NO_BAR_LABELS)
  }, [onLayout])
}

/** Do two layouts say the same thing? (A chart keeps its state when they do.) */
export function sameBarLabelLayout(a: BarLabelLayout | null, b: BarLabelLayout): boolean {
  return a != null && a.shown === b.shown && a.total === b.total && a.tickStep === b.tickStep &&
    a.unplacedMissing.length === b.unplacedMissing.length &&
    a.unplacedMissing.every((m, i) => m.index === b.unplacedMissing[i].index && m.series === b.unplacedMissing[i].series)
}

/** recharts' default gap between the bars of one category (`barGap`). */
export const BAR_GAP = 4
/** The height recharts gives an x axis under horizontal bars (its default `height`). */
export const X_AXIS_HEIGHT = 30

/**
 * The band one category needs to draw `groups` bars side by side at `barSize`, with recharts'
 * gaps between them and `pad` around them.
 *
 * ⚠️ **Why it exists (found 2026-12-08c, building Phase 3 step 3).** recharts SHRINKS every bar
 * of a band they do not fit (gaps first, then each bar to 90 % of an equal share —
 * `chart-bar-geometry.ts::rechartsBarSlots`). The grouped horizontal charts sized a band as
 * `groups × barSize + 16`, without the gaps, and the comparison grouped bar sized its chart
 * without its x axis: three groups asked for 20-px bars and drew 13.8-px ones, too thin for a
 * 12-px label's 15-px line, so `BarLabelLayer` could place no label inside them (the old
 * renderers drew them over the bar's edges). A band this tall keeps the bars at their size.
 */
export function groupedBandHeight(groups: number, barSize: number, pad: number = 16): number {
  return groups * barSize + Math.max(0, groups - 1) * BAR_GAP + pad
}

/** Horizontal bars: a label outside starts this far past its bar's end — where it always was. */
export const H_OUTSIDE_OFFSET = 4
/** Between a value and its muted `(n=…)`. */
export const NOTE_GAP = 4

/** The width of a value and its muted note (weight 400) drawn as one run. */
export function labelRunWidth(value: string, note: string | null | undefined, fontSize: number, fontWeight: number): number {
  const v = value ? estimateTextWidth(value, fontSize, fontWeight) : 0
  if (!note) return v
  return (value ? v + NOTE_GAP : 0) + estimateTextWidth(note, fontSize, 400)
}

/**
 * The right margin a horizontal bar chart needs for its labels outside: the widest run (a
 * value and its `(n=…)`) past its offset, and never less than `floor` — the margin the chart
 * always had, so a chart whose labels fit keeps its look. A fixed 70 px cut a long run off at
 * the chart's edge, and the layer now hides a label that does not fit, so the room is made.
 */
export function horizontalLabelMargin(
  runs: ReadonlyArray<{ value: string; note?: string | null }>,
  fontSize: number,
  fontWeight: number,
  floor: number,
): number {
  let widest = 0
  for (const r of runs) widest = Math.max(widest, labelRunWidth(r.value, r.note, fontSize, fontWeight))
  return widest > 0 ? Math.max(floor, Math.ceil(H_OUTSIDE_OFFSET + widest + 4)) : floor
}
