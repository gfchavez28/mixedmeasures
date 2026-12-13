/**
 * A stacked bar chart's segment labels, laid out for the WHOLE chart at once — the stacked
 * mirror of `BarLabelLayer` (the chart-legibility build, Phase 3 step 3, part 2, 2026-12-08d).
 * Both stacked charts draw their labels here: the Analysis stacked bar (standard and diverging,
 * `StackedHorizontalBarChart`) and the qualitative one (`QualStackedBar`).
 *
 * 🔴 **Why the labels are not drawn by recharts.** A `<Bar label>` renderer sees one segment
 * and none of its text: the Analysis stacked bar GUESSED (`width < 40` hid a segment's label
 * whatever it said — a "5" fits in 15 px, a "100.0%" overruns 41) and hid it without a word;
 * the qualitative stacked bar had no check at all (`<LabelList position="center">`), so a label
 * wider than its segment ran across its neighbours. Here every segment's box is recharts' own
 * stacking (`lib/chart-bar-geometry.ts::horizontalStackedBarBoxes`, held to the drawn bars by
 * `chart-bar-geometry.test.tsx`), and every label is placed by
 * `lib/chart-text-layout.ts::placeLabels`.
 *
 * **The rule — D1 turned onto segments (stated, not asked; the scoping's §16):**
 * - a label stands upright, centred in its own segment — in the part the zero line leaves clear,
 *   where the line runs along the segment's end — wholly inside it and 2 px clear of the segments
 *   beside it and of the line (all marks; `LABEL_GAP`);
 * - one that does not fit is hidden and COUNTED — the chart says under itself how many values it
 *   shows (`HiddenValuesNote`), as every other bar chart has since D1;
 * - the diverging chart's middle answer, drawn as two halves either side of 0, has ONE label, in
 *   its right-hand half (the caller gives the left half no text), never across the zero line
 *   (`referenceX`, a mark). Its halves are equal by construction, so a label that does not fit
 *   one fits neither: a fallback to the other half could never be taken, and is not offered.
 *
 * ⚠️ **What it cannot see:** the real font (the width is the measured estimate) and anything
 * not passed in as a mark. The picture is still checked in a real browser.
 */
import { Fragment, useEffect } from 'react'
import { DefaultZIndexes, usePlotArea, useXAxisInverseScale, useXAxisScale, useYAxisScale, ZIndexLayer } from 'recharts'
import { labelBackingRect } from '@/lib/chart-fills'
import { placeLabels, type Box, type LabelPosition, type LabelRequest, type Mark } from '@/lib/chart-text-layout'
import { horizontalStackedBarBoxes, valueAxisDomain } from '@/lib/chart-bar-geometry'
import { useWithdrawLayoutOnLeave, type BarLabelLayout } from '@/lib/bar-label-layout'

/** The zero line's half-width (`<ReferenceLine strokeWidth={1.5}>`). */
const REFERENCE_HALF_WIDTH = 0.75

type Series<T> = ReadonlyArray<ReadonlyArray<T>>

export interface StackedBarLabelLayerProps {
  /** The category axis's categories, in order (the `dataKey="label"` values). */
  categories: readonly string[]
  /** One array of DRAWN values per `<Bar>` of the stack, in drawing order — what recharts stacks (signed under `offset="sign"`). */
  series: Series<number | null | undefined>
  /** Each segment's label, shaped like `series`. `null` or `''`: the segment has none (it is still a mark). */
  texts: Series<string | null | undefined>
  /** The chart's `stackOffset`. */
  offset?: 'none' | 'sign'
  barSize?: number
  barCategoryGap?: number | string
  fontSize: number
  fontWeight?: number
  /** Each series' label colour, and a backing of its ground on a patterned segment (`chart-fills.ts::insideLabelPaint`, #1983). */
  paint: ReadonlyArray<{ color: string; backing: string | null }>
  /** A line drawn across the plot at this value (the diverging chart's 0): no label may sit on it. */
  referenceX?: number
  onLayout?: (layout: BarLabelLayout) => void
}

/**
 * A label's place in its segment: centred in the part of it the zero line leaves clear. The line
 * is drawn OVER the bars (recharts' `line` layer), at the inner end of every segment that starts
 * at 0 — so centred on the whole segment, a label that fits with its 2 px either side still
 * lands within 2 px of the line (the middle answer's half of 20 % at 800 px: 1.9 px).
 */
function centredIn(box: Box, linePx: number | null): LabelPosition {
  let clear = box
  if (linePx != null && linePx + REFERENCE_HALF_WIDTH >= box.left && linePx - REFERENCE_HALF_WIDTH <= box.right) {
    const right = Math.max(0, box.right - (linePx + REFERENCE_HALF_WIDTH))
    const left = Math.max(0, linePx - REFERENCE_HALF_WIDTH - box.left)
    clear = right >= left
      ? { ...box, left: Math.max(box.left, linePx + REFERENCE_HALF_WIDTH) }
      : { ...box, right: Math.min(box.right, linePx - REFERENCE_HALF_WIDTH) }
  }
  return { x: (clear.left + clear.right) / 2, y: (box.top + box.bottom) / 2, side: 'centre', within: box }
}

export function StackedBarLabelLayer({
  categories, series, texts, offset = 'none', barSize, barCategoryGap, fontSize, fontWeight = 500, paint,
  referenceX, onLayout,
}: StackedBarLabelLayerProps) {
  const xScale = useXAxisScale()
  const yScale = useYAxisScale()
  const plot = usePlotArea()
  const xInverse = useXAxisInverseScale()
  const domain = valueAxisDomain(xInverse, plot, 'x')
  const ready = xScale != null && yScale != null && plot != null && domain != null

  let labels: ReturnType<typeof placeLabels>['labels'] = []
  const seriesOf = new Map<string, number>()
  /** #1983 — each label's segment: its backing is held inside it. */
  const segmentOf = new Map<string, Box>()
  let shown = 0
  let total = 0

  if (ready) {
    const boxes = horizontalStackedBarBoxes({ categories, series, xScale, yScale, xDomain: domain, offset, barSize, barCategoryGap })
    // Every segment is a mark; a label never collides with its own.
    const marks: Mark[] = boxes.map(b => ({ left: b.left, top: b.top, right: b.right, bottom: b.bottom, owner: `${b.series}:${b.index}` }))
    const refPx = referenceX != null ? xScale(referenceX) : undefined
    const linePx = refPx != null && Number.isFinite(refPx) ? refPx : null
    if (linePx != null) {
      marks.push({ left: linePx - REFERENCE_HALF_WIDTH, right: linePx + REFERENCE_HALF_WIDTH, top: plot.y, bottom: plot.y + plot.height })
    }

    // One label per DRAWN segment with a text: a segment not drawn (an empty answer, a group
    // separator's row) is not a value the chart failed to show, so it is not counted. No
    // priority: a label stays inside its own segment, 2 px off its neighbours, so no two compete.
    const requests: LabelRequest[] = []
    for (const b of boxes) {
      const text = texts[b.series]?.[b.index]
      if (!text) continue
      const key = `${b.series}:${b.index}`
      seriesOf.set(key, b.series)
      segmentOf.set(key, b)
      requests.push({ key, text, fontSize, fontWeight, positions: [centredIn(b, linePx)] })
    }

    // No `bounds`: a label lies inside its segment, and a segment inside the plot (clipped to the
    // axis, `horizontalStackedBarBoxes`) — a mutant dropping the plot's edges changed nothing.
    const layout = placeLabels({ labels: requests, marks, ladder: 'per-label' })
    labels = layout.labels
    shown = layout.shown
    total = layout.total
  }

  useEffect(() => {
    if (ready && onLayout) onLayout({ shown, total, tickStep: 1, unplacedMissing: [] })
  }, [ready, onLayout, shown, total])
  useWithdrawLayoutOnLeave(onLayout) // #1963: one rule with BarLabelLayer — a layer that leaves keeps no count

  if (!ready || !labels.some(l => l.shown)) return null
  return (
    <ZIndexLayer zIndex={DefaultZIndexes.label}>
      <g className="mm-bar-value-labels" data-shown={shown} data-total={total} style={{ pointerEvents: 'none' }}>
        {labels.map(l => {
          const s = seriesOf.get(String(l.key))
          if (!l.shown || !l.render || s == null) return null
          const p = paint[s] ?? { color: '#fff', backing: null }
          return (
            <Fragment key={l.key}>
              {/* #1983: a patterned segment's label sits on its segment's own colour. */}
              {p.backing && l.box && <rect data-label-backing="" {...labelBackingRect(l.box, segmentOf.get(String(l.key)))} fill={p.backing} />}
              <text
                data-value-label=""
                x={l.render.x}
                y={l.render.y}
                textAnchor={l.render.textAnchor}
                fill={p.color}
                style={{ fontSize, fontWeight: fontWeight === 400 ? undefined : fontWeight }}
                aria-hidden="true"
              >
                {l.text}
              </text>
            </Fragment>
          )
        })}
      </g>
    </ZIndexLayer>
  )
}
