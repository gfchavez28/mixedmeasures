/**
 * #1932 — the dumbbell, box plot and Q–Q plot drew in a constant-size `viewBox` that the browser
 * scaled to the chart's width, so in a 640-px window (charts 368 px wide) their 12-px text was
 * drawn at about 6 px. They now lay out in their container's own width (`useDrawWidth`), up to the
 * drawing they always had.
 *
 * jsdom lays nothing out, so the container's width is given here (`clientWidth`); the drawn SIZE
 * is read in a real browser by `npm run test:charts` (`MIN_DRAWN_SCALE`). What these pin is each
 * rule where it alone decides: the width the drawing takes, the name column it keeps, a row name
 * cut to that column, the box plot's angled names placed for the width it is drawn in.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'

vi.mock('@/lib/theme-context', async (orig) => {
  const { CHART_COLORS } = await import('@/lib/chart-data')
  return { ...(await orig<typeof import('@/lib/theme-context')>()), useChartColors: () => CHART_COLORS }
})

import { drawWidth, useDrawWidth, MIN_DRAW_WIDTH } from './useDrawWidth'
import DumbbellChart from './DumbbellChart'
import BoxPlotChart from './BoxPlotChart'
import QQPlotChart from './QQPlotChart'
import type { DumbbellData } from '@/lib/chart-data'
import type { GroupStat, QQSummary } from '@/lib/api'
import { estimateTextWidth, LINE_ASCENT_EM, LINE_DESCENT_EM } from '@/lib/chart-text-layout'

/** The width every element reports — jsdom's is 0, which `useDrawWidth` reads as "not measured". */
function containerWidth(px: number) {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => px })
}

afterEach(() => {
  cleanup()
  // Back to jsdom's own (Element.prototype's) getter.
  delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth
  vi.unstubAllGlobals()
})

const viewBoxWidth = (container: HTMLElement) =>
  Number((container.querySelector('svg[viewBox]')!.getAttribute('viewBox') ?? '').split(' ')[2])

describe('drawWidth — the rule', () => {
  it('is the natural width until a width is measured (jsdom, and the first render)', () => {
    expect(drawWidth(0, 700)).toBe(700)
  })
  it('is the container’s width when narrower, the natural width when wider', () => {
    expect(drawWidth(368, 700)).toBe(368)
    expect(drawWidth(618, 640)).toBe(618)
    expect(drawWidth(928, 640)).toBe(640)
  })
  it('never lays out narrower than MIN_DRAW_WIDTH — below it the drawing scales, as every width did before', () => {
    expect(drawWidth(200, 700)).toBe(MIN_DRAW_WIDTH)
  })
})

describe('useDrawWidth — measures, and follows a resize', () => {
  function Probe({ style }: { style?: React.CSSProperties }) {
    const { ref, width } = useDrawWidth(700)
    return <div ref={ref} style={style} data-width={width} />
  }

  it('reads the width at mount and takes the ResizeObserver’s later one, for the element it observes', async () => {
    let deliver: ((entries: { contentRect: { width: number } }[]) => void) | null = null
    let observedElement: Element | null = null
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: typeof deliver) { deliver = cb }
      observe(el: Element) { observedElement = el }
      disconnect() {}
    })
    containerWidth(368)
    const { container } = render(<Probe />)
    const probe = container.querySelector('[data-width]')!
    expect(probe.getAttribute('data-width')).toBe('368')
    expect(observedElement).toBe(probe)
    await act(async () => {
      deliver!([{ contentRect: { width: 500 } }])
      await new Promise(r => setTimeout(r, 50))
    })
    expect(probe.getAttribute('data-width')).toBe('500')
  })

  it('leaves the element’s padding out: the <svg> is 100 % of the content box', () => {
    containerWidth(388)
    const { container } = render(<Probe style={{ paddingLeft: 12, paddingRight: 8 }} />)
    expect(container.querySelector('[data-width]')!.getAttribute('data-width')).toBe('368')
  })

  it('is measured before a flushSync render returns — the batch export captures right after one', async () => {
    const { createRoot } = await import('react-dom/client')
    const { flushSync } = await import('react-dom')
    containerWidth(368)
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      flushSync(() => root.render(<Probe />))
      expect(host.querySelector('[data-width]')!.getAttribute('data-width')).toBe('368')
    } finally {
      act(() => root.unmount())
      host.remove()
    }
  })
})

// ── The three charts ─────────────────────────────────────────────────────────────────────────

const TWO: DumbbellData = {
  groupValues: ['Treatment', 'Control'],
  rows: [['Pre_Score', 61.2, 61.9], ['Student Assessments: Math_Anxiety', 2.1, 2.2]].map(([label, a, b], i) => ({
    label: label as string,
    metricId: i + 1,
    dots: [{ groupValue: 'Treatment', value: a as number, n: 20 }, { groupValue: 'Control', value: b as number, n: 20 }],
  })),
}
const FOUR: DumbbellData = {
  groupValues: ['Grade 3', 'Grade 4', 'Grade 5', 'Grade 6'],
  rows: [{ label: 'Math_Anxiety', metricId: 1, dots: [3.4, 41.2, 77.8, 96.9].map((value, k) => ({ groupValue: `Grade ${k + 3}`, value, n: 24 })) }],
}
const box = (name: string, centre: number): GroupStat =>
  ({
    group: name, n: 15, mean: centre, sd: 2, median: centre, ci_lower: centre - 1, ci_upper: centre + 1, undefined_reason: null,
    box: {
      min: centre - 4, q1: centre - 2, median: centre, q3: centre + 2, max: centre + 4, whisker_low: centre - 4, whisker_high: centre + 4,
      outliers: [], outliers_omitted: 0, quartile_method: 'type7_linear', whisker_rule: 'tukey_1_5_iqr',
    },
  }) as GroupStat
const QQ: QQSummary = {
  points: Array.from({ length: 20 }, (_, i) => ({ theoretical: -2 + (4 * i) / 19, sample: 3 * (-2 + (4 * i) / 19) })),
  points_omitted: 0, n: 20, ppcc: 0.99, line_slope: 3, line_intercept: 0, singleton_groups: [],
  plotting_position: 'r_ppoints_blom_hazen', reference_line: 'qqline_quartiles_type7', undefined_reason: null,
} as QQSummary

describe('each chart draws in its container’s width, up to the drawing it always had', () => {
  const charts: [string, () => React.ReactElement, number][] = [
    ['the one-line dumbbell', () => <DumbbellChart data={TWO} metricType="mean" />, 700],
    ['the dumbbell’s lanes', () => <DumbbellChart data={FOUR} />, 700],
    ['the box plot', () => <BoxPlotChart groups={[box('Treatment', 74), box('Control', 70)]} />, 640],
    ['the Q–Q plot', () => <QQPlotChart qq={QQ} />, 720],
  ]
  for (const [name, chart, natural] of charts) {
    it(`${name}: 368 in a 640-px window, ${natural} on a wide page`, () => {
      containerWidth(368)
      const narrow = render(chart())
      expect(viewBoxWidth(narrow.container)).toBe(368)
      // Laid out IN that width, not drawn at the natural one inside a narrower viewBox: every
      // dot and every text's anchor lies inside it.
      const xs = [
        ...[...narrow.container.querySelectorAll('circle')].map(c => Number(c.getAttribute('cx'))),
        ...[...narrow.container.querySelectorAll('text[x]')].map(t => Number(t.getAttribute('x'))),
      ]
      expect(xs.length).toBeGreaterThan(0)
      expect(Math.max(...xs)).toBeLessThanOrEqual(368)
      narrow.unmount()
      containerWidth(1280)
      const wide = render(chart())
      expect(viewBoxWidth(wide.container)).toBe(natural)
    })
  }
})

/** The x axis: the one horizontal line in the axis colour that starts at the plot's left. */
function plotLeft(container: HTMLElement): number {
  const lines = [...container.querySelectorAll('line')].filter(l => l.getAttribute('y1') === l.getAttribute('y2'))
  // The axis is the lowest horizontal line; a connecting line or a lane's rule sits above it.
  const axis = lines.reduce((a, b) => (Number(b.getAttribute('y1')) >= Number(a.getAttribute('y1')) ? b : a))
  return Number(axis.getAttribute('x1'))
}

describe('the dumbbell keeps a name column of at most 0.4 of its width (the bar charts’ #1924 rule)', () => {
  it('one-line rows: 147 px of a 368-px chart; 220 at 618 and wider, as always', () => {
    containerWidth(368)
    const narrow = render(<DumbbellChart data={TWO} metricType="mean" />)
    expect(plotLeft(narrow.container)).toBe(147)
    narrow.unmount()
    containerWidth(618)
    const canvas = render(<DumbbellChart data={TWO} metricType="mean" />)
    expect(plotLeft(canvas.container)).toBe(220)
  })

  it('lanes: the same column, so a lane’s name ends 10 px left of the plot', () => {
    containerWidth(368)
    const { container } = render(<DumbbellChart data={FOUR} />)
    expect(plotLeft(container)).toBe(147)
    const name = container.querySelector('[data-lane] text')!
    expect(Number(name.getAttribute('x'))).toBe(137)
  })

  it('a row’s name is cut to the column’s own width, and keeps the whole name in its title', () => {
    containerWidth(368)
    const { container } = render(<DumbbellChart data={TWO} metricType="mean" />)
    const names = [...container.querySelectorAll('text[text-anchor="end"]')].filter(t => !t.hasAttribute('data-undefined-statistic'))
    const cut = names.find(t => t.querySelector('title')?.textContent === 'Student Assessments: Math_Anxiety')!
    const shown = [...cut.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent).join('')
    expect(shown.endsWith('…')).toBe(true)
    expect('Student Assessments: Math_Anxiety'.startsWith(shown.slice(0, -1))).toBe(true)
    // The column (147) less the gap to the plot (12) and the room kept at the edge (8).
    expect(estimateTextWidth(shown, 12)).toBeLessThanOrEqual(147 - 12 - 8)
    // A short name is drawn whole, with no title.
    const pre = names.find(t => t.textContent === 'Pre_Score')!
    expect(pre.querySelector('title')).toBeNull()
  })
})

describe('the box plot places its angled names for the width it is drawn in', () => {
  /** Each angled name's turned box, in the drawing's units (`BoxPlotChart.test.tsx`'s #1928 oracle). */
  function leftEnds(container: HTMLElement): number[] {
    return [...container.querySelectorAll('text')]
      .filter(t => (t.getAttribute('transform') || '').includes('rotate'))
      .map(t => {
        const m = /rotate\((-?[\d.]+) (-?[\d.]+) (-?[\d.]+)\)/.exec(t.getAttribute('transform') ?? '')!
        const [deg, ax, ay] = [Number(m[1]), Number(m[2]), Number(m[3])]
        const fs = Number(t.getAttribute('font-size'))
        const w = estimateTextWidth(t.textContent ?? '', fs)
        const corners = [[ax - w, ay - LINE_ASCENT_EM * fs], [ax - w, ay + LINE_DESCENT_EM * fs]]
        const a = (deg * Math.PI) / 180
        return Math.min(...corners.map(([x, y]) => ax + (x - ax) * Math.cos(a) - (y - ay) * Math.sin(a)))
      })
  }

  it('at 368 px nine long names are angled and the first stays whole at the left edge', () => {
    containerWidth(368)
    const { container } = render(<BoxPlotChart groups={Array.from({ length: 9 }, (_, i) => box(`Long School Name ${i}`, 50 + i * 2))} />)
    const lefts = leftEnds(container)
    expect(lefts).toHaveLength(9)
    expect(Math.min(...lefts)).toBeGreaterThanOrEqual(0)
    // The room is the first name's own, not more (placed for 368, not for 640).
    expect(lefts[0]).toBeLessThan(4)
  })
})
