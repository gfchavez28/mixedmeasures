/**
 * `chart-bar-geometry.ts` (the chart-legibility build, Phase 2, 2026-12-07d).
 *
 * The bar half is a TRANSCRIPTION of recharts 3.8.1's band arithmetic, so these tests render
 * REAL recharts bars (jsdom, sized by `withSizedResponsiveContainer`) and require the
 * prediction to equal what recharts drew — a recharts upgrade that changes its arithmetic
 * fails here, before a label lands on the wrong bar. The oracle is recharts itself (each drawn
 * `<path>`'s x / y / width / height), never the module read back. Chrome agreed to 0 px on 696
 * bars of the bundled example; jsdom re-checks it on every run.
 *
 * The slanted-label half is held to numbers the BROWSER measured on the live charts.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import { BarChart, Bar, LineChart, Line, XAxis, YAxis, useXAxisScale, useYAxisScale, useXAxisInverseScale, useYAxisInverseScale, usePlotArea } from 'recharts'

vi.mock('recharts', async (orig) => {
  const { withSizedResponsiveContainer } = await import('@/test-support/recharts-render')
  return withSizedResponsiveContainer(await orig<typeof import('recharts')>())
})

import {
  verticalBarBoxes, horizontalBarBoxes, horizontalStackedBarBoxes, rechartsStack, barSlotSpan, rechartsBarSlots, barBaseValue,
  slantedTickDepth, slantedTickReach, slantedTickStep, valueAxisDomain, categoryPitch, type BarBox,
} from './chart-bar-geometry'
import { estimateTextWidth, lineHeight } from './chart-text-layout'
import { stubChartGlobals, CHART_TEST_WIDTH } from '@/test-support/recharts-render'

beforeEach(stubChartGlobals)
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

// ---------------------------------------------------------------------------
// Bars, against recharts
// ---------------------------------------------------------------------------

let predicted: BarBox[] = []
let rendered = 0
const record = (boxes: BarBox[]) => { predicted = boxes; rendered++ }
function Predict({ onPredict, ...props }: {
  categories: string[]; series: (number | null)[][]; barSize?: number; barCategoryGap?: number | string
  onPredict: (boxes: BarBox[]) => void
}) {
  const xScale = useXAxisScale()
  const yScale = useYAxisScale()
  const yDomain = valueAxisDomain(useYAxisInverseScale(), usePlotArea())
  if (xScale && yScale && yDomain) onPredict(verticalBarBoxes({ ...props, xScale, yScale, yDomain }))
  return null
}

interface Case {
  name: string
  categories: string[]
  series: (number | null)[][]
  barSize?: number
  barCategoryGap?: number | string
  domain?: [number | 'auto', number | 'auto']
  scale?: 'log'
}

function drawn(container: HTMLElement) {
  return [...container.querySelectorAll('.recharts-bar')].flatMap((layer, series) =>
    [...layer.querySelectorAll('path.recharts-rectangle')].map(p => {
      const x = Number(p.getAttribute('x')); const y = Number(p.getAttribute('y'))
      const w = Number(p.getAttribute('width')); const h = Number(p.getAttribute('height'))
      return { series, left: Math.min(x, x + w), right: Math.max(x, x + w), top: Math.min(y, y + h), bottom: Math.max(y, y + h) }
    }))
}

function renderCase(c: Case) {
  predicted = []
  rendered = 0
  const data = c.categories.map((label, i) => Object.fromEntries([['label', label], ...c.series.map((s, k) => [`s${k}`, s[i]])]))
  const { container } = render(
    <BarChart width={CHART_TEST_WIDTH} height={360} data={data} margin={{ top: 30, right: 20, bottom: 80, left: 20 }}
      barCategoryGap={c.barCategoryGap}>
      <XAxis dataKey="label" interval={0} />
      <YAxis domain={c.domain} {...(c.scale ? { scale: c.scale, allowDataOverflow: true } : {})} />
      {c.series.map((_, k) => <Bar key={k} dataKey={`s${k}`} barSize={c.barSize} isAnimationActive={false} />)}
      <Predict categories={c.categories} series={c.series} barSize={c.barSize} barCategoryGap={c.barCategoryGap} onPredict={record} />
    </BarChart>,
  )
  return drawn(container)
}

const range = (n: number) => Array.from({ length: n }, (_, i) => i)
const CASES: Case[] = [
  { name: 'one series, 7 bars of 24 px (room to spare)', categories: range(7).map(i => `V${i}`), series: [[3.1, 4.2, 2.5, 3.9, 1.2, 4.8, 2.2]], barSize: 24 },
  // 44 bands of ~16 px are narrower than a 24-px bar: recharts shrinks every bar to 90 % of the band.
  { name: '44 bars narrower than their barSize (the 44-bar chart)', categories: range(44).map(i => `${40 + i}`), series: [range(44).map(i => 0.9 + (i % 6) * 0.9)], barSize: 24, domain: [0, 100] },
  { name: 'three series of 24 px with 4-px gaps (the grouped chart)', categories: range(9).map(i => `School ${i}`), series: [range(9).map(i => 12.5 - (i % 3)), range(9).map(i => 10 + (i % 2)), range(9).map(() => 12.5)], barSize: 24, domain: [0, 100] },
  { name: 'nine series that do not fit their band (the gaps go, then the bars shrink)', categories: range(5).map(i => `${i + 1}`), series: range(9).map(k => range(5).map(i => 5 + ((i + k) % 7))), barSize: 24, domain: [0, 100] },
  { name: 'a histogram: no barSize, no category gap', categories: range(6).map(i => `${i * 10}–${i * 10 + 10}`), series: [[5, 12, 30, 28, 15, 10]], barCategoryGap: 0 },
  { name: 'no barSize, the default 10 % category gap', categories: range(5).map(i => `C${i}`), series: [[1, 2, 3, 4, 5], [5, 4, 3, 2, 1]] },
  { name: 'negative values hang below zero', categories: range(4).map(i => `N${i}`), series: [[-2.5, 1.5, -0.5, 3]], barSize: 24 },
  { name: 'an axis that starts above zero draws from its start', categories: range(4).map(i => `D${i}`), series: [[60, 75, 90, 82]], barSize: 24, domain: [50, 100] },
  // The chart's own "maximum only" setting: recharts rounds the axis out to 0, and draws from 0 —
  // `useYAxisDomain()` said [2, 100] here and lost the bar for 2 (the reason for `valueAxisDomain`).
  { name: 'an axis given only a maximum is rounded out to 0 and drawn from it', categories: ['Tall', 'Short'], series: [[80, 2]], barSize: 24, domain: ['auto', 100] },
  { name: 'a log axis draws from its lower end', categories: range(4).map(i => `L${i}`), series: [[1.5, 12, 140, 30]], barSize: 24, domain: [1, 1000], scale: 'log' },
  { name: 'missing values draw no bar', categories: range(4).map(i => `M${i}`), series: [[2, null, 3, 1], [null, 4, 2, null]], barSize: 24 },
  // recharts numbers a category axis 0…n−1 when two categories share a name.
  { name: 'two categories with one name (looked up by position)', categories: ['Q1', 'Q2', 'Q1', 'Q3'], series: [[2, 3, 4, 1], [1, 2, 2, 3]], barSize: 24 },
]

describe('verticalBarBoxes — every bar where recharts draws it', () => {
  it.each(CASES.map(c => [c.name, c] as const))('%s', (_name, c) => {
    const bars = renderCase(c)
    // Population checks: a chart that drew nothing, or a probe that never ran, passes any comparison.
    expect(rendered).toBeGreaterThan(0)
    expect(bars.length).toBeGreaterThan(0)
    expect(predicted.length).toBe(bars.length)
    for (const b of bars) {
      const match = predicted.find(p => p.series === b.series && Math.abs((p.left + p.right) / 2 - (b.left + b.right) / 2) < 0.5)
      expect(match, `series ${b.series} bar at ${b.left}`).toBeDefined()
      expect(match!.left).toBeCloseTo(b.left, 3)
      expect(match!.right).toBeCloseTo(b.right, 3)
      expect(match!.top).toBeCloseTo(b.top, 3)
      expect(match!.bottom).toBeCloseTo(b.bottom, 3)
    }
  })

  it('a bar of zero height is not a box — recharts draws none (#1444)', () => {
    const bars = renderCase({ name: 'zero', categories: ['A', 'B', 'C'], series: [[0, 2, 1]], barSize: 24 })
    expect(bars).toHaveLength(2)
    expect(predicted).toHaveLength(2)
    expect(predicted.map(p => p.index)).toEqual([1, 2])
  })
})

// ---------------------------------------------------------------------------
// Horizontal bars (recharts' layout="vertical"), against recharts — Phase 3 step 3, 2026-12-08c
// ---------------------------------------------------------------------------

function PredictH({ onPredict, ...props }: {
  categories: string[]; series: (number | null)[][]; barSize?: number
  onPredict: (boxes: BarBox[]) => void
}) {
  const xScale = useXAxisScale()
  const yScale = useYAxisScale()
  const xDomain = valueAxisDomain(useXAxisInverseScale(), usePlotArea(), 'x')
  if (xScale && yScale && xDomain) onPredict(horizontalBarBoxes({ ...props, xScale, yScale, xDomain }))
  return null
}

function renderHorizontal(c: Case) {
  predicted = []
  rendered = 0
  const data = c.categories.map((label, i) => Object.fromEntries([['label', label], ...c.series.map((s, k) => [`s${k}`, s[i]])]))
  const { container } = render(
    <BarChart layout="vertical" width={CHART_TEST_WIDTH} height={60 + 36 * c.categories.length} data={data}
      margin={{ top: 4, right: 70, bottom: 4, left: 0 }}>
      <XAxis type="number" domain={c.domain} {...(c.scale ? { scale: c.scale, allowDataOverflow: true } : {})} />
      <YAxis type="category" dataKey="label" width={120} interval={0} />
      {c.series.map((_, k) => <Bar key={k} dataKey={`s${k}`} barSize={c.barSize} isAnimationActive={false} />)}
      <PredictH categories={c.categories} series={c.series} barSize={c.barSize} onPredict={record} />
    </BarChart>,
  )
  return drawn(container)
}

const H_CASES: Case[] = [
  { name: 'one series of 20-px bars (the frequency and descriptive bars)', categories: range(6).map(i => `Option ${i}`), series: [[12.5, 30, 22.5, 5, 18, 12]], barSize: 20 },
  { name: 'three series of 20-px bars (the comparison grouped bar\'s shape)', categories: ['Post_Score', 'Pre_Score'], series: [[71, 65], [67.4, 60], [72.3, 70]], barSize: 20, domain: [0, 100] },
  { name: 'nine series squeezed into their band (recharts shrinks them)', categories: ['Q1', 'Q2'], series: range(9).map(k => [40 + k, 50 - k]), barSize: 20, domain: [0, 100] },
  { name: 'negative values run left of zero', categories: range(4).map(i => `N${i}`), series: [[-2.5, 1.5, -0.5, 3]], barSize: 20 },
  { name: 'an axis that starts above zero draws from its start', categories: range(3).map(i => `D${i}`), series: [[60, 75, 90]], barSize: 20, domain: [50, 100] },
  { name: 'a log axis draws from its lower end', categories: range(4).map(i => `L${i}`), series: [[1.5, 12, 140, 30]], barSize: 20, domain: [1, 1000], scale: 'log' },
  { name: 'missing values draw no bar', categories: range(4).map(i => `M${i}`), series: [[2, null, 3, 1], [null, 4, 2, null]], barSize: 18 },
  { name: 'two categories with one name (looked up by position)', categories: ['Q1', 'Q2', 'Q1'], series: [[2, 3, 4], [1, 2, 2]], barSize: 18 },
]

describe('horizontalBarBoxes — every horizontal bar where recharts draws it', () => {
  it.each(H_CASES.map(c => [c.name, c] as const))('%s', (_name, c) => {
    const bars = renderHorizontal(c)
    expect(rendered).toBeGreaterThan(0)
    expect(bars.length).toBeGreaterThan(0)
    expect(predicted.length).toBe(bars.length)
    for (const b of bars) {
      const match = predicted.find(p => p.series === b.series && Math.abs((p.top + p.bottom) / 2 - (b.top + b.bottom) / 2) < 0.5)
      expect(match, `series ${b.series} bar at y ${b.top}`).toBeDefined()
      expect(match!.left).toBeCloseTo(b.left, 3)
      expect(match!.right).toBeCloseTo(b.right, 3)
      expect(match!.top).toBeCloseTo(b.top, 3)
      expect(match!.bottom).toBeCloseTo(b.bottom, 3)
    }
  })
})

// ---------------------------------------------------------------------------
// Stacked horizontal bars, against recharts — Phase 3 step 3, part 2, 2026-12-08d
// ---------------------------------------------------------------------------

interface StackCase extends Case {
  offset?: 'none' | 'sign'
  overflow?: boolean
}

function PredictStack({ onPredict, ...props }: {
  categories: string[]; series: (number | null)[][]; barSize?: number; offset?: 'none' | 'sign'
  onPredict: (boxes: BarBox[]) => void
}) {
  const xScale = useXAxisScale()
  const yScale = useYAxisScale()
  const xDomain = valueAxisDomain(useXAxisInverseScale(), usePlotArea(), 'x')
  if (xScale && yScale && xDomain) onPredict(horizontalStackedBarBoxes({ ...props, xScale, yScale, xDomain }))
  return null
}

function renderStack(c: StackCase) {
  predicted = []
  rendered = 0
  const data = c.categories.map((label, i) => Object.fromEntries([['label', label], ...c.series.map((s, k) => [`s${k}`, s[i]])]))
  const { container } = render(
    <BarChart layout="vertical" width={CHART_TEST_WIDTH} height={60 + 36 * c.categories.length} data={data}
      margin={{ top: 4, right: 40, bottom: 4, left: 0 }} stackOffset={c.offset}>
      <XAxis type="number" domain={c.domain} {...(c.overflow ? { allowDataOverflow: true } : {})} />
      <YAxis type="category" dataKey="label" width={120} interval={0} />
      {c.series.map((_, k) => <Bar key={k} dataKey={`s${k}`} stackId="stack" barSize={c.barSize} isAnimationActive={false} />)}
      <PredictStack categories={c.categories} series={c.series} barSize={c.barSize} offset={c.offset} onPredict={record} />
    </BarChart>,
  )
  return drawn(container)
}

const S_CASES: StackCase[] = [
  { name: 'a 100 % stack of four answers, one empty and one missing', categories: ['Q1', 'Q2', 'Q3'], series: [[0, 40, 15], [20, null, 45], [30, 25, 0], [50, 35, 40]], barSize: 24, domain: [0, 100] },
  { name: 'counts on an automatic axis', categories: ['A', 'B'], series: [[3, 8], [9, 1], [4, 6]], barSize: 24 },
  { name: 'no barSize: the stack takes the band less its gaps', categories: ['A', 'B', 'C'], series: [[10, 20, 30], [5, 5, 5]] },
  { name: 'two categories with one name (looked up by position)', categories: ['Q1', 'Q2', 'Q1'], series: [[2, 3, 4], [1, 2, 2]], barSize: 20 },
  // The Analysis stacked bar's own case (#1914): rounded shares summing past the axis's end are clipped there.
  { name: 'a stack past its axis is clipped where the axis ends', categories: ['Q1', 'Q2'], series: [[33.4, 50], [33.3, 25.1], [33.4, 25]], barSize: 24, domain: [0, 100], overflow: true },
  { name: 'without the sign offset, a negative segment steps back along the stack', categories: ['A', 'B'], series: [[10, 4], [-3, 6], [5, -2]], barSize: 24 },
  // The diverging chart as it is drawn: left answers (negative), the middle answer's two halves, right answers.
  { name: 'the sign offset: negatives stack left from 0, positives right, each in series order', categories: ['Q1', 'Q2'], series: [[-20, -15], [-10, -25], [-10, -5], [10, 5], [30, 25], [20, 25]], barSize: 24, offset: 'sign', domain: [-60, 60] },
  { name: 'the sign offset, clipped at both ends', categories: ['Q1'], series: [[-30], [-25], [40], [5]], barSize: 24, offset: 'sign', domain: [-50, 40], overflow: true },
  // recharts' clip reads a segment whose end is not a number as running to the axis's end.
  { name: 'a value that is not a number runs to the axis’s end', categories: ['Q1', 'Q2'], series: [[10, 20], [NaN, 30], [5, 10]], barSize: 24, domain: [0, 100], overflow: true },
]

describe('horizontalStackedBarBoxes — every stacked segment where recharts draws it', () => {
  it.each(S_CASES.map(c => [c.name, c] as const))('%s', (_name, c) => {
    const bars = renderStack(c)
    expect(rendered).toBeGreaterThan(0)
    expect(bars.length).toBeGreaterThan(0)
    expect(predicted.length).toBe(bars.length)
    for (const b of bars) {
      const match = predicted.find(p => p.series === b.series && Math.abs((p.top + p.bottom) / 2 - (b.top + b.bottom) / 2) < 0.5)
      expect(match, `series ${b.series} segment at y ${b.top}`).toBeDefined()
      expect(match!.left).toBeCloseTo(b.left, 3)
      expect(match!.right).toBeCloseTo(b.right, 3)
      expect(match!.top).toBeCloseTo(b.top, 3)
      expect(match!.bottom).toBeCloseTo(b.bottom, 3)
    }
  })

  it('a segment of no length is not a box, and the next one starts where it would have', () => {
    const bars = renderStack({ name: 'zero', categories: ['A', 'B'], series: [[0, 5], [10, null], [5, 5]], barSize: 24, domain: [0, 20] })
    expect(bars).toHaveLength(4)
    expect(predicted.map(p => `${p.series}:${p.index}`)).toEqual(['1:0', '2:0', '0:1', '2:1'])
  })
})

describe('rechartsStack — the stacking arithmetic by itself', () => {
  it('none: each segment starts where the one before it ends; a missing one stacks as 0', () => {
    expect(rechartsStack([[2, 1], [null, 3], [4, -1]])).toEqual([[[0, 2], [0, 1]], [[2, 2], [1, 4]], [[2, 6], [4, 3]]])
  })
  it('sign: positives right from 0 and negatives left from 0, each side in series order', () => {
    expect(rechartsStack([[-2], [-3], [4], [1]], 'sign')).toEqual([[[0, -2]], [[-2, -5]], [[0, 4]], [[4, 5]]])
  })
  it('no series, no stacks', () => {
    expect(rechartsStack([])).toEqual([])
  })
  it('a value that is not a number: none restarts the next segment at its start; sign reads it as 0 (d3 / recharts)', () => {
    expect(rechartsStack([[2], [NaN], [3]])).toEqual([[[0, 2]], [[2, NaN]], [[2, 5]]])
    expect(rechartsStack([[NaN], [3]], 'sign')).toEqual([[[0, 0]], [[0, 3]]])
  })
})

describe('barSlotSpan — the slot a bar would fill, drawn or not (#1430)', () => {
  it('is the drawn bar\'s span for every bar recharts drew, and the empty slot between them for the one it did not', () => {
    const c: Case = { name: 'slots', categories: ['A', 'B'], series: [[2, 3], [null, 4], [1, 2]], barSize: 24 }
    const bars = renderCase(c)
    expect(bars).toHaveLength(5)
    let spans: ({ start: number; end: number } | null)[][] = []
    const onSpans = (s: typeof spans) => { spans = s }
    function Spans({ onSpans: report }: { onSpans: (s: typeof spans) => void }) {
      const xScale = useXAxisScale()
      if (xScale) {
        report(c.series.map((_, s) => c.categories.map((_c, index) =>
          barSlotSpan({ categories: c.categories, index, seriesCount: 3, series: s, categoryScale: xScale, barSize: 24 }))))
      }
      return null
    }
    cleanup()
    const data = c.categories.map((label, i) => Object.fromEntries([['label', label], ...c.series.map((s, k) => [`s${k}`, s[i]])]))
    render(
      <BarChart width={CHART_TEST_WIDTH} height={360} data={data} margin={{ top: 30, right: 20, bottom: 80, left: 20 }}>
        <XAxis dataKey="label" interval={0} />
        <YAxis />
        {c.series.map((_, k) => <Bar key={k} dataKey={`s${k}`} barSize={24} isAnimationActive={false} />)}
        <Spans onSpans={onSpans} />
      </BarChart>,
    )
    for (const b of bars) {
      const index = b.left < CHART_TEST_WIDTH / 2 ? 0 : 1
      const span = spans[b.series][index]!
      expect(span.start).toBeCloseTo(b.left, 3)
      expect(span.end).toBeCloseTo(b.right, 3)
    }
    // Series 1 has no bar in category A: its slot lies between series 0's and series 2's bars.
    const empty = spans[1][0]!
    const a0 = bars.find(b => b.series === 0 && b.left < CHART_TEST_WIDTH / 2)!
    const a2 = bars.find(b => b.series === 2 && b.left < CHART_TEST_WIDTH / 2)!
    expect(empty.start).toBeGreaterThan(a0.right)
    expect(empty.end).toBeLessThan(a2.left)
    expect(empty.end - empty.start).toBeCloseTo(24, 6)
  })
})

describe('a chart\'s boxes read its categories a few times over, not once per bar (#1964)', () => {
  // #1964: every band lookup built `new Set(categories)`, so a chart's boxes read the array n²
  // times — 2.4 s per render at 5,000 categories. Counting the array's element reads is exact
  // where a timing is not: a linear pass reads each element a few times, a quadratic one n times.
  const N = 2000
  const BAND = 10
  function counted(names: string[]) {
    let reads = 0
    const categories = new Proxy(names, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) reads++
        return Reflect.get(target, prop, receiver)
      },
    }) as readonly string[]
    return { categories, reads: () => reads }
  }
  function bandScale(names: readonly string[]) {
    const at = new Map(names.map((n, i) => [n, i]))
    return ((key: unknown, o?: { position?: 'start' | 'middle' | 'end' }) => {
      const i = typeof key === 'number' ? key : at.get(String(key))
      return i == null ? undefined : i * BAND + (o?.position === 'end' ? BAND : 0)
    })
  }
  const linear = (v: unknown) => 300 - Number(v) * 10
  const names = Array.from({ length: N }, (_, i) => `c${i}`)
  const values = names.map((_, i) => 1 + (i % 7))

  it('verticalBarBoxes and horizontalBarBoxes', () => {
    for (const fn of ['vertical', 'horizontal'] as const) {
      const { categories, reads } = counted([...names])
      const boxes = fn === 'vertical'
        ? verticalBarBoxes({ categories, series: [values], xScale: bandScale(names), yScale: linear, yDomain: [0, 10], barSize: 6 })
        : horizontalBarBoxes({ categories, series: [values], xScale: linear, yScale: bandScale(names), xDomain: [0, 10], barSize: 6 })
      expect(boxes).toHaveLength(N)
      expect(reads()).toBeLessThan(5 * N)
    }
  })

  it('horizontalStackedBarBoxes', () => {
    const { categories, reads } = counted([...names])
    const boxes = horizontalStackedBarBoxes({ categories, series: [values, values], xScale: linear, yScale: bandScale(names), xDomain: [0, 20], barSize: 6 })
    expect(boxes).toHaveLength(2 * N)
    expect(reads()).toBeLessThan(5 * N)
  })

  it('barSlotSpan, asked once per undefined group with one array, as BarLabelLayer asks it', () => {
    const { categories, reads } = counted([...names])
    const scale = bandScale(names)
    let found = 0
    for (let index = 0; index < N; index++) {
      if (barSlotSpan({ categories, index, seriesCount: 2, series: 1, categoryScale: scale, barSize: 4 })) found++
    }
    expect(found).toBe(N)
    expect(reads()).toBeLessThan(5 * N)
  })
})

describe('rechartsBarSlots — the arithmetic by itself', () => {
  it('centres bars and their gaps, truncating the first offset to a whole pixel', () => {
    // 3 × 24 + 2 × 4 = 80 in a 92.5-px band: (92.5 − 80) / 2 = 6.25 → 6
    expect(rechartsBarSlots({ band: 92.5, count: 3, barSize: 24 })).toEqual([
      { offset: 6, size: 24 }, { offset: 34, size: 24 }, { offset: 62, size: 24 },
    ])
  })
  it('drops the gaps before shrinking the bars', () => {
    // 3 × 24 + 8 = 80 ≥ 78, but 72 < 78: no gaps, bars keep 24 px
    expect(rechartsBarSlots({ band: 78, count: 3, barSize: 24 })).toEqual([
      { offset: 3, size: 24 }, { offset: 27, size: 24 }, { offset: 51, size: 24 },
    ])
  })
  it('shrinks every bar to 90 % of an equal share when even gapless bars do not fit', () => {
    const slots = rechartsBarSlots({ band: 20, count: 1, barSize: 24 })
    expect(slots).toHaveLength(1)
    expect(slots[0].size).toBeCloseTo(18, 9)
    expect(slots[0].offset).toBe(1)
  })
  it('without a barSize: the category gap each side, the rest shared, whole pixels', () => {
    // 10 % of 100 = 10 each side; (100 − 20 − 4) / 2 = 38
    expect(rechartsBarSlots({ band: 100, count: 2 })).toEqual([{ offset: 10, size: 38 }, { offset: 52, size: 38 }])
  })
  it('no bars, no slots', () => {
    expect(rechartsBarSlots({ band: 100, count: 0, barSize: 24 })).toEqual([])
  })
})

describe('barBaseValue', () => {
  it.each([
    [[0, 100], 0], [[-5, 5], 0], [[50, 100], 50], [[1, 1000], 1], [[-100, -20], -20], [[100, 0], 0], [[], 0],
  ] as const)('%j → %d', (domain, base) => {
    expect(barBaseValue(domain)).toBe(base)
  })
})

// ---------------------------------------------------------------------------
// Slanted axis labels, against the browser
// ---------------------------------------------------------------------------

describe('slantedTickDepth — how far a −35° label reaches below its tick', () => {
  /**
   * MEASURED in Chrome on the bundled example, 2026-12-07d (the Phase 2 kit's `ticks.json`):
   * the deepest label's `getBoundingClientRect().bottom` minus its tick point's y, at 12 px,
   * lines at baselines 10 and 24 — the grouped means (two lines), *School* × *Grade*, and the
   * 44 bars' two-digit names.
   */
  const LIVE: ReadonlyArray<readonly [string, string[], number]> = [
    ['grouped means', ['Student Assessments:', 'Pre_Score'], 83.63],
    ['School × Grade', ['Maple Ridge'], 51.28],
    ['44 bars', ['50'], 19.93],
  ]
  it.each(LIVE)('%s: within half a pixel of the browser', (_name, lines, browser) => {
    const d = slantedTickDepth(lines.map((text, i) => ({ text, fontSize: 12, baseline: 10 + i * 14 })), -35, estimateTextWidth)
    expect(Math.abs(d - browser)).toBeLessThan(0.5)
  })

  const flat = (text: string, fontSize: number) => text.length * fontSize * 0.5
  it('is the far end of the longest line, on its descent', () => {
    // 10 chars × 6 px = 60 px; sin35·60 + cos35·(10 + 0.22·12)
    const d = slantedTickDepth([{ text: 'abcdefghij', fontSize: 12, baseline: 10 }], -35, flat)
    expect(d).toBeCloseTo(Math.sin(35 * Math.PI / 180) * 60 + Math.cos(35 * Math.PI / 180) * (10 + 0.22 * 12), 9)
  })
  it('counts a second, lower line with its own baseline', () => {
    const one = slantedTickDepth([{ text: 'abcdefghij', fontSize: 12, baseline: 10 }], -35, flat)
    const two = slantedTickDepth([{ text: 'abcdefghij', fontSize: 12, baseline: 10 }, { text: 'abcdefghij', fontSize: 12, baseline: 24 }], -35, flat)
    expect(two - one).toBeCloseTo(Math.cos(35 * Math.PI / 180) * 14, 9)
  })
  it('does not depend on the angle’s sign; no lines reach nothing', () => {
    const l = [{ text: 'Jefferson', fontSize: 12, baseline: 10 }]
    expect(slantedTickDepth(l, 35, flat)).toBe(slantedTickDepth(l, -35, flat))
    expect(slantedTickDepth([], -35, flat)).toBe(0)
  })
})

describe('slantedTickReach — how far a −35° label reaches left of its tick', () => {
  /**
   * MEASURED in Chrome on the bundled example, 2026-12-07d: the first tick point's x minus the
   * leftmost `getBoundingClientRect().left` of its name's lines (12 px, baselines 10 and 24).
   */
  it.each([
    ['the grouped means’ first name', ['Student Assessments:', 'Pre_Score'], 105.37],
    ['School × Grade’s first name', ['Brookside'], 49.41],
  ] as const)('%s: within half a pixel of the browser', (_name, lines, browser) => {
    const r = slantedTickReach(lines.map((text, i) => ({ text, fontSize: 12, baseline: 10 + i * 14 })), -35, estimateTextWidth)
    expect(Math.abs(r - browser)).toBeLessThan(0.5)
  })
})

describe('slantedTickStep — name every k-th category when neighbours would collide', () => {
  // Post_Score's 44 names as the live chart drew them (Phase 1's `geometry.json`), at 12 px.
  const POST_44_NAMES = [
    '42', '43', '47', '49', '50', '52', '53', '56', '57', '58', '59', '60', '61', '62', '64', '65', '66', '67', '68', '69', '70', '71',
    '72', '73', '74', '75', '76', '77', '78', '79', '81', '82', '83', '84', '85', '86', '87', '88', '90', '91', '95', '96', '97', '98',
  ]
  const widths = POST_44_NAMES.map(s => estimateTextWidth(s, 12))
  const depth = lineHeight(12)
  // Pitches are the bands the browser drew at each width (the Phase 2 kit's `slots-1.json`).
  it('at 928 px (an 18.8-px band) every name stands — Phase 0 measured no collision there', () => {
    // "50" is 16.2 px against 15.4 px along the line: a 0.8-px brush of side bearings, within tolerance…
    expect(slantedTickStep({ widths, depth, pitch: 18.818, angleDeg: -35 })).toBe(1)
    // …which is what the tolerance is for: with none, the names thin where nothing collides.
    expect(slantedTickStep({ widths, depth, pitch: 18.818, angleDeg: -35, tolerance: 0 })).toBe(2)
  })
  it('at 728 px (14.3 px) every 2nd — Phase 0 measured "42" on "43" here', () => {
    expect(slantedTickStep({ widths, depth, pitch: 14.273, angleDeg: -35 })).toBe(2)
  })
  it('at 368 px (6.1 px) every 3rd', () => {
    expect(slantedTickStep({ widths, depth, pitch: 6.091, angleDeg: -35 })).toBe(3)
  })
  it('long names clear one another across their lines when far enough apart', () => {
    // 55-px names: at a 92-px band along = 75 ≥ 55; at 30 px across = 17.2 ≥ 15.1
    expect(slantedTickStep({ widths: Array(9).fill(55), depth, pitch: 92, angleDeg: -35 })).toBe(1)
    expect(slantedTickStep({ widths: Array(9).fill(55), depth, pitch: 30, angleDeg: -35 })).toBe(1)
    // two-line names (14 px deeper) at 30 px: across 17.2 < 29.1 and along 24.6 < 55 → every 2nd
    expect(slantedTickStep({ widths: Array(9).fill(55), depth: 14 + depth, pitch: 30, angleDeg: -35 })).toBe(2)
  })
  it('judges the RIGHT-hand neighbour’s length (each label is anchored at its end)', () => {
    expect(slantedTickStep({ widths: [10, 40], depth, pitch: 20, angleDeg: -35 })).toBe(2)
    expect(slantedTickStep({ widths: [40, 10], depth, pitch: 20, angleDeg: -35 })).toBe(1)
  })
  it('one name, or none, needs no thinning', () => {
    expect(slantedTickStep({ widths: [50], depth, pitch: 5, angleDeg: -35 })).toBe(1)
    expect(slantedTickStep({ widths: [], depth, pitch: 5, angleDeg: -35 })).toBe(1)
  })
})

/**
 * #1927 / #1929 — `categoryPitch`, the `pitch` a chart without `BarLabelLayer` thins its names by.
 * The oracle is recharts' own drawing: the distance between the first two TICK LINES it draws
 * (jsdom draws tick lines; it draws no tick words). A line chart's category axis is a POINT
 * scale, where a band has no width — reading one band's `start`/`end`, as `BarLabelLayer` can on
 * bars, reads 0 there.
 */
describe('categoryPitch — the distance between neighbouring categories (#1927, #1929)', () => {
  let pitch: number | undefined
  let bandWidth: number | undefined
  const onRead = (p: number | undefined, band: number | undefined) => { pitch = p; bandWidth = band }
  function ReadPitch({ categories, onRead }: { categories: string[]; onRead: (pitch: number | undefined, band: number | undefined) => void }) {
    const xScale = useXAxisScale()
    if (xScale) {
      const s = xScale(categories[0], { position: 'start' }); const e = xScale(categories[0], { position: 'end' })
      onRead(categoryPitch(categories, xScale), s != null && e != null ? e - s : undefined)
    }
    return null
  }
  const Read = ({ categories }: { categories: string[] }) => <ReadPitch categories={categories} onRead={onRead} />
  const tickXs = (container: HTMLElement) =>
    [...container.querySelectorAll('.recharts-xAxis .recharts-cartesian-axis-tick-line')].map(l => Number(l.getAttribute('x1')))
  const data = (categories: string[]) => categories.map((label, i) => ({ label, v: i + 1 }))

  beforeEach(() => { pitch = undefined; bandWidth = undefined })

  it('on a line chart (a point scale): the distance between two drawn ticks, though a band reads 0', () => {
    const categories = range(30).map(i => `C${i + 1}`)
    const { container } = render(
      <LineChart width={CHART_TEST_WIDTH} height={300} data={data(categories)}>
        <XAxis dataKey="label" interval={0} /><YAxis /><Line dataKey="v" isAnimationActive={false} />
        <Read categories={categories} />
      </LineChart>,
    )
    const xs = tickXs(container)
    expect(xs.length).toBeGreaterThan(1)
    expect(bandWidth).toBe(0) // why the band cannot be read here
    expect(pitch).toBeCloseTo(xs[1] - xs[0], 6)
    expect(pitch).toBeGreaterThan(0)
  })

  it('on a bar chart (a band scale): the band, as BarLabelLayer reads it', () => {
    const categories = range(12).map(i => `B${i}`)
    const { container } = render(
      <BarChart width={CHART_TEST_WIDTH} height={300} data={data(categories)}>
        <XAxis dataKey="label" interval={0} /><YAxis /><Bar dataKey="v" isAnimationActive={false} />
        <Read categories={categories} />
      </BarChart>,
    )
    const xs = tickXs(container)
    expect(pitch).toBeCloseTo(xs[1] - xs[0], 6)
    expect(pitch).toBeCloseTo(bandWidth!, 6)
  })

  it('two categories with one name: read by position, as recharts numbers the axis', () => {
    // By name, "Q1" and "Q2" would read the first and SECOND-to-last… recharts keys the axis 0…n−1.
    const categories = ['Q1', 'Q2', 'Q1', 'Q3', 'Q4']
    const { container } = render(
      <LineChart width={CHART_TEST_WIDTH} height={300} data={data(categories)}>
        <XAxis dataKey="label" interval={0} /><YAxis /><Line dataKey="v" isAnimationActive={false} />
        <Read categories={categories} />
      </LineChart>,
    )
    const xs = tickXs(container)
    expect(xs).toHaveLength(5)
    expect(pitch).toBeCloseTo(xs[1] - xs[0], 6)
  })

  it('one category has no neighbour; a scale that cannot place one gives nothing', () => {
    expect(categoryPitch(['Only'], () => 10)).toBeUndefined()
    expect(categoryPitch(['A', 'B'], () => undefined)).toBeUndefined()
    expect(categoryPitch(['A', 'B'], v => (v === 'A' ? 5 : Number.NaN))).toBeUndefined()
    expect(categoryPitch(['A', 'B'], v => (v === 'A' ? 50 : 20))).toBe(30) // a reversed axis reads a distance
  })
})
