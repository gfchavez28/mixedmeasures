/**
 * Draws the names of a chart's vertical reference lines where `lib/reference-label-layout.ts` places
 * them — together, above the plot, a colliding name lifted to a second row (#1916 (b), 2026-12-08e).
 * A child of the chart's `<BarChart>`; the chart reserves the rows (`referenceLabelRowsHeight`).
 *
 * ⚠️ **What it cannot see:** the real font (the width is the measured estimate). The picture is
 * still checked in a real browser.
 */
import { DefaultZIndexes, useChartWidth, usePlotArea, useXAxisScale, ZIndexLayer } from 'recharts'
import { layoutReferenceLabels, type ReferenceLine } from '@/lib/reference-label-layout'

export interface ReferenceLabelLayerProps {
  lines: readonly ReferenceLine[]
  fontSize: number
  fill: string
}

export function ReferenceLabelLayer({ lines, fontSize, fill }: ReferenceLabelLayerProps) {
  const xScale = useXAxisScale()
  const plot = usePlotArea()
  const chartWidth = useChartWidth()
  if (xScale == null || plot == null || chartWidth == null) return null

  const layout = layoutReferenceLabels(lines, v => xScale(v), plot.y, chartWidth, fontSize)

  return (
    <ZIndexLayer zIndex={DefaultZIndexes.label}>
      <g data-reference-labels="">
        {layout.labels.map(l => (l.shown && l.render ? (
          <text
            key={String(l.key)}
            x={l.render.x}
            y={l.render.y}
            textAnchor={l.render.textAnchor}
            fontSize={fontSize}
            fill={fill}
            data-reference-label=""
          >
            {l.text}
          </text>
        ) : null))}
      </g>
    </ZIndexLayer>
  )
}
