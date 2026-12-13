/**
 * #1911 — a vertical bar chart's value labels and names, laid out for the whole chart
 * (the chart-legibility build, Phase 2, 2026-12-07d; D1, the developer's decision).
 *
 * What is held here, each against something OUTSIDE the layer that drew it:
 *  - the line under the chart says exactly how many values the chart DREW (the DOM);
 *  - a label sits over its own bar (recharts' drawn rectangles), at today's baseline when
 *    upright (the old renderer's `y − 6`);
 *  - which labels turn, which stand upright, which go below (D1's rule);
 *  - names thin to every 2nd at the 44-bar density, and a thinned category keeps its
 *    undefined-value mark (#1363);
 *  - the axis is as deep as its names, by the depth Chrome MEASURED on the live chart.
 *
 * ⚠️ jsdom computes no layout, but recharts computes its own geometry from the 800-px width
 * it is handed (`recharts-render.ts`), so every position read here is the position drawn.
 * The PICTURE — fonts, real overlap — is checked in a browser (the Phase 2 kit).
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, cleanup } from '@testing-library/react'

vi.mock('@/lib/theme-context', async (orig) => {
  const { CHART_COLORS } = await import('@/lib/chart-data')
  return { ...(await orig<typeof import('@/lib/theme-context')>()), useChartColors: () => CHART_COLORS }
})
vi.mock('recharts', async (orig) => {
  const { withSizedResponsiveContainer } = await import('@/test-support/recharts-render')
  return withSizedResponsiveContainer(await orig<typeof import('recharts')>())
})

import VerticalBarChart from './VerticalBarChart'
import { stubChartGlobals } from '@/test-support/recharts-render'
import { BARS_44_AT_928 } from '@/test-support/chart-repros'
import type { BarDatum, GroupedFrequencySection, GroupedScalarSection } from '@/lib/chart-data'

beforeEach(stubChartGlobals)
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

interface Drawn { text: string; x: number; y: number; turned: boolean }
const valueLabels = (c: HTMLElement): Drawn[] =>
  [...c.querySelectorAll('text[data-value-label]')].map(t => ({
    text: t.textContent ?? '',
    x: Number(t.getAttribute('x')),
    y: Number(t.getAttribute('y')),
    turned: /^rotate\(-90/.test(t.getAttribute('transform') ?? ''),
  }))
const bars = (c: HTMLElement) =>
  [...c.querySelectorAll('.recharts-bar')].flatMap((layer, series) =>
    [...layer.querySelectorAll('path.recharts-rectangle')].map(p => {
      const x = Number(p.getAttribute('x')); const y = Number(p.getAttribute('y'))
      const w = Number(p.getAttribute('width')); const h = Number(p.getAttribute('height'))
      return { series, left: x, right: x + w, top: Math.min(y, y + h), bottom: Math.max(y, y + h) }
    }))
const note = (c: HTMLElement) => c.querySelector('[data-hidden-values-note]')?.textContent ?? null
const names = (c: HTMLElement) =>
  [...c.querySelectorAll('text[transform="rotate(-35)"]')].map(t => t.textContent)

/** Post_Score's 44 categories with the live chart's own percentages (Phase 0's repro). */
const POST_44: BarDatum[] = BARS_44_AT_928.bars.map(([text], i) => {
  const value = parseFloat(text)
  return { label: `${42 + i}`, value, count: Math.round(value * 1.11), n: 111 }
})

describe('#1911 (a) — 44 bars in 800 px: the labels that fit, and a line saying so', () => {
  it('draws fewer than 44, none of them twice, and says exactly how many it drew', () => {
    const { container } = render(<VerticalBarChart frequencyData={POST_44} formatting={{ dataLabels: 'outside' }} />)
    const drawn = valueLabels(container)
    // Population: the chart drew its bars, and some labels.
    expect(bars(container)).toHaveLength(44)
    expect(drawn.length).toBeGreaterThan(0)
    expect(drawn.length).toBeLessThan(44)
    expect(note(container)).toBe(`${drawn.length} of 44 values shown; the rest do not fit at this width.`)
  })

  it('turns every label together, each over its own bar', () => {
    const { container } = render(<VerticalBarChart frequencyData={POST_44} formatting={{ dataLabels: 'outside' }} />)
    const drawn = valueLabels(container)
    expect(drawn.every(d => d.turned)).toBe(true)
    const rects = bars(container)
    for (const d of drawn) {
      // A turned label's anchor x is its line's baseline — inside its own bar's span.
      const own = rects.find(r => d.x >= r.left && d.x <= r.right)
      expect(own, `label ${d.text} at x=${d.x}`).toBeDefined()
      // …and it starts above that bar (its anchor is the label's bottom).
      expect(d.y).toBeLessThanOrEqual(own!.top)
    }
  })

  it('where two labels cannot both stand, the LARGER value keeps its label (D1)', () => {
    // 44 bars alternating 10.0 % and 10.1 %: tops 0.3 px apart, so no bar blocks a neighbour's
    // label (each label starts 3 px above its bar) — only the labels collide, a 15.1-px turned
    // label against a 15.9-px pitch less the 2-px gap. Placed in order, the 10.0s would win.
    const data: BarDatum[] = Array.from({ length: 44 }, (_, i) => ({ label: `${42 + i}`, value: i % 2 ? 10.1 : 10, count: 1, n: 100 }))
    const { container } = render(<VerticalBarChart frequencyData={data} formatting={{ dataLabels: 'outside' }} />)
    const texts = valueLabels(container).map(d => d.text)
    expect(texts.length).toBe(22)
    expect(new Set(texts)).toEqual(new Set(['10.1%']))
  })

  it('names every 2nd category at this density — and a thinned category keeps its undefined mark (#1363)', () => {
    const data = POST_44.map((d, i) => (i === 1 ? { ...d, value: null } : d))
    const { container } = render(<VerticalBarChart scalarData={data} metricType="mean" />)
    const shown = names(container)
    expect(shown).toHaveLength(22)
    expect(shown.slice(0, 3)).toEqual(['42', '44', '46'])
    // Category 1 ("43") lost its name to the thinning, not its "no value" mark.
    expect(container.querySelectorAll('[data-undefined-statistic]')).toHaveLength(1)
  })
})

describe('#1911 (b) — grouped bars: every label fits once turned', () => {
  // School × Grade's shape: nine schools, three grades, mostly 12.5 %.
  const schools = ['Brookside', 'Frankin', 'Franklin', 'Garfield', 'Jefferson', 'Lincoln', 'Maple Ridge', 'Roosevelt', 'Washington']
  const grade = (g: string, values: number[]) => ({
    groupValue: g,
    bars: schools.map((label, i) => ({ label, value: values[i], count: 5, n: 40 })),
  })
  const SECTION: GroupedFrequencySection = {
    metricId: 1, metricName: 'School',
    groups: [
      grade('3', [12.5, 2.5, 10, 12.5, 12.5, 12.5, 12.5, 12.5, 12.5]),
      grade('4', [12.5, 2.5, 10, 12.5, 12.5, 12.5, 12.5, 12.5, 12.5]),
      grade('5', [12.5, 0, 12.5, 12.5, 12.5, 12.5, 12.5, 12.5, 12.5]),
    ],
  }

  it('draws all 26 (the 0 draws no bar, #1444), all turned, and no line under the chart', () => {
    const { container } = render(
      <VerticalBarChart groupedFrequencyData={SECTION} groupValues={['3', '4', '5']} formatting={{ dataLabels: 'outside' }} />,
    )
    // 24-px bars at a 24-px pitch here: an upright "12.5%" (34 px) cannot, a turned one (15.1) can.
    const drawn = valueLabels(container)
    expect(bars(container)).toHaveLength(26)
    expect(drawn).toHaveLength(26)
    expect(drawn.every(d => d.turned)).toBe(true)
    expect(note(container)).toBeNull()
  })
})

describe('D1 — upright where everything fits; the exceptions', () => {
  it('a few bars keep today’s upright labels, 6 px above each bar, with no line', () => {
    const data: BarDatum[] = [3.1, 4.2, 2.5, 3.9, 1.2, 4.8, 2.2].map((value, i) => ({ label: `V${i}`, value, n: 20 }))
    const { container } = render(<VerticalBarChart scalarData={data} metricType="mean" formatting={{ dataLabels: 'outside' }} />)
    const drawn = valueLabels(container)
    expect(drawn.map(d => d.text)).toEqual(['3.1', '4.2', '2.5', '3.9', '1.2', '4.8', '2.2'])
    expect(drawn.some(d => d.turned)).toBe(false)
    const rects = bars(container)
    drawn.forEach((d, i) => {
      expect(d.x).toBeCloseTo((rects[i].left + rects[i].right) / 2, 6)
      expect(d.y).toBeCloseTo(rects[i].top - 6, 6) // the old renderer's baseline
    })
    expect(note(container)).toBeNull()
  })

  it('a 100 % bar that touches the top keeps an upright label while its neighbours turn', () => {
    // 30 bars: upright labels cannot all fit, so the chart turns them; the 100 % bar's turned
    // label would rise above the chart (30 px of top margin for a 46-px "100.0%"), its upright
    // one fits.
    const data: BarDatum[] = Array.from({ length: 30 }, (_, i) => ({ label: `C${i}`, value: i === 12 ? 100 : 10 + (i % 4), count: 1, n: 30 }))
    const { container } = render(<VerticalBarChart frequencyData={data} formatting={{ dataLabels: 'outside' }} />)
    const drawn = valueLabels(container)
    const top = drawn.find(d => d.text === '100.0%')
    expect(top).toBeDefined()
    expect(top!.turned).toBe(false)
    expect(drawn.filter(d => d.text !== '100.0%').every(d => d.turned)).toBe(true)
  })

  const GAIN: BarDatum[] = [{ label: 'A', value: 11.7, n: 9 }, { label: 'B', value: -3.1, n: 9 }, { label: 'C', value: 7.5, n: 9 }]

  it('a negative bar is labelled below its end, not over itself', () => {
    const { container } = render(
      <VerticalBarChart scalarData={GAIN} metricType="mean" formatting={{ dataLabels: 'outside', xAxisMin: -10, xAxisMax: 15 }} />,
    )
    const neg = valueLabels(container).find(d => d.text === '-3.1')
    const rect = bars(container)[1]
    expect(neg).toBeDefined()
    expect(rect.bottom).toBeGreaterThan(rect.top)
    // Upright below: the label's line box starts 3 px under the bar, so its baseline is lower still.
    expect(neg!.y).toBeGreaterThan(rect.bottom + 3)
  })

  it('…and above its base where the plot ends too close below it — never dropped for that', () => {
    // recharts' own axis here runs to −4: the bar ends 17 px above the plot's edge, a label needs 18.
    const { container } = render(<VerticalBarChart scalarData={GAIN} metricType="mean" formatting={{ dataLabels: 'outside' }} />)
    const neg = valueLabels(container).find(d => d.text === '-3.1')
    const rect = bars(container)[1]
    expect(neg).toBeDefined()
    expect(neg!.y).toBeCloseTo(rect.top - 6, 6) // the old renderer's place: 6 px above the zero line
    expect(note(container)).toBeNull()
  })

  it('inside labels: within a bar tall enough (turned when the bar is narrower than the text), none in one too short', () => {
    const data: BarDatum[] = [{ label: 'Tall', value: 80, n: 9 }, { label: 'Short', value: 2, n: 9 }]
    const { container } = render(<VerticalBarChart scalarData={data} metricType="mean" formatting={{ dataLabels: 'inside', xAxisMax: 100 }} />)
    const drawn = valueLabels(container)
    const [tall, short] = bars(container)
    expect(short.bottom - short.top).toBeLessThan(12) // under one line of 12-px text
    expect(drawn.map(d => d.text)).toEqual(['80.0'])
    // "80.0" at weight 500 is about 27 px, the bar 24: it turns. A turned label's anchor x is its
    // baseline, 1.04 em right of its box's left edge and 0.22 em left of its right edge.
    expect(drawn[0].turned).toBe(true)
    expect(drawn[0].x - 1.04 * 12).toBeGreaterThanOrEqual(tall.left - 0.5)
    expect(drawn[0].x + 0.22 * 12).toBeLessThanOrEqual(tall.right + 0.5)
    expect(drawn[0].y).toBeGreaterThan(tall.top)
    expect(drawn[0].y).toBeLessThan(tall.bottom)
    expect(note(container)).toBe('1 of 2 values shown; the rest do not fit at this width.')
  })

  it('with confidence intervals, a label sits above its bar’s whisker, not on it', () => {
    // The old renderer put every label 6 px above the bar's top — on the whisker, which runs
    // higher. The whisker is drawn by recharts' <ErrorBar>; its highest point is the oracle.
    const data: BarDatum[] = [
      { label: 'A', value: 40, n: 30, ciLower: 30, ciUpper: 50 },
      { label: 'B', value: 55, n: 30, ciLower: 47, ciUpper: 63 },
      { label: 'C', value: 35, n: 30, ciLower: 29, ciUpper: 41 },
    ]
    const { container } = render(
      <VerticalBarChart scalarData={data} metricType="mean" showCI formatting={{ dataLabels: 'outside', xAxisMin: 0, xAxisMax: 100 }} />,
    )
    const drawn = valueLabels(container)
    const lines = [...container.querySelectorAll('.recharts-errorBar line')].map(l => ({
      x: (Number(l.getAttribute('x1')) + Number(l.getAttribute('x2'))) / 2,
      top: Math.min(Number(l.getAttribute('y1')), Number(l.getAttribute('y2'))),
    }))
    expect(lines.length).toBeGreaterThan(0)
    expect(drawn).toHaveLength(3)
    for (const d of drawn) {
      const whiskerTop = Math.min(...lines.filter(l => Math.abs(l.x - d.x) < 3).map(l => l.top))
      expect(Number.isFinite(whiskerTop)).toBe(true)
      expect(d.y).toBeCloseTo(whiskerTop - 6, 6) // today's baseline gap, from the whisker's end
    }
  })

  it('labels off: no value labels and no line', () => {
    const { container } = render(<VerticalBarChart frequencyData={POST_44} formatting={{ dataLabels: 'none' }} />)
    expect(valueLabels(container)).toHaveLength(0)
    expect(note(container)).toBeNull()
  })
})

describe('#1911 (c) — the axis is as deep as its names, so the legend starts below them', () => {
  /**
   * MEASURED in Chrome on the bundled example (2026-12-07d, the Phase 2 kit's `ticks.json`):
   * the name "Student Assessments: / Pre_Score" reaches 83.63 px below its tick point, and the
   * tick point is 8 px below the axis line — 91.63 px of axis. recharts gave it 30, and put
   * the legend under those 30.
   */
  it('keeps the first name inside the chart: the plot starts at least as far in as it reaches left', () => {
    // MEASURED in Chrome (2026-12-07d): "Student Assessments: / Pre_Score" reaches 105.37 px left of
    // its tick, and was cut at 368 px. The first tick sits at the plot's left edge plus half a band.
    const sections: GroupedScalarSection[] = ['Pre_Score', 'Post_Score'].map((v, i) => ({
      metricId: i + 1, metricName: `Student Assessments: ${v}`,
      groups: [{ groupValue: 'East', value: 60 + i, n: 9 }],
    }))
    const { container } = render(<VerticalBarChart groupedScalarData={sections} groupValues={['East']} metricType="mean" />)
    const plotLeft = Number(container.querySelector('defs clipPath rect')!.getAttribute('x'))
    expect(plotLeft).toBeGreaterThanOrEqual(105.37)
    // Control: a short first name leaves the margin as it always was (20 px + the 60-px axis).
    cleanup()
    const { container: short } = render(<VerticalBarChart scalarData={[{ label: 'A', value: 3, n: 9 }, { label: 'B', value: 4, n: 9 }]} metricType="mean" />)
    expect(Number(short.querySelector('defs clipPath rect')!.getAttribute('x'))).toBe(80)
  })

  it('gives the grouped means’ two-line names at least the 91.63 px Chrome measured', () => {
    const sections: GroupedScalarSection[] = ['Pre_Score', 'Post_Score', 'Score Gain'].map((v, i) => ({
      metricId: i + 1, metricName: `Student Assessments: ${v}`,
      groups: [{ groupValue: 'East', value: 60 + i, n: 9 }, { groupValue: 'West', value: 65 + i, n: 9 }],
    }))
    const { container } = render(<VerticalBarChart groupedScalarData={sections} groupValues={['East', 'West']} metricType="mean" />)
    const clip = container.querySelector('defs clipPath rect')
    expect(clip).not.toBeNull()
    const plotBottom = Number(clip!.getAttribute('y')) + Number(clip!.getAttribute('height'))
    // Below the plot: the axis, then (jsdom measures the HTML legend at 0) the 8-px margin.
    const axis = 360 - 8 - plotBottom
    expect(axis).toBeGreaterThanOrEqual(91.63)
    expect(axis).toBeLessThan(91.63 + 8) // room for the names, not a band of white
  })
})
