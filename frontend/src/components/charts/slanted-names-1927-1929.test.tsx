/**
 * #1927 (the saturation curve) and #1929 (the line chart) — slanted names drawn on every category
 * whatever the width ran into one another: 130 sources made one unreadable band; six long wrapped
 * variable names met their neighbours in a 640 window. Both now name every k-th category, the first
 * always — the vertical bars' rule (D1) — through `SlantedNameStep`.
 *
 * Read from what recharts DREW in jsdom at 800 px: each category's tick line (its place) and which
 * ticks carry words. The oracle for "no two named names meet" is each name's own turned box (four
 * corners, turned about its anchor; overlap judged on the box's two axes, past the checks' 1-px
 * tolerance) — not `slantedTickStep`'s closed form. It also asks the step to be the SMALLEST that
 * works, so thinning cannot over-hide. The picture is the browser check's (`saturation-*`,
 * `line-six-long-names`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'

vi.mock('@/lib/theme-context', async (orig) => {
  const { CHART_COLORS } = await import('@/lib/chart-data')
  return { ...(await orig<typeof import('@/lib/theme-context')>()), useChartColors: () => CHART_COLORS }
})
vi.mock('recharts', async (orig) => {
  const { withSizedResponsiveContainer } = await import('@/test-support/recharts-render')
  return withSizedResponsiveContainer(await orig<typeof import('recharts')>())
})

import SaturationCurve from '@/components/qualitative-analysis/SaturationCurve'
import LineChartComponent from './LineChart'
import { stubChartGlobals } from '@/test-support/recharts-render'
import { estimateTextWidth, LINE_ASCENT_EM, LINE_DESCENT_EM } from '@/lib/chart-text-layout'
import { wrapLabel, type LineChartData } from '@/lib/chart-data'

beforeAll(() => stubChartGlobals())
afterAll(() => vi.unstubAllGlobals())
afterEach(cleanup)

const range = (n: number) => Array.from({ length: n }, (_, i) => i)

/** One name block before turning: along its lines `[-width, 0]` from its anchor, across `[top, bottom]`. */
interface NameBlock { x: number; width: number; top: number; bottom: number }

/** Do two names, turned by `deg` about their anchors on one baseline, meet past `tol` px? */
function meet(a: NameBlock, b: NameBlock, deg: number, tol = 1): boolean {
  const t = (deg * Math.PI) / 180
  const corners = (n: NameBlock) => [[-n.width, n.top], [0, n.top], [-n.width, n.bottom], [0, n.bottom]]
    .map(([u, v]) => [n.x + u * Math.cos(t) - v * Math.sin(t), u * Math.sin(t) + v * Math.cos(t)])
  const ca = corners(a); const cb = corners(b)
  for (const axis of [[Math.cos(t), Math.sin(t)], [-Math.sin(t), Math.cos(t)]]) {
    const pa = ca.map(([x, y]) => x * axis[0] + y * axis[1]); const pb = cb.map(([x, y]) => x * axis[0] + y * axis[1])
    if (Math.min(Math.max(...pa), Math.max(...pb)) - Math.max(Math.min(...pa), Math.min(...pb)) <= tol) return false
  }
  return true
}

/**
 * Each x-axis category: its tick line's x, and whether its name was drawn. recharts 3 draws the
 * tick LINES under `.recharts-xAxis` and the tick WORDS in a z-index layer of their own
 * (`.recharts-xAxis-tick-labels`), one `.recharts-cartesian-axis-tick-label` per tick, in order.
 */
function axis(container: HTMLElement, place: 'tick line' | 'translate') {
  const labels = [...container.querySelectorAll('.recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-label')]
  // The saturation curve draws tick lines; the line chart has none (`tickLine={false}`), and its
  // own tick renderer stands each name in a `<g transform="translate(x,y)">` at the tick's point.
  const xs = place === 'tick line'
    ? [...container.querySelectorAll('.recharts-xAxis .recharts-cartesian-axis-tick-line')].map(l => Number(l.getAttribute('x1')))
    : labels.map(l => Number(/translate\((-?[\d.]+)/.exec(l.querySelector('g')?.getAttribute('transform') ?? '')?.[1]))
  expect(labels, 'one label slot per tick').toHaveLength(xs.length)
  expect(xs.every(Number.isFinite), 'every tick placed').toBe(true)
  return xs.map((x, i) => ({
    x,
    named: [...labels[i].querySelectorAll('text')].some(e => (e.textContent ?? '').trim() !== ''),
  }))
}

/** The named indices, the step between them, and the smallest step at which no two named meet. */
function thinning(ticks: ReturnType<typeof axis>, blockOf: (i: number, x: number) => NameBlock, deg: number) {
  const named = ticks.flatMap((t, i) => (t.named ? [i] : []))
  const clearAt = (k: number) => range(ticks.length).filter(i => i % k === 0).every((i, j, kept) =>
    j === 0 || !meet(blockOf(kept[j - 1], ticks[kept[j - 1]].x), blockOf(i, ticks[i].x), deg))
  let smallest = 1
  while (!clearAt(smallest)) smallest++
  return { named, step: named.length > 1 ? named[1] - named[0] : 1, smallest }
}

describe('#1927 — the saturation curve names every k-th source', () => {
  const curve = (n: number) => ({
    points: range(n).map(i => ({
      source_index: i, source_label: `C${i + 1}`, source_type: 'conversation',
      cumulative_unique_codes: Math.min(i + 1, 31), new_codes_this_source: i < 31 ? 1 : 0, new_code_names: [],
    })),
    total_unique_codes: 31, total_sources: n, category_level: false, ordering: 'import_date',
  }) as never
  // recharts' Text at verticalAnchor "start": its baseline 0.71 em below the anchor, 10-px names.
  const block = (i: number, x: number): NameBlock => ({
    x, width: estimateTextWidth(`C${i + 1}`, 10), top: 7.1 - LINE_ASCENT_EM * 10, bottom: 7.1 + LINE_DESCENT_EM * 10,
  })

  it('130 sources: the first named, every k-th after it, k the smallest at which none meet', () => {
    const ticks = axis(render(<SaturationCurve data={curve(130)} answersSelected={false} />).container, 'tick line')
    expect(ticks).toHaveLength(130) // every source keeps its tick
    const { named, step, smallest } = thinning(ticks, block, -45)
    expect(smallest).toBeGreaterThan(1) // the fixture needs thinning at 800 px
    expect(named[0]).toBe(0)
    expect(step).toBe(smallest)
    expect(named).toEqual(range(130).filter(i => i % step === 0))
  })

  it('20 sources: every one named — nothing is hidden that fits', () => {
    const ticks = axis(render(<SaturationCurve data={curve(20)} answersSelected={false} />).container, 'tick line')
    expect(ticks).toHaveLength(20)
    expect(ticks.every(t => t.named)).toBe(true)
  })
})

describe('#1929 — the line chart names every k-th variable', () => {
  const FS = 12 // the default axis font
  const names = (n: number) => range(n).map(i => `Q${i + 1} The sessions were useful`)
  const lines = (labels: string[]): LineChartData => ({
    xLabels: labels,
    series: [{ groupValue: null, points: labels.map((_, i) => ({ value: 3 + (i % 3) * 0.4, n: 20 })) }],
  }) as unknown as LineChartData
  // LineChart's own tick: lines of 20 characters at baselines 10, 10 + fs + 2, anchored at their end.
  const block = (labels: string[]) => (i: number, x: number): NameBlock => {
    const wrapped = wrapLabel(labels[i], 20, 2)
    return {
      x,
      width: Math.max(...wrapped.map(l => estimateTextWidth(l, FS))),
      top: 10 - LINE_ASCENT_EM * FS,
      bottom: 10 + (wrapped.length - 1) * (FS + 2) + LINE_DESCENT_EM * FS,
    }
  }

  it('24 long names at 800 px: the first named, every k-th, k the smallest at which none meet', () => {
    const labels = names(24)
    const ticks = axis(render(<LineChartComponent data={lines(labels)} metricType="mean" />).container, 'translate')
    expect(ticks).toHaveLength(24)
    const { named, step, smallest } = thinning(ticks, block(labels), -35)
    expect(smallest).toBeGreaterThan(1)
    expect(named[0]).toBe(0)
    expect(step).toBe(smallest)
    expect(named).toEqual(range(24).filter(i => i % step === 0))
  })

  it('six long names at 800 px: every one named', () => {
    const ticks = axis(render(<LineChartComponent data={lines(names(6))} metricType="mean" />).container, 'translate')
    expect(ticks).toHaveLength(6)
    expect(ticks.every(t => t.named)).toBe(true)
  })

  it('an unnamed variable keeps its full name as a title', () => {
    const labels = names(24)
    const { container } = render(<LineChartComponent data={lines(labels)} metricType="mean" />)
    const titles = [...container.querySelectorAll('.recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-label title')].map(t => t.textContent)
    expect(titles).toEqual(labels)
  })
})
