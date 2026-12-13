import { hiddenValuesNote } from '@/lib/chart-text-layout'

/**
 * The line under a bar chart that could not label every bar (D1, 2026-12-07d) — one drawing
 * for every bar chart. It sits inside the chart's figure, so the page's PNG / SVG export and
 * the Canvas capture carry it too. Draws nothing when every value is shown.
 */
export function HiddenValuesNote({ shown, total }: { shown: number; total: number }) {
  if (!(shown < total)) return null
  return (
    <p data-hidden-values-note="" className="text-xs text-mm-text-muted mt-1">
      {hiddenValuesNote(shown, total)}
    </p>
  )
}
