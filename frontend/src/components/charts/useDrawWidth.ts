import { useCallback, useEffect, useState } from 'react'

/**
 * #1932 — the width a HAND-DRAWN chart (the dumbbell, the box plot, the Q–Q plot) lays itself out
 * in, so that its text is drawn at the size it was set.
 *
 * ## What was wrong
 *
 * Each drew in a constant-size `viewBox` (700, 640, 720 wide) that the browser scaled to the
 * chart's width, so every text shrank with the picture: in a 640-px window (charts 368 px wide)
 * 12-px text was drawn at 5.8–6.9 px, and on a Canvas (618 px) the dumbbell's at 9.7–10.6 — while
 * the recharts charts beside them, which lay out in their container's own width, kept 12 px. No
 * check saw it: nothing collided (the real-browser check reads drawn size since, `MIN_DRAWN_SCALE`).
 *
 * ## The rule
 *
 * `drawWidth`: the container's measured width, never more than the chart's natural width — above
 * it the drawing is the one it always was (the dumbbell keeps its `maxWidth`, the box plot and Q–Q
 * plot their centred drawing), so a wide page changes nothing — and never less than
 * `MIN_DRAW_WIDTH`, below which a layout's fixed parts (a name column, padding) would leave no plot;
 * a narrower container scales that drawing down, as every width did before. Before the first
 * measurement, and where nothing is laid out (jsdom), it is the natural width.
 *
 * Each chart then lays out from this width — bands, lanes, name columns, tick steps — and draws
 * its `<svg>` with a `viewBox` exactly this wide, so the browser draws it at a scale of 1.
 */
export const MIN_DRAW_WIDTH = 320

export function drawWidth(measured: number, natural: number): number {
  if (!(measured > 0)) return natural
  return Math.max(MIN_DRAW_WIDTH, Math.min(natural, measured))
}

/** The content width of `el` (its padding left out — the `<svg>` is 100 % of the content box). */
function contentWidth(el: HTMLElement): number {
  const s = getComputedStyle(el)
  return el.clientWidth - (parseFloat(s.paddingLeft) || 0) - (parseFloat(s.paddingRight) || 0)
}

/**
 * Measure the element the ref is attached to, and give back `drawWidth(measured, natural)`.
 *
 * A callback ref, not a `useRef`: a chart that first renders its empty state and later its
 * figure must still be measured once the figure exists. The ref measures as it attaches — in the
 * commit, before the browser paints — so the first paint, and a capture taken right after a
 * `flushSync` render (`chart-export.tsx`'s batch export), is already drawn at the measured width;
 * later resizes arrive through a `ResizeObserver`, one update a frame (the recharts charts' own
 * pattern).
 */
export function useDrawWidth(natural: number): { ref: (el: HTMLElement | null) => void; width: number } {
  const [element, setElement] = useState<HTMLElement | null>(null)
  const [measured, setMeasured] = useState(0)
  const ref = useCallback((el: HTMLElement | null) => {
    setElement(el)
    if (el) setMeasured(contentWidth(el))
  }, [])

  useEffect(() => {
    if (!element) return
    if (typeof ResizeObserver === 'undefined') return
    let rafId: number | null = null
    const ro = new ResizeObserver(entries => {
      if (rafId != null) cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(() => {
        for (const entry of entries) setMeasured(entry.contentRect.width)
      })
    })
    ro.observe(element)
    return () => {
      if (rafId != null) cancelAnimationFrame(rafId)
      ro.disconnect()
    }
  }, [element])

  return { ref, width: drawWidth(measured, natural) }
}
