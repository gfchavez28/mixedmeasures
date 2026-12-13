/**
 * Where the names of a chart's vertical reference lines go — placed together, above the plot (#1916
 * (b), the chart-legibility build's Phase 3 step 4, 2026-12-08e). `components/charts/ReferenceLabelLayer`
 * draws them.
 *
 * A `<ReferenceLine label>` is drawn by recharts at its own line and sees no other: on the Data
 * Quality page's missing-data bar (`MissingBarChart`) the *5%* and *10%* markers sit 10 px apart at a
 * 370-px chart, and their names printed one on the other. Here each name is placed by
 * `chart-text-layout.ts::placeLabels`, centred on its line just above the plot; a name that would
 * touch one already placed climbs to a second row; one that fits neither is hidden (a line is a mark
 * the reader reads against the axis below, which still carries the value). The Data Quality chart's
 * three names all fit on two rows down to a 140-px plot (`reference-label-layout.test.ts`).
 *
 * ⚠️ The chart reserves the two rows itself (its top margin, `referenceLabelRowsHeight`).
 */
import { LABEL_GAP, lineHeight, placeLabels, type LabelLayout, type LabelRequest } from './chart-text-layout'

/** Space between a name and the plot's top edge. */
const OFFSET = 3
/** Space between the two rows: more than the gap `placeLabels` keeps between labels, or the second row could never be taken. */
const ROW_GAP = LABEL_GAP + 1

/**
 * The top margin a chart gives `rows` rows of names at `fontSize` — two by default (the Data Quality
 * chart's three markers); a chart with ONE reference line takes one (#1931), and its name never
 * needs the second row, which then lies above the chart and is never taken.
 */
export function referenceLabelRowsHeight(fontSize: number, rows: 1 | 2 = 2): number {
  return OFFSET + rows * lineHeight(fontSize) + (rows - 1) * ROW_GAP + 2
}

export interface ReferenceLine {
  /** The line's value on the x axis. */
  x: number
  text: string
}

/**
 * Each name's place: `toPx` maps a value to its line's x, `plotTop` is the plot's top edge, and the
 * names stay between the chart's edges (`0`–`chartWidth`), above the plot.
 */
export function layoutReferenceLabels(
  lines: readonly ReferenceLine[],
  toPx: (value: number) => number | undefined,
  plotTop: number,
  chartWidth: number,
  fontSize: number,
): LabelLayout {
  const row = lineHeight(fontSize) + ROW_GAP
  const requests: LabelRequest[] = lines.map((l, i) => {
    const x = toPx(l.x)
    return {
      key: i,
      text: l.text,
      fontSize,
      positions: x == null ? [] : [
        { x, y: plotTop, side: 'above' as const, offset: OFFSET },
        { x, y: plotTop, side: 'above' as const, offset: OFFSET + row },
      ],
    }
  })
  return placeLabels({ labels: requests, bounds: { left: 0, top: 0, right: chartWidth, bottom: plotTop } })
}
