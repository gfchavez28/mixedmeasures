/**
 * A bar chart's value labels, laid out for the WHOLE chart at once — and how many of its
 * slanted category names fit (the chart-legibility build, Phase 2, 2026-12-07d; #1911 (a), (b)).
 * Since Phase 3 step 3 (2026-12-08c) it lays out HORIZONTAL bars too (`bars="horizontal"`):
 * every bar chart's value labels are drawn here, so a label's room is judged in one place.
 *
 * 🔴 **Why the labels are not drawn by recharts.** A `<Bar label>` renderer is called once
 * per bar and cannot see its neighbours, so it printed labels on one another: 43 overlapping
 * pairs on the 44-bar chart at 928 px, and grouped bars at ANY width (24-px bars at a 28-px
 * pitch under 30-px labels). On horizontal bars it could not see the bar's own CI whisker
 * either: the label started 4 px past the bar's end, and the whisker ran on through it (the
 * comparison grouped bar, Phase 0). This layer sits inside the `<BarChart>`, reads where every
 * bar is from the scales recharts exports (`lib/chart-bar-geometry.ts`, measured equal to the
 * drawn bars), and places every label through `lib/chart-text-layout.ts::placeLabels`.
 *
 * **The rule (D1, the developer's decision, 2026-12-07d — *"the recommendation for D1
 * works"*):** labels that do not all fit upright all turn sideways together (`ladder:
 * 'together'`); a label with no room turned may still stand upright (a 100 % bar touching
 * the plot's top); where even that does not fit, a label stands only where it clears every
 * other label and every bar but its own — larger values placed first — and the chart says
 * under itself how many values it shows (`lib/chart-text-layout.ts::hiddenValuesNote`, from
 * the counts this layer reports), in the app and in every export.
 *
 * **Horizontal bars, the same rule turned on its side (2026-12-08c, stated, not asked):** a
 * label outside starts 4 px past the bar's end — or past its whisker's end, so the whisker no
 * longer runs through it — with a muted `(n=…)` after it where the chart shows one, measured
 * as one run; where the plot ends there (a negative bar reaching the axis's start), it stands
 * across the bar's base instead, as D1 puts a vertical bar's below-zero label above its base;
 * a label inside ends 6 px in from the bar's end, or, where the whisker crosses
 * that place, starts 6 px in from the bar's base. A label is never turned on a horizontal bar
 * (it already reads along the bar). One that fits nowhere is hidden and COUNTED — the old
 * renderers' `width > 40` guesses hid it silently.
 *
 * **#1430 — an undefined group's "—" (vertical bars, 2026-12-08c).** A grouped bar whose group
 * has no value draws no bar, and the "—" that says so was drawn on the category's centre —
 * on another group's bar. It now stands in its OWN slot, just off the base, placed first; one
 * that finds no room there is reported (`unplacedMissing`) and the chart lists it instead.
 *
 * ⚠️ **What it cannot see:** the real font (the width estimate is measured, not read), and
 * anything not passed in as a mark. The picture is still checked in a real browser.
 */
import { Fragment, useEffect } from 'react'
import {
  DefaultZIndexes, useChartHeight, useChartWidth, usePlotArea, useXAxisInverseScale, useXAxisScale,
  useYAxisInverseScale, useYAxisScale, ZIndexLayer,
} from 'recharts'
import {
  LINE_DESCENT_EM, placeLabels, type Box, type LabelPosition, type LabelRequest, type Mark,
} from '@/lib/chart-text-layout'
import {
  barBaseValue, barSlotSpan, horizontalBarBoxes, slantedTickStep, valueAxisDomain, verticalBarBoxes,
} from '@/lib/chart-bar-geometry'
import { H_OUTSIDE_OFFSET, labelRunWidth, NOTE_GAP, useWithdrawLayoutOnLeave, type BarLabelLayout } from '@/lib/bar-label-layout'
import { insideLabelPaint, labelBackingRect, type SeriesFill } from '@/lib/chart-fills'
import { NO_VALUE } from '@/lib/stat-format'

/** Space between a turned or below-the-bar label and its bar, in px. */
const LABEL_OFFSET = 3
/** The CI whisker's cap is 4 px wide (`<ErrorBar width={4}>`), centred on the bar. */
const WHISKER_HALF_WIDTH = 2
/** Horizontal bars: a label inside ends (or starts) this far in from the bar's end (or base). */
const H_INSIDE_INSET = 6
/** Between an undefined group's "—" and the bars' base. */
const MISSING_OFFSET = 3

type Series<T> = ReadonlyArray<ReadonlyArray<T>>

export interface BarLabelLayerProps {
  /** Which way the bars grow: up from the x axis (default), or along it (recharts' `layout="vertical"`). */
  bars?: 'vertical' | 'horizontal'
  /** The category axis's categories, in order (the `dataKey="label"` values). */
  categories: readonly string[]
  /** One array of values per `<Bar>`, in drawing order, indexed like `categories`. */
  series: Series<number | null | undefined>
  /** The bars' `barSize` (absent: recharts shares the band out). */
  barSize?: number
  /** The chart's `barCategoryGap` (the histogram's is 0). */
  barCategoryGap?: number | string
  /** Where value labels go; `none` draws none (the layer still reports `tickStep`, and draws `notes` and `missing`). */
  mode: 'outside' | 'inside' | 'none'
  fontSize: number
  /** The value labels' weight. Absent: 500 inside, 400 outside (the vertical bars' look). */
  fontWeight?: number
  /** The colour of a label above or below its bar. */
  color: string
  /**
   * The fill of the bar at (series, index) — a label INSIDE it takes the colour that reads on
   * that ground, black or white, with a halo of the ground over a pattern
   * (`chart-fills.ts::insideLabelPaint`). Asked per BAR, because one series can hold bars of many
   * colours (an answer's own colour, a code's), and required: a fixed white washed out on every
   * light bar (#1942).
   */
  insideFill: (series: number, index: number) => SeriesFill | string
  format: (value: number) => string
  /** Each bar's CI as `[lower, upper]` in data units, shaped like `series` — a whisker is a mark. */
  whiskers?: Series<readonly [number, number] | null | undefined>
  /**
   * Horizontal bars: a muted note after each value (`(n=…)`), shaped like `series`. Outside, it
   * is drawn and judged with its value as one run; inside or with labels off, it stands alone
   * past the bar's end. A note is not a value: it is never counted.
   */
  notes?: Series<string | null | undefined>
  noteColor?: string
  /** Vertical bars, #1430: `true` where a group's statistic is undefined (no bar) — its "—" goes in its slot. */
  missing?: Series<boolean>
  missingColor?: string
  /** The slanted names: each category's longest line, the block's depth, the angle. */
  names?: { widths: readonly number[]; depth: number; angleDeg: number }
  onLayout?: (layout: BarLabelLayout) => void
}

type LabelKind =
  | { kind: 'value'; series: number; index: number; note: string | null }
  | { kind: 'note'; series: number }
  | { kind: 'missing'; series: number; index: number }

export function BarLabelLayer({
  bars = 'vertical', categories, series, barSize, barCategoryGap, mode, fontSize, fontWeight, color, insideFill,
  format, whiskers, notes, noteColor, missing, missingColor, names, onLayout,
}: BarLabelLayerProps) {
  const horizontal = bars === 'horizontal'
  const xScale = useXAxisScale()
  const yScale = useYAxisScale()
  const plot = usePlotArea()
  const xInverse = useXAxisInverseScale()
  const yInverse = useYAxisInverseScale()
  const chartWidth = useChartWidth()
  const chartHeight = useChartHeight()
  const valueDomain = horizontal ? valueAxisDomain(xInverse, plot, 'x') : valueAxisDomain(yInverse, plot, 'y')

  let labels: ReturnType<typeof placeLabels>['labels'] = []
  const kindOf = new Map<string, LabelKind>()
  /** #1983 — an inside value label's bar: its backing is held inside it. */
  const barOf = new Map<string, Box>()
  let shown = 0
  let total = 0
  let tickStep = 1
  const unplacedMissing: { index: number; series: number }[] = []
  const ready = xScale != null && yScale != null && plot != null && valueDomain != null
  const valueWeight = fontWeight ?? (mode === 'inside' ? 500 : 400)

  if (ready) {
    if (!horizontal && names && categories.length > 1) {
      // Every band is the same width on a category axis; read the first one.
      const first = new Set(categories).size !== categories.length ? 0 : categories[0]
      const start = xScale(first, { position: 'start' })
      const end = xScale(first, { position: 'end' })
      if (start != null && end != null) {
        tickStep = slantedTickStep({ widths: names.widths, depth: names.depth, pitch: end - start, angleDeg: names.angleDeg })
      }
    }

    const valueScale = horizontal ? xScale : yScale
    const base = barBaseValue(valueDomain)
    const marks: Mark[] = []
    const requests: LabelRequest[] = []

    // #1430: an undefined group's "—", in its own slot just off the base, placed before any value.
    if (!horizontal && missing) {
      const basePx = valueScale(Math.abs(base) < 1e-9 ? 0 : base)
      // Bars that hang from the plot's top (an axis wholly below 0) leave their slots BELOW the base.
      const side = valueDomain[0] < 0 && valueDomain[1] <= 0 ? 'below' : 'above'
      missing.forEach((flags, s) => flags.forEach((isMissing, index) => {
        if (!isMissing || basePx == null) return
        const slot = barSlotSpan({ categories, index, seriesCount: series.length, series: s, categoryScale: xScale, barSize, barCategoryGap })
        if (!slot) return
        const key = `m:${s}:${index}`
        kindOf.set(key, { kind: 'missing', series: s, index })
        requests.push({
          key, text: NO_VALUE, fontSize, priority: Number.POSITIVE_INFINITY,
          positions: [{ x: (slot.start + slot.end) / 2, y: basePx, side, offset: MISSING_OFFSET }],
        })
      }))
    }

    const boxes = horizontal
      ? horizontalBarBoxes({ categories, series, xScale, yScale, xDomain: valueDomain, barSize, barCategoryGap })
      : verticalBarBoxes({ categories, series, xScale, yScale, yDomain: valueDomain, barSize, barCategoryGap })
    // An upright label keeps the baseline it always had, 6 px above its bar.
    const uprightOffset = 6 - LINE_DESCENT_EM * fontSize
    for (const bar of boxes) {
      const key = `${bar.series}:${bar.index}`
      marks.push({ left: bar.left, top: bar.top, right: bar.right, bottom: bar.bottom, owner: key })
      const cx = (bar.left + bar.right) / 2
      const cy = (bar.top + bar.bottom) / 2
      // A bar that runs the other way from its base (a negative mean) is labelled past its far end.
      const reversed = bar.value < base
      let reach: Box = { left: bar.left, top: bar.top, right: bar.right, bottom: bar.bottom }
      const ci = whiskers?.[bar.series]?.[bar.index]
      if (ci) {
        const ps = ci.map(v => valueScale(v)).filter((v): v is number => v != null && Number.isFinite(v))
        if (ps.length === 2) {
          const whisker: Box = horizontal
            ? { left: Math.min(...ps), right: Math.max(...ps), top: cy - WHISKER_HALF_WIDTH, bottom: cy + WHISKER_HALF_WIDTH }
            : { left: cx - WHISKER_HALF_WIDTH, right: cx + WHISKER_HALF_WIDTH, top: Math.min(...ps), bottom: Math.max(...ps) }
          marks.push(whisker) // unowned: no label, its own included, may sit on a whisker
          reach = {
            left: Math.min(reach.left, whisker.left), right: Math.max(reach.right, whisker.right),
            top: Math.min(reach.top, whisker.top), bottom: Math.max(reach.bottom, whisker.bottom),
          }
        }
      }
      const note = notes?.[bar.series]?.[bar.index] ?? null
      const within: Box = { left: bar.left, top: bar.top, right: bar.right, bottom: bar.bottom }

      if (mode !== 'none') {
        let positions: LabelPosition[]
        if (horizontal) {
          if (mode === 'inside') {
            // In from the bar's end; where the whisker crosses there, in from its base instead.
            const end = reversed ? bar.left : bar.right
            const start = reversed ? bar.right : bar.left
            positions = [
              { x: end, y: cy, side: reversed ? 'right' : 'left', offset: H_INSIDE_INSET, within },
              { x: start, y: cy, side: reversed ? 'left' : 'right', offset: H_INSIDE_INSET, within },
            ]
          } else {
            // Past the bar's far end; where the plot ends there (a negative bar reaching the
            // axis's start), across its base instead — D1's rule for a vertical bar below zero.
            const far: LabelPosition = reversed
              ? { x: reach.left, y: cy, side: 'left', offset: H_OUTSIDE_OFFSET }
              : { x: reach.right, y: cy, side: 'right', offset: H_OUTSIDE_OFFSET }
            const across: LabelPosition = reversed
              ? { x: reach.right, y: cy, side: 'right', offset: H_OUTSIDE_OFFSET }
              : { x: reach.left, y: cy, side: 'left', offset: H_OUTSIDE_OFFSET }
            positions = [far, across]
          }
        } else if (mode === 'inside') {
          const centre = { x: cx, y: cy, side: 'centre' as const, within }
          positions = [centre, { ...centre, orientation: 'turned' }]
        } else if (reversed) {
          // Below the bar's end; where the plot ends too close under it (an axis whose
          // minimum sits just past the bar), above its base instead — where it always was.
          positions = [
            { x: cx, y: reach.bottom, side: 'below', offset: LABEL_OFFSET },
            { x: cx, y: reach.bottom, side: 'below', offset: LABEL_OFFSET, orientation: 'turned' },
            { x: cx, y: bar.top, side: 'above', offset: uprightOffset },
            { x: cx, y: bar.top, side: 'above', offset: LABEL_OFFSET, orientation: 'turned' },
          ]
        } else {
          positions = [
            { x: cx, y: reach.top, side: 'above', offset: uprightOffset },
            { x: cx, y: reach.top, side: 'above', offset: LABEL_OFFSET, orientation: 'turned' },
          ]
        }
        const text = format(bar.value)
        // Outside a horizontal bar, the note rides with its value: one run, judged as one.
        const ridesWith = horizontal && mode === 'outside' && note ? note : null
        kindOf.set(key, { kind: 'value', series: bar.series, index: bar.index, note: ridesWith })
        barOf.set(key, within)
        requests.push({
          key, text, fontSize, fontWeight: valueWeight,
          ...(ridesWith ? { width: labelRunWidth(text, ridesWith, fontSize, valueWeight) } : {}),
          priority: Math.abs(bar.value), positions,
        })
      }
      if (horizontal && note && mode !== 'outside') {
        const noteKey = `n:${key}`
        kindOf.set(noteKey, { kind: 'note', series: bar.series })
        requests.push({
          key: noteKey, text: note, fontSize, fontWeight: 400, priority: -1,
          positions: [reversed
            ? { x: reach.left, y: cy, side: 'left', offset: H_OUTSIDE_OFFSET }
            : { x: reach.right, y: cy, side: 'right', offset: H_OUTSIDE_OFFSET }],
        })
      }
    }

    // Vertical: labels may rise into the top margin (above the plot), never into the axes.
    // Horizontal: they may run into the right margin the chart keeps for them, never into the names.
    const bounds: Box = horizontal
      ? { left: plot.x, right: chartWidth ?? plot.x + plot.width, top: 0, bottom: chartHeight ?? plot.y + plot.height }
      : { left: plot.x, right: plot.x + plot.width, top: 0, bottom: plot.y + plot.height }
    // D1's `together` chooses ONE rung for the chart — upright or turned, the question it answers.
    // A horizontal label outside has no turn to share: its second rung (across the base) is a
    // per-bar exception, and chosen for the chart it moved every label off its bar's end.
    // Inside, the shared rung keeps a chart's labels at one end (the bars' ends, or their bases
    // where whiskers cross the ends).
    const ladder = horizontal && mode === 'outside' ? 'per-label' : 'together'
    const layout = placeLabels({ labels: requests, marks, bounds, ladder })
    labels = layout.labels
    for (const l of labels) {
      const k = kindOf.get(String(l.key))
      if (k?.kind === 'value') { total++; if (l.shown) shown++ }
      if (k?.kind === 'missing' && !l.shown) unplacedMissing.push({ index: k.index, series: k.series })
    }
  }

  const unplacedKey = unplacedMissing.map(m => `${m.series}:${m.index}`).join(',')
  useEffect(() => {
    if (ready && onLayout) {
      onLayout({
        shown, total, tickStep,
        unplacedMissing: unplacedKey ? unplacedKey.split(',').map(p => {
          const [s, i] = p.split(':').map(Number)
          return { series: s, index: i }
        }) : [],
      })
    }
  }, [ready, onLayout, shown, total, tickStep, unplacedKey])
  useWithdrawLayoutOnLeave(onLayout) // #1963: a section that stops drawing keeps no count

  if (!ready || !labels.some(l => l.shown)) return null
  const paintOf = (k: LabelKind): { color: string; backing: string | null } => {
    if (k.kind === 'note') return { color: noteColor ?? color, backing: null }
    if (k.kind === 'missing') return { color: missingColor ?? color, backing: null }
    if (mode !== 'inside') return { color, backing: null }
    const fill = insideFill(k.series, k.index)
    return insideLabelPaint(typeof fill === 'string' ? { color: fill, pattern: null } : fill)
  }
  return (
    <ZIndexLayer zIndex={DefaultZIndexes.label}>
      <g className="mm-bar-value-labels" data-shown={shown} data-total={total} style={{ pointerEvents: 'none' }}>
        {labels.map(l => {
          const k = kindOf.get(String(l.key))
          if (!l.shown || !l.render || !k) return null
          const paint = paintOf(k)
          const weight = k.kind === 'value' ? valueWeight : undefined
          return (
            <Fragment key={l.key}>
              {/* #1983: a patterned bar's label sits on its bar's own colour, so no mark runs through it. */}
              {paint.backing && l.box && (
                <rect data-label-backing="" {...labelBackingRect(l.box, barOf.get(String(l.key)))} fill={paint.backing} />
              )}
              <text
                {...(k.kind === 'value' ? { 'data-value-label': '' } : k.kind === 'note' ? { 'data-value-note': '' } : { 'data-undefined-statistic': '' })}
                x={l.render.x}
                y={l.render.y}
                textAnchor={l.render.textAnchor}
                transform={l.render.transform}
                fill={paint.color}
                style={{ fontSize, fontWeight: weight === 400 ? undefined : weight }}
                aria-hidden="true"
              >
                {l.text}
                {k.kind === 'value' && k.note && (
                  <tspan data-value-note="" dx={NOTE_GAP} fill={noteColor ?? color} style={{ fontWeight: 400 }}>{k.note}</tspan>
                )}
              </text>
            </Fragment>
          )
        })}
      </g>
    </ZIndexLayer>
  )
}
