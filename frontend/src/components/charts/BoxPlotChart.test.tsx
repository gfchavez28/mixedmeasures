/**
 * #522b — the box plot.
 *
 * ⚠️ jsdom computes no layout, so nothing here can see whether the shapes are in
 * the right PLACE — that is what the browser check is for, and #522(a)'s flush-bar
 * defect is the standing reminder that a green suite is not a rendered chart.
 * What these DO pin is the part that is not geometry: which numbers are drawn,
 * that none are invented, and that the accessible equivalent carries the same
 * five numbers the shapes encode.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'

// The established pattern for a chart test (see AnalysisCrossTabTable.test) —
// ThemeProvider reads localStorage, which jsdom does not supply here.
vi.mock('@/lib/theme-context', async (orig) => {
  const { CHART_COLORS } = await import('@/lib/chart-data')
  return {
    ...(await orig<typeof import('@/lib/theme-context')>()),
    useChartColors: () => CHART_COLORS,
  }
})

import BoxPlotChart from './BoxPlotChart'
import { describeBoxBasis } from '@/lib/box-plot-basis'
import { estimateTextWidth, LINE_ASCENT_EM, LINE_DESCENT_EM } from '@/lib/chart-text-layout'
import type { GroupStat } from '@/lib/api'

afterEach(cleanup)

const box = (over: Partial<NonNullable<GroupStat['box']>> = {}) => ({
  min: 1, q1: 3, median: 5, q3: 7, max: 9,
  whisker_low: 1, whisker_high: 9,
  outliers: [] as number[], outliers_omitted: 0,
  quartile_method: 'type7_linear', whisker_rule: 'tukey_1_5_iqr',
  ...over,
})

const group = (name: string, n = 10, over = {}): GroupStat => ({
  group: name, n, mean: 5, sd: 2, median: 5, ci_lower: 4, ci_upper: 6,
  undefined_reason: null, box: box(over),
} as GroupStat)

const renderBox = (groups: GroupStat[]) =>
  render(<BoxPlotChart groups={groups} />)

describe('BoxPlotChart (#522b)', () => {
  it('the accessible equivalent carries the same five numbers as the shapes', () => {
    renderBox([group('Control'), group('Treatment')])
    const table = screen.getByRole('table')
    const row = within(table).getByRole('row', { name: /Control/ })
    for (const v of ['1', '3', '5', '7', '9']) {
      expect(row).toHaveTextContent(v)
    }
  })

  it('the drawing itself is hidden — the table is the accessible path', () => {
    const { container } = renderBox([group('A')])
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
  })

  /**
   * 🔴 The load-bearing one. A box plot is uninterpretable without knowing which
   * quartile definition drew it — several exist and disagree on small samples —
   * so the basis is DISPLAYED, from the payload, never assumed by the client.
   */
  it('states the quartile method and whisker rule from the PAYLOAD', () => {
    renderBox([group('A')])
    expect(screen.getByText(/type 7/i)).toBeInTheDocument()
    expect(screen.getByText(/1\.5 × IQR/)).toBeInTheDocument()
  })

  it('an unknown convention is reported verbatim, never silently relabelled', () => {
    expect(describeBoxBasis({ quartile_method: 'hinges', whisker_rule: 'minmax' }))
      .toMatch(/hinges/)
    expect(describeBoxBasis({ quartile_method: 'hinges', whisker_rule: 'minmax' }))
      .not.toMatch(/type 7/i)
  })

  it('a capped outlier list REPORTS the remainder rather than truncating silently', () => {
    renderBox([group('A', 300, { outliers: [99], outliers_omitted: 12 })])
    expect(screen.getByText(/12 further outliers not plotted/)).toBeInTheDocument()
  })

  /**
   * An empty group has no box, by the same #689 reasoning that makes its mean
   * null: there is nobody to summarise. It must be skipped, not drawn as zero.
   */
  it('skips a group the server gave no box for', () => {
    const empty = { ...group('Empty', 0), box: null } as GroupStat
    renderBox([group('Real'), empty])
    const table = screen.getByRole('table')
    expect(within(table).queryByRole('row', { name: /Empty/ })).not.toBeInTheDocument()
    expect(within(table).getByRole('row', { name: /Real/ })).toBeInTheDocument()
  })

  it('says so when NO group can be drawn, instead of rendering an empty axis', () => {
    const empty = { ...group('Empty', 0), box: null } as GroupStat
    renderBox([empty])
    expect(screen.getByRole('status')).toHaveTextContent(/No group has enough data/)
  })
})

/**
 * #522b — group names must stay legible as the group count grows.
 *
 * Found by LOOKING at 9 schools: "Maple RidgeRoosevelt Washington" ran together
 * as one string. jsdom cannot measure text, so this asserts the DECISION (the
 * rotate transform is applied / not applied), not the pixels — the browser check
 * is what confirmed the result.
 */
describe('#522b — group label legibility', () => {
  const many = (n: number) =>
    Array.from({ length: n }, (_, i) => group(`Long School Name ${i}`, 15))

  it('angles the names when they cannot fit their band', () => {
    const { container } = render(<BoxPlotChart groups={many(9)} />)
    const rotated = [...container.querySelectorAll('text')]
      .filter(t => (t.getAttribute('transform') || '').includes('rotate'))
    expect(rotated).toHaveLength(9)
    // n is folded into the angled line, so there is only one thing to angle.
    expect(rotated[0].textContent).toMatch(/\(n=15\)/)
  })

  it('leaves them horizontal when there is room', () => {
    const { container } = render(<BoxPlotChart groups={[group('A'), group('B')]} />)
    const rotated = [...container.querySelectorAll('text')]
      .filter(t => (t.getAttribute('transform') || '').includes('rotate'))
    expect(rotated).toHaveLength(0)
  })
})

/**
 * #1928 — the angled names lost their first letters at the drawing's bottom edge, and the first
 * name at its left too (*"ong School Name 3"*): the padding was a constant 96 below and 56 left.
 * The drawing now takes the room the names reach.
 *
 * The oracle is the drawn name's own box — its four corners, turned about its anchor by the angle
 * the `<text>` carries — never the closed form the component sizes itself by
 * (`slantedTickDepth`/`slantedTickReach`). The width is the module's measured table, which the
 * browser check matched to the drawn font (`npm run test:charts` reads the picture).
 */
describe('#1928 — angled names are drawn whole', () => {
  const named = (names: string[]) => names.map(n => group(n, 15))
  const NINE_LONG = Array.from({ length: 9 }, (_, i) => `Long School Name ${i}`)

  /** Each angled name's turned box, in the drawing's own units. */
  function nameBoxes(container: HTMLElement) {
    return [...container.querySelectorAll('text')]
      .filter(t => (t.getAttribute('transform') || '').includes('rotate'))
      .map(t => {
        const m = /rotate\((-?[\d.]+) (-?[\d.]+) (-?[\d.]+)\)/.exec(t.getAttribute('transform') ?? '')!
        const [deg, ax, ay] = [Number(m[1]), Number(m[2]), Number(m[3])]
        const fs = Number(t.getAttribute('font-size'))
        const w = estimateTextWidth(t.textContent ?? '', fs)
        // textAnchor="end" at (ax, ay), the baseline through it: the box before turning.
        const corners = [[ax - w, ay - LINE_ASCENT_EM * fs], [ax, ay - LINE_ASCENT_EM * fs], [ax - w, ay + LINE_DESCENT_EM * fs], [ax, ay + LINE_DESCENT_EM * fs]]
        const a = (deg * Math.PI) / 180
        const turned = corners.map(([x, y]) => [
          ax + (x - ax) * Math.cos(a) - (y - ay) * Math.sin(a),
          ay + (x - ax) * Math.sin(a) + (y - ay) * Math.cos(a),
        ])
        return {
          text: t.textContent,
          left: Math.min(...turned.map(p => p[0])),
          bottom: Math.max(...turned.map(p => p[1])),
        }
      })
  }

  function drawing(container: HTMLElement) {
    const [, , w, h] = (container.querySelector('svg')!.getAttribute('viewBox') ?? '').split(' ').map(Number)
    // The value axis: the one vertical line from the plot's top.
    const axis = [...container.querySelectorAll('line')].find(l => l.getAttribute('x1') === l.getAttribute('x2') && l.getAttribute('y1') === '16')!
    return { width: w, height: h, plotHeight: Number(axis.getAttribute('y2')) - Number(axis.getAttribute('y1')) }
  }

  it('no long name runs past the bottom or the left edge', () => {
    const { container } = render(<BoxPlotChart groups={named(NINE_LONG)} />)
    const boxes = nameBoxes(container)
    const { height } = drawing(container)
    expect(boxes).toHaveLength(9)
    for (const b of boxes) {
      expect(b.bottom, `${b.text}'s lowest point`).toBeLessThanOrEqual(height)
      expect(b.left, `${b.text}'s left end`).toBeGreaterThanOrEqual(0)
    }
  })

  it('the FIRST name decides the left: it alone reaches past 56 px', () => {
    // One long name first, the rest short: only the first's reach can move the plot's left edge.
    const { container } = render(<BoxPlotChart groups={named(['A much longer school name', ...Array.from({ length: 8 }, (_, i) => `School ${i}`)])} />)
    const [first] = nameBoxes(container)
    expect(first.left).toBeGreaterThanOrEqual(0)
    expect(first.left).toBeLessThan(4) // the room is the name's, not more
  })

  it('the deepest name decides the bottom, wherever it stands', () => {
    // The long name LAST: the bottom must follow it, not the first.
    const { container } = render(<BoxPlotChart groups={named([...Array.from({ length: 8 }, (_, i) => `School ${i}`), 'A much, much longer school name'])} />)
    const boxes = nameBoxes(container)
    const { height } = drawing(container)
    expect(Math.max(...boxes.map(b => b.bottom))).toBeLessThanOrEqual(height)
    expect(height - Math.max(...boxes.map(b => b.bottom))).toBeLessThan(4)
  })

  it('the plot keeps the height it always had; the drawing grows below it', () => {
    const { container } = render(<BoxPlotChart groups={named(NINE_LONG)} />)
    const { height, plotHeight } = drawing(container)
    expect(plotHeight).toBe(360 - 16 - 96) // height − top − the angled names' 96 px, as before #1928
    expect(height).toBeGreaterThan(360)
    expect(container.querySelector('svg')!.style.maxHeight).toBe(`${height}px`)
  })

  it('short angled names keep the old drawing: 640 × 360, the axis at 56 px', () => {
    const { container } = render(<BoxPlotChart groups={named(Array.from({ length: 12 }, (_, i) => `Site ${i + 10}`))} />)
    expect(nameBoxes(container)).toHaveLength(12)
    const { width, height } = drawing(container)
    expect([width, height]).toEqual([640, 360])
    const axis = [...container.querySelectorAll('line')].find(l => l.getAttribute('x1') === l.getAttribute('x2') && l.getAttribute('y1') === '16')!
    expect(axis.getAttribute('x1')).toBe('56')
  })
})
