/**
 * #1911 (d) = #1603 — the saturation curve's *"Total: N"* label is drawn beside the reference
 * line's right end, OUTSIDE the plot, and the chart's right margin was a fixed 24 px: the label
 * read *"Tota"* at every width, on screen and in every export (Phase 0, 2026-12-07).
 *
 * The margin is read here from what recharts DREW: the plot's clip rectangle ends where the
 * margin begins (the chart is 800 px wide under `withSizedResponsiveContainer`). The label's
 * width is the module's calibrated estimate, which the browser matched to within 0.03 px on
 * every string it was checked against (Phase 1); "Total: 30" at 10 px is 41.6 px by its table
 * (T .513 + o .655 + t .389 + a .573 + l .230 + : .287 + space .170 + 3 .610 + 0 .733 = 4.16 em).
 * The browser check of the picture is the Phase 2 kit's sweep.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'

vi.mock('@/lib/theme-context', () => ({
  useChartColors: () => new Proxy({}, { get: () => '#000000' }),
}))
vi.mock('recharts', async (orig) => {
  const { withSizedResponsiveContainer } = await import('@/test-support/recharts-render')
  return withSizedResponsiveContainer(await orig<typeof import('recharts')>())
})

import SaturationCurve from './SaturationCurve'
import { CHART_TEST_WIDTH, stubChartGlobals } from '@/test-support/recharts-render'

beforeAll(() => stubChartGlobals())
afterAll(() => vi.unstubAllGlobals())
afterEach(cleanup)

const curve = (n: number) => ({
  points: Array.from({ length: n }, (_, i) => ({
    source_index: i, source_label: `C${i + 1}`, source_type: 'conversation',
    cumulative_unique_codes: i + 1, new_codes_this_source: 1, new_code_names: [`Code ${i + 1}`],
  })),
  total_unique_codes: n, total_sources: n, category_level: false, ordering: 'import_date',
})

function rightMargin(container: HTMLElement): number {
  const clip = container.querySelector('defs clipPath rect')
  if (!clip) throw new Error('the chart drew no plot area')
  return CHART_TEST_WIDTH - (Number(clip.getAttribute('x')) + Number(clip.getAttribute('width')))
}

describe('#1911 (d) — the chart keeps room for its "Total" label', () => {
  it('"Total: 30": the margin holds the 5-px offset and the 41.6-px label', () => {
    const { container } = render(<SaturationCurve data={curve(30)} answersSelected={false} />)
    expect(container.textContent).toContain('Total: 30')
    expect(rightMargin(container)).toBeGreaterThanOrEqual(5 + 41.6)
  })

  it('a longer total takes a wider margin; a short one never less than the old 24', () => {
    const { container: wide } = render(<SaturationCurve data={curve(130)} answersSelected={false} />)
    const m130 = rightMargin(wide)
    cleanup()
    const { container: narrow } = render(<SaturationCurve data={curve(3)} answersSelected={false} />)
    const m3 = rightMargin(narrow)
    expect(m130).toBeGreaterThan(m3)
    expect(m3).toBeGreaterThanOrEqual(24)
  })
})
