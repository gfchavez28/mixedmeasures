/**
 * #1930 — the scatter matrix printed each small scatter's *r* in the plotting square's top-right
 * corner, where a positive correlation's highest points are drawn (".90" on a point by 1.7 px in
 * every lower cell). The *r* now has a strip of its own above the points.
 *
 * Read from the drawn SVG (hand-drawn, so jsdom's attributes ARE the geometry): every point's top
 * edge — jitter included — against the *r*'s line box (its baseline plus the module's descent) and
 * a 2-px gap. The picture is the browser check's (`scatter-matrix-three`, `…-jitter`).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'

vi.mock('@/lib/theme-context', async (orig) => ({
  ...(await orig<typeof import('@/lib/theme-context')>()),
  useTheme: () => ({ isDark: false, theme: 'light', setTheme: () => {} }),
}))

import ScatterMatrix from './ScatterMatrix'
import type { ScatterPair } from '@/lib/api'
import { LINE_DESCENT_EM } from '@/lib/chart-text-layout'

afterEach(cleanup)

const VARS = ['Pre_Score', 'Post_Score', 'Math_Anxiety']
/** Points rising to the top-right corner — where the *r* stood. */
const pair = (xi: number, yi: number, r = 0.9): ScatterPair => {
  const x = Array.from({ length: 40 }, (_, i) => 40 + i)
  return {
    x_index: xi, y_index: yi, x_label: VARS[xi], y_label: VARS[yi],
    x, y: x.map((v, i) => v * 0.8 + (i % 7) * 2), record_ids: x.map((_, i) => i + 1), groups: null, n: 40,
    regression: { slope: 0.8, intercept: 5, r_squared: r * r, r, p: 0.0001, undefined_reason: null },
  } as ScatterPair
}
const PAIRS = [pair(0, 1), pair(0, 2), pair(1, 2)]
/**
 * The jitter boundary: the HIGHEST points carry record id 4463, whose vertical jitter is the largest
 * upward one (`jitterOffset(4463 × 7)` = +0.1499 of its ±0.15) — so jitter lifts the top point as far
 * above the plot as it can go. With ids 1…40 the top points happened to jitter DOWN, and an *r*
 * moved back to its old baseline still passed (a survivor, 2026-12-09c).
 */
const LIFTED_ID = 4463
const liftTop = (p: ScatterPair): ScatterPair => {
  const top = Math.max(...p.y)
  return { ...p, record_ids: p.record_ids.map((id, i) => (p.y[i] === top ? LIFTED_ID : id)) }
}

function cells(container: HTMLElement) {
  return [...container.querySelectorAll<SVGSVGElement>('svg[role="button"]')].map(svg => {
    const r = svg.querySelector('text')
    const points = [...svg.querySelectorAll('circle')].map(c => Number(c.getAttribute('cy')) - Number(c.getAttribute('r')))
    return {
      size: Number(svg.getAttribute('height')),
      r: r ? { text: r.textContent, baseline: Number(r.getAttribute('y')), fontSize: Number(r.getAttribute('font-size')) } : null,
      pointsTop: Math.min(...points),
      pointsCount: points.length,
    }
  })
}

describe('#1930 — the small scatter’s r stands clear of its points', () => {
  for (const showJitter of [false, true]) {
    it(`every point starts below the r’s line box and a 2-px gap${showJitter ? ', with jitter' : ''}`, () => {
      const { container } = render(<ScatterMatrix labels={VARS} fullLabels={VARS} pairs={showJitter ? PAIRS.map(liftTop) : PAIRS} showRegLine showJitter={showJitter} />)
      const drawn = cells(container)
      expect(drawn).toHaveLength(3)
      for (const c of drawn) {
        expect(c.pointsCount).toBe(40)
        expect(c.r?.text).toBe('.90')
        expect(c.pointsTop).toBeGreaterThanOrEqual(c.r!.baseline + LINE_DESCENT_EM * c.r!.fontSize + 2)
      }
    })
  }

  it('without the r (no regression line) the points take the whole square, as before', () => {
    const { container } = render(<ScatterMatrix labels={VARS} fullLabels={VARS} pairs={PAIRS} showRegLine={false} showJitter={false} />)
    for (const c of cells(container)) {
      expect(c.r).toBeNull()
      expect(c.pointsTop).toBe(8 - 2) // the highest point on the 8-px padding, less its radius
    }
  })
})
