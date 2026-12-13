/**
 * The `<defs>` a chart's bars need, and the `fill` attribute each bar takes (D3, 2026-12-08).
 *
 * Put `defs` inside the chart's own `<svg>` (as a child of the recharts chart): a pattern
 * referenced from another svg resolves on screen but not in an image of one chart. The ids carry
 * a per-chart prefix, so two charts on one page or Canvas never answer each other's references.
 */
import { useId, useMemo, type ReactElement } from 'react'
import { safeId, type SeriesFill } from '@/lib/chart-fills'
import { PatternTile } from './ChartPatterns'

export interface PatternPaint {
  /** The chart's `<defs>`, or `null` when no fill has a pattern. */
  defs: ReactElement | null
  /** The `fill` a bar of this fill takes: its colour, or its pattern's `url(#…)`. */
  paint: (fill: SeriesFill) => string
}

export function usePatternPaint(fills: readonly SeriesFill[]): PatternPaint {
  const prefix = `mm-pat-${safeId(useId())}`
  return useMemo(() => {
    // A chart draws in ONE *Patterns* setting, so a pattern and its ground name its tile: a
    // black-and-white tile (ink on paper) never meets a colour one in the same chart's <defs>.
    const idOf = (fill: SeriesFill) => `${prefix}-${fill.pattern}-${safeId(fill.color)}`
    const seen = new Map<string, SeriesFill>()
    for (const f of fills) if (f.pattern && !seen.has(idOf(f))) seen.set(idOf(f), f)
    const defs = seen.size === 0 ? null : (
      <defs>
        {[...seen].map(([id, f]) => <PatternTile key={id} id={id} fill={{ ...f, pattern: f.pattern! }} />)}
      </defs>
    )
    return { defs, paint: (fill: SeriesFill) => (fill.pattern ? `url(#${idOf(fill)})` : fill.color) }
  }, [fills, prefix])
}
