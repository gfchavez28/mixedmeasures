/**
 * The *Patterns* option in the drawn charts and at its controls (decided 2026-12-08; the
 * chart-legibility build's Phase 3 step 2, part 2). `lib/chart-fills-patterns.test.ts` holds the
 * rules; this file holds what the charts DREW with them:
 *  - black and white draws ink, paper and ink-on-paper patterns, every bar outlined, and no
 *    colour of the palette anywhere (bars, lines, dots, names) — each with Off as its control;
 *  - *With color* patterns the second group, where Off draws it plain;
 *  - a legend swatch draws the same pattern as its bars, outline included;
 *  - an inside label reads on its bar (white on ink, ink on paper);
 *  - a stacked bar's segments take the option, and Off patterns an answer past the palette;
 *  - the three controls offer the three settings, and the dumbbell greys out *With color*
 *    saying why.
 *
 * jsdom draws no picture: the look is checked in a browser (`phase3/patterns/` kit).
 */
import { describe, it, expect, afterEach, beforeEach, beforeAll, vi } from 'vitest'
import { render, cleanup, fireEvent, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'

vi.mock('@/lib/theme-context', async (orig) => {
  const { CHART_COLORS } = await import('@/lib/chart-data')
  return { ...(await orig<typeof import('@/lib/theme-context')>()), useChartColors: () => CHART_COLORS }
})
vi.mock('recharts', async (orig) => {
  const { withSizedResponsiveContainer } = await import('@/test-support/recharts-render')
  return withSizedResponsiveContainer(await orig<typeof import('recharts')>())
})

import VerticalBarChart from './VerticalBarChart'
import GroupedScalarBarChart from './GroupedScalarBarChart'
import FrequencyBarChart from './FrequencyBarChart'
import LineChartComponent from './LineChart'
import DumbbellChart from './DumbbellChart'
import StackedHorizontalBarChart from './StackedHorizontalBarChart'
import QualComparisonBar from '@/components/qualitative-analysis/QualComparisonBar'
import { DUMBBELL_WITH_COLOR_NOTE, DUMBBELL_WITH_COLOR_SENTENCE, PatternsSelect } from './PatternsSelect'
import { stubChartGlobals } from '@/test-support/recharts-render'
import { CHART_COLORS, GROUP_COMPARISON_COLORS, GROUP_TEXT_COLORS, resolveColorPalette } from '@/lib/chart-data'
import { BW_LIGHT, type PatternMode } from '@/lib/chart-fills'
import type { DumbbellData, GroupedScalarSection, LineChartData, StackedBarData } from '@/lib/chart-data'
import type { DemographicComparisonResponse } from '@/lib/api'

beforeAll(() => {
  // Radix Select's open path calls these; jsdom has none of them.
  Element.prototype.scrollIntoView ??= vi.fn()
  Element.prototype.hasPointerCapture ??= vi.fn(() => false)
  Element.prototype.releasePointerCapture ??= vi.fn()
})
beforeEach(stubChartGlobals)
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const { ink, paper, grey } = BW_LIGHT
const SCHOOLS = ['Brookside', 'Frankin', 'Franklin', 'Garfield', 'Jefferson', 'Lincoln', 'Maple Ridge', 'Roosevelt', 'Washington']
const SECTIONS: GroupedScalarSection[] = ['Pre_Score', 'Post_Score'].map((v, i) => ({
  metricId: i + 1,
  metricName: `Student Assessments: ${v}`,
  groups: SCHOOLS.map((g, gi) => ({ groupValue: g, value: 60 + gi + i, n: 9 })),
}))

/** Each drawn series' first rectangle. */
const seriesRects = (root: Element) =>
  [...root.querySelectorAll('.recharts-bar')].map(layer => layer.querySelector('path.recharts-rectangle')!)
const seriesFills = (root: Element) => seriesRects(root).map(r => r.getAttribute('fill'))
function patternFor(fill: string, within: Element): Element | null {
  const id = /^url\(#(.+)\)$/.exec(fill)?.[1]
  return id ? within.closest('svg')!.querySelector(`pattern[id="${id}"]`) : null
}
/** Every colour a subtree paints with — fills and strokes, patterns' insides included. */
const paints = (root: Element) => new Set(
  [...root.querySelectorAll('*')].flatMap(el => [el.getAttribute('fill'), el.getAttribute('stroke')]).filter((v): v is string => !!v),
)
const lower = (xs: readonly string[]) => xs.map(x => x.toLowerCase())

describe('black and white — the vertical grouped bars', () => {
  const draw = (patterns: PatternMode) =>
    render(<VerticalBarChart groupedScalarData={SECTIONS} groupValues={SCHOOLS} metricType="mean" formatting={{ patterns }} />)

  it('draws ink, paper, then ink-on-paper patterns, and outlines every bar in ink', () => {
    const { container } = draw('bw')
    const fills = seriesFills(container)
    expect(fills.slice(0, 2)).toEqual([ink, paper])
    expect(fills[4]).toBe(grey)
    const third = patternFor(fills[2]!, seriesRects(container)[2])!
    expect(third.getAttribute('data-pattern')).toBe('diagonal')
    expect(third.querySelector('rect')!.getAttribute('fill')).toBe(paper)
    expect(third.querySelector('line')!.getAttribute('stroke')).toBe(ink)
    expect(seriesRects(container).map(r => r.getAttribute('stroke'))).toEqual(Array(9).fill(ink))
  })

  it('paints with no colour of the palette — Off, its control, paints all eight', () => {
    const bw = draw('bw').container.querySelector('svg.recharts-surface')!
    const used = paints(bw)
    expect(lower(GROUP_COMPARISON_COLORS).filter(c => used.has(c))).toEqual([])
    cleanup()
    const off = paints(draw('off').container.querySelector('svg.recharts-surface')!)
    expect(lower(GROUP_COMPARISON_COLORS).filter(c => off.has(c))).toHaveLength(8)
  })

  it('the legend draws each swatch as its bars — outlined, the same pattern, at 14 px', () => {
    const { container } = draw('bw')
    const legend = container.querySelector('[data-group-legend]')!
    const swatches = [...legend.querySelectorAll('[data-fill-swatch]')]
    expect(swatches.map(s => s.getAttribute('data-fill-swatch'))).toEqual(
      ['solid', 'solid', 'diagonal', 'dots', 'solid', 'horizontal', 'crosshatch', 'vertical', 'backDiagonal'],
    )
    expect(swatches.every(s => s.getAttribute('width') === '14')).toBe(true)
    // A paper swatch is visible only by its outline.
    expect(swatches[1].querySelector('rect')!.getAttribute('stroke')).toBe(ink)
    const barPattern = patternFor(seriesFills(container)[3]!, seriesRects(container)[3])!
    expect(swatches[3].querySelector('pattern')!.innerHTML).toBe(barPattern.innerHTML)
  })
})

describe('black and white — the horizontal charts', () => {
  it('grouped bars: ink, paper, a pattern, every bar outlined; names in the text colour', () => {
    const { container } = render(<GroupedScalarBarChart sections={SECTIONS} groupValues={SCHOOLS} metricType="mean" formatting={{ patterns: 'bw' }} />)
    const svg = container.querySelector('svg.recharts-surface')!
    expect(seriesFills(svg).slice(0, 2)).toEqual([ink, paper])
    expect(seriesRects(svg).map(r => r.getAttribute('stroke'))).toEqual(Array(9).fill(ink))
    // The legend's names: no group shade.
    const names = [...container.querySelectorAll('[data-group-legend] span > span')].map(s => (s as HTMLElement).style.color).filter(Boolean)
    expect(new Set(names)).toEqual(new Set([CHART_COLORS.text].map(hex => `rgb(${hex.slice(1).match(/../g)!.map(h => parseInt(h, 16)).join(', ')})`)))
  })

  it('grouped FREQUENCY bars: ink, paper, a pattern, every bar outlined', () => {
    const scale = ['1', '2', '3']
    const metric = {
      id: 1, name: 'Math_Anxiety', input_source_label: 'Math_Anxiety', origin_context: null, metric_type: 'frequency_distribution',
      results: SCHOOLS.slice(0, 3).map((g, gi) => ({
        id: gi + 1, group_value: g, valid_n: 10, total_n: 10, computed_at: '2026-12-08T00:00:00Z',
        result_data: { scale_order: scale, counts: { 1: 3, 2: 3, 3: 4 }, percentages: { 1: 30, 2: 30, 3: 40 } },
      })),
    } as unknown as import('@/lib/api').MetricDefinitionResponse
    const { container } = render(<FrequencyBarChart metrics={[metric]} formatting={{ patterns: 'bw' }} />)
    const svg = container.querySelector('svg.recharts-surface')!
    const fills = seriesFills(svg)
    expect(fills.slice(0, 2)).toEqual([ink, paper])
    expect(patternFor(fills[2]!, seriesRects(svg)[2])?.getAttribute('data-pattern')).toBe('diagonal')
    expect(seriesRects(svg).map(r => r.getAttribute('stroke'))).toEqual(Array(3).fill(ink))
    expect(lower(GROUP_COMPARISON_COLORS).filter(c => paints(container).has(c))).toEqual([])
  })
})

describe('With color', () => {
  it('patterns the second group, where Off draws it plain', () => {
    const color = render(<GroupedScalarBarChart sections={SECTIONS} groupValues={SCHOOLS} metricType="mean" formatting={{ patterns: 'color' }} />)
    const svg = color.container.querySelector('svg.recharts-surface')!
    const fills = seriesFills(svg)
    expect(fills[0]).toBe(GROUP_COMPARISON_COLORS[0])
    const second = patternFor(fills[1]!, seriesRects(svg)[1])!
    expect(second.getAttribute('data-pattern')).toBe('diagonal')
    expect(second.querySelector('rect')!.getAttribute('fill')).toBe(GROUP_COMPARISON_COLORS[1])
    cleanup()
    const off = render(<GroupedScalarBarChart sections={SECTIONS} groupValues={SCHOOLS} metricType="mean" formatting={{ patterns: 'off' }} />)
    expect(seriesFills(off.container.querySelector('svg.recharts-surface')!)[1]).toBe(GROUP_COMPARISON_COLORS[1])
  })
})

describe('a value label inside a bar reads on its bar', () => {
  const three = [{ ...SECTIONS[0], groups: SECTIONS[0].groups.slice(0, 3).map(g => ({ ...g, value: 80 })) }]
  /** The labels reading `text`, top to bottom — the horizontal bars' group order. */
  const labels = (root: Element, text: string) =>
    [...root.querySelectorAll('text')].filter(t => t.textContent === text).sort((a, b) => Number(a.getAttribute('y')) - Number(b.getAttribute('y')))

  it('black and white (horizontal bars): white on the ink bar, black on the paper bar, a paper backing under the patterned one', () => {
    const { container } = render(
      <GroupedScalarBarChart sections={three} groupValues={SCHOOLS.slice(0, 3)} metricType="mean" formatting={{ patterns: 'bw', dataLabels: 'inside', xAxisMax: 100 }} />,
    )
    const l = labels(container, '80.0')
    expect(l).toHaveLength(3)
    expect(l.map(t => t.getAttribute('fill'))).toEqual(['#ffffff', '#000000', '#000000'])
    // #1983: a backing, not a halo — no label carries a stroke; the patterned bar's label has a
    // rectangle of the paper drawn just before it (under it), around the point it is drawn at.
    expect(l.every(t => t.getAttribute('stroke') === null)).toBe(true)
    const backings = [...container.querySelectorAll('[data-label-backing]')]
    expect(backings.map(b => b.getAttribute('fill'))).toEqual([paper])
    const [b] = backings
    expect(b.nextElementSibling).toBe(l[2])
    const [x, y, w, h] = ['x', 'y', 'width', 'height'].map(a => Number(b.getAttribute(a)))
    const [lx, ly] = [Number(l[2].getAttribute('x')), Number(l[2].getAttribute('y'))]
    expect(lx).toBeGreaterThanOrEqual(x)
    expect(lx).toBeLessThanOrEqual(x + w)
    expect(ly).toBeGreaterThanOrEqual(y)
    expect(ly).toBeLessThanOrEqual(y + h)
  })

  // 12-13c: on a THIN bar the label's box fills the bar's height, and the padded backing stood
  // 1 px above and below it (seen in #1983's after-picture). It is held inside its bar.
  it('a patterned thin bar: the label’s backing never reaches past its bar', () => {
    const { container } = render(
      <GroupedScalarBarChart sections={three} groupValues={SCHOOLS.slice(0, 3)} metricType="mean"
        formatting={{ patterns: 'bw', dataLabels: 'inside', xAxisMax: 100, barSize: 16, dataLabelFontSize: 9 }} />,
    )
    const l = labels(container, '80.0')
    expect(l, 'the thin bars still hold their labels — else this case proves nothing').toHaveLength(3)
    const [b] = [...container.querySelectorAll('[data-label-backing]')]
    expect(b.nextElementSibling).toBe(l[2])
    const [x, y, w, h] = ['x', 'y', 'width', 'height'].map(a => Number(b.getAttribute(a)))
    const bar = seriesRects(container)[2]
    const [bx, by, bw, bh] = ['x', 'y', 'width', 'height'].map(a => Number(bar.getAttribute(a)))
    expect(bh, 'a thin bar — the premise').toBeLessThanOrEqual(12)
    expect(y).toBeGreaterThanOrEqual(by - 1e-6)
    expect(y + h).toBeLessThanOrEqual(by + bh + 1e-6)
    expect(x).toBeGreaterThanOrEqual(bx - 1e-6)
    expect(x + w).toBeLessThanOrEqual(bx + bw + 1e-6)
  })

  // #1942 (2026-12-11b): Off kept white on every bar; it now reads on each group's colour too —
  // white on violet (#7c3aed), black on orange (#ea580c, white 3.56:1) and cyan (#0891b2, 3.68:1).
  it('Off: black or white by each group’s colour, no backing on a solid bar (horizontal bars)', () => {
    const { container } = render(
      <GroupedScalarBarChart sections={three} groupValues={SCHOOLS.slice(0, 3)} metricType="mean" formatting={{ dataLabels: 'inside', xAxisMax: 100 }} />,
    )
    const l = labels(container, '80.0')
    expect(l).toHaveLength(3)
    expect(l.map(t => t.getAttribute('fill'))).toEqual(['#ffffff', '#000000', '#000000'])
    expect(container.querySelectorAll('[data-label-backing]')).toHaveLength(0)
  })

  it('black and white (vertical bars, the shared label layer): one white, two black, one backed — Off by colour, none backed', () => {
    const fills = (patterns: PatternMode) => {
      const { container } = render(
        // From 0: with every value 80 an automatic axis would start AT 80 and draw no bar.
        <VerticalBarChart groupedScalarData={three} groupValues={SCHOOLS.slice(0, 3)} metricType="mean" formatting={{ patterns, dataLabels: 'inside', xAxisMin: 0, xAxisMax: 100 }} />,
      )
      const l = [...container.querySelectorAll('[data-value-label]')]
      const out = {
        fill: l.map(t => t.getAttribute('fill')).sort(),
        backing: [...container.querySelectorAll('[data-label-backing]')].map(b => b.getAttribute('fill')),
      }
      cleanup()
      return out
    }
    expect(fills('bw')).toEqual({ fill: ['#000000', '#000000', '#ffffff'], backing: [paper] })
    expect(fills('off')).toEqual({ fill: ['#000000', '#000000', '#ffffff'], backing: [] })
  })

  it('…and the vertical grouped FREQUENCY bars, the label layer’s other grouped arm', () => {
    const freq = {
      metricId: 1, metricName: 'Q1',
      groups: SCHOOLS.slice(0, 3).map(g => ({ groupValue: g, bars: [{ label: 'Yes', value: 80, count: 8, n: 10 }] })),
    }
    const { container } = render(
      <VerticalBarChart groupedFrequencyData={freq} groupValues={SCHOOLS.slice(0, 3)} formatting={{ patterns: 'bw', dataLabels: 'inside', xAxisMin: 0, xAxisMax: 100 }} />,
    )
    const l = [...container.querySelectorAll('[data-value-label]')]
    expect(l.map(t => t.getAttribute('fill')).sort()).toEqual(['#000000', '#000000', '#ffffff'])
    expect([...container.querySelectorAll('[data-label-backing]')].map(b => b.getAttribute('fill'))).toEqual([paper])
  })
})

describe('the line chart', () => {
  const data: LineChartData = {
    xLabels: ['Pre_Score', 'Post_Score'],
    series: SCHOOLS.slice(0, 4).map((g, gi) => ({
      groupValue: g,
      points: ['Pre_Score', 'Post_Score'].map((label, i) => ({ label, metricId: i + 1, value: 60 + gi + i, n: 9 })),
    })),
  }

  it('black and white: every line ink, each its own dash from the first (solid, dashed, dotted, solid)', () => {
    const { container } = render(<LineChartComponent data={data} metricType="mean" formatting={{ patterns: 'bw' }} />)
    const lines = [...container.querySelectorAll('.recharts-line-curve')]
    expect(lines.map(l => l.getAttribute('stroke'))).toEqual(Array(4).fill(ink))
    expect(lines.map(l => l.getAttribute('stroke-dasharray'))).toEqual([null, '6 3', '2 3', null])
    const swatches = [...container.querySelectorAll('[data-line-swatch]')]
    expect(swatches.map(s => s.getAttribute('data-dash'))).toEqual(['solid', '6 3', '2 3', 'solid'])
    expect(lower(GROUP_COMPARISON_COLORS).filter(c => paints(container).has(c))).toEqual([])
  })

  it('Off, its control: four colours, four solid lines', () => {
    const { container } = render(<LineChartComponent data={data} metricType="mean" />)
    const lines = [...container.querySelectorAll('.recharts-line-curve')]
    expect(lines.map(l => l.getAttribute('stroke'))).toEqual(GROUP_COMPARISON_COLORS.slice(0, 4))
    expect(lines.map(l => l.getAttribute('stroke-dasharray'))).toEqual(Array(4).fill(null))
  })
})

describe('the dumbbell', () => {
  const data: DumbbellData = {
    groupValues: SCHOOLS.slice(0, 3),
    rows: [{ label: 'Pre_Score', metricId: 1, dots: SCHOOLS.slice(0, 3).map((g, gi) => ({ groupValue: g, value: 60 + gi * 5, n: 9 })) }],
  }

  it('black and white: ink dots and names in the text colour — no group colour or name shade anywhere', () => {
    const { container } = render(<DumbbellChart data={data} metricType="mean" formatting={{ patterns: 'bw' }} />)
    const used = paints(container)
    expect(used.has(ink)).toBe(true)
    expect(lower([...GROUP_COMPARISON_COLORS.slice(0, 3), ...GROUP_TEXT_COLORS.slice(0, 3)]).filter(c => used.has(c))).toEqual([])
    expect(used.has(CHART_COLORS.text)).toBe(true)
  })

  it('Off, its control: the three group colours are drawn', () => {
    const used = paints(render(<DumbbellChart data={data} metricType="mean" />).container)
    expect(lower(GROUP_COMPARISON_COLORS.slice(0, 3)).filter(c => used.has(c))).toHaveLength(3)
  })
})

describe('a stacked bar’s segments', () => {
  const answers = ['1', '2', '3', '4', '5', '6']
  const likert = resolveColorPalette('likert5')
  const data: StackedBarData = {
    responseLabels: answers,
    colors: Object.fromEntries(answers.map((a, i) => [a, likert[i % 5]])),
    rows: [{ label: 'Q1', metricId: 1, totalN: 60, segments: answers.map(a => ({ label: a, count: 10, percentage: 100 / 6 })) }],
  }
  const draw = (patterns: PatternMode) => render(
    <StackedHorizontalBarChart data={data} mode="100%" formatting={{ colorPalette: 'likert5', patterns }} />,
  )

  it('Off: the sixth answer — past Likert’s five colours — is its first colour striped, not a twin of the first', () => {
    const { container } = draw('off')
    const fills = seriesFills(container)
    expect(fills.slice(0, 5)).toEqual(likert)
    const sixth = patternFor(fills[5]!, seriesRects(container)[5])!
    expect(sixth.getAttribute('data-pattern')).toBe('diagonal')
    expect(sixth.querySelector('rect')!.getAttribute('fill')).toBe(likert[0])
  })

  // #1983, 12-13c — a patterned segment's label sits on a backing held inside ITS segment. A 12-px
  // label's line box (~15.1 px) nearly fills a 16-px segment, so the padded backing (+1 px each way)
  // reached past it until it was clipped (measured: an 11-px label left room and could not tell).
  it('With color: each patterned segment’s label backing lies inside that segment', () => {
    const { container } = render(
      <StackedHorizontalBarChart data={data} mode="100%" formatting={{ colorPalette: 'likert5', patterns: 'color', barSize: 16, dataLabelFontSize: 12 }} />,
    )
    const backings = [...container.querySelectorAll('[data-label-backing]')]
    expect(backings.length, 'patterned segments with a shown label — else this case proves nothing').toBeGreaterThan(0)
    const segs = seriesRects(container).map(r => ['x', 'y', 'width', 'height'].map(a => Number(r.getAttribute(a))))
    for (const b of backings) {
      const [x, y, w, h] = ['x', 'y', 'width', 'height'].map(a => Number(b.getAttribute(a)))
      const holder = segs.find(([sx, , sw]) => x + w / 2 >= sx && x + w / 2 <= sx + sw)!
      const [sx, sy, sw, sh] = holder
      expect(x).toBeGreaterThanOrEqual(sx - 1e-6)
      expect(x + w).toBeLessThanOrEqual(sx + sw + 1e-6)
      expect(y).toBeGreaterThanOrEqual(sy - 1e-6)
      expect(y + h).toBeLessThanOrEqual(sy + sh + 1e-6)
    }
  })

  it('With color: the second answer is patterned, and its legend swatch draws that pattern', () => {
    const { container } = draw('color')
    const fills = seriesFills(container)
    const second = patternFor(fills[1]!, seriesRects(container)[1])!
    expect(second.getAttribute('data-pattern')).toBe('diagonal')
    const swatch = container.querySelectorAll('[data-fill-swatch]')[1]
    expect(swatch.getAttribute('data-fill-swatch')).toBe('diagonal')
    expect(swatch.querySelector('pattern')!.innerHTML).toBe(second.innerHTML)
  })

  it('black and white: ink and paper, outlined; the label on paper reads black, on ink white', () => {
    const { container } = draw('bw')
    const fills = seriesFills(container)
    expect(fills.slice(0, 2)).toEqual([ink, paper])
    expect(seriesRects(container).every(r => r.getAttribute('stroke') === ink)).toBe(true)
    // Left to right, the segments' labels: answer 1 on ink, answer 2 on paper.
    const l = [...container.querySelectorAll('text')].filter(t => /%$/.test(t.textContent ?? '') && t.getAttribute('text-anchor') === 'middle')
      .sort((a, b) => Number(a.getAttribute('x')) - Number(b.getAttribute('x')))
    expect(l).toHaveLength(6)
    expect(l.slice(0, 2).map(t => t.getAttribute('fill'))).toEqual(['#ffffff', '#000000'])
  })

  it('black and white names each GROUP in the text colour — Off, its control, in the group’s shade', () => {
    const shade = GROUP_TEXT_COLORS[0]
    const grouped: StackedBarData = {
      ...data,
      rows: [{ ...data.rows[0], groupLabel: 'Brookside', groupColor: shade, metricLabel: 'Q1', isGroupEnd: true }],
    }
    const draw2 = (patterns: PatternMode) => render(<StackedHorizontalBarChart data={grouped} mode="100%" formatting={{ colorPalette: 'likert5', patterns }} />).container
    expect(paints(draw2('off')).has(shade)).toBe(true)
    cleanup()
    const bw = paints(draw2('bw'))
    expect(bw.has(shade)).toBe(false)
    expect(bw.has(CHART_COLORS.text)).toBe(true)
  })
})

describe('the qualitative comparison bar', () => {
  const data = {
    groups: SCHOOLS.slice(0, 3),
    group_totals: Object.fromEntries(SCHOOLS.slice(0, 3).map(g => [g, { n: 10, participants: 10, total_segments: 10, total_word_count: 100, without_coding: 0 }])),
    codes: [{
      code_id: 1, code_name: 'Trust', category_name: null,
      by_group: Object.fromEntries(SCHOOLS.slice(0, 3).map((g, gi) => [g, { count: gi + 1, proportion: (gi + 1) / 10, undefined_reason: null, passages: gi + 1 }])),
      delta_proportion: null, test: null,
    }],
  } as unknown as DemographicComparisonResponse

  it('takes the option: black and white draws ink and paper, outlined', () => {
    const { container } = render(<QualComparisonBar data={data} patterns="bw" />)
    expect(seriesFills(container).slice(0, 2)).toEqual([ink, paper])
    expect(seriesRects(container).every(r => r.getAttribute('stroke') === ink)).toBe(true)
  })

  it('Off, its control: the group colours', () => {
    const { container } = render(<QualComparisonBar data={data} />)
    expect(seriesFills(container)).toEqual(GROUP_COMPARISON_COLORS.slice(0, 3))
  })
})

describe('the control', () => {
  const optionNamed = (name: RegExp) => screen.getAllByRole('option').find(o => name.test(o.textContent ?? ''))

  it('offers Off, With color and Black and white, showing the current one', () => {
    render(<label>Patterns<PatternsSelect value="bw" onChange={vi.fn()} /></label>)
    const trigger = screen.getByRole('combobox', { name: /Patterns/ })
    expect(trigger).toHaveTextContent('Black and white')
    fireEvent.keyDown(trigger, { key: 'Enter' })
    expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual(['Off', 'With color', 'Black and white'])
  })

  it('reads a value it does not know as Off', () => {
    render(<label>Patterns<PatternsSelect value="stripes" onChange={vi.fn()} /></label>)
    expect(screen.getByRole('combobox', { name: /Patterns/ })).toHaveTextContent('Off')
  })

  it('on a dumbbell greys out With color with its reason; the trigger says why while it is the value', () => {
    render(
      <>
        <label>Patterns<PatternsSelect value="color" onChange={vi.fn()} withColorUnavailable={DUMBBELL_WITH_COLOR_NOTE} describedBy="note" /></label>
        <span id="note" className="sr-only">{DUMBBELL_WITH_COLOR_SENTENCE}</span>
      </>,
    )
    const trigger = screen.getByRole('combobox', { name: /Patterns/ })
    expect(trigger).toHaveAccessibleDescription(DUMBBELL_WITH_COLOR_SENTENCE)
    fireEvent.keyDown(trigger, { key: 'Enter' })
    expect(optionNamed(/With color/)).toHaveAttribute('aria-disabled', 'true')
    expect(optionNamed(/With color/)).toHaveTextContent(DUMBBELL_WITH_COLOR_NOTE)
    expect(optionNamed(/Black and white/)).not.toHaveAttribute('aria-disabled', 'true')
  })
})
