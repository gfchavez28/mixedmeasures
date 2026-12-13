import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup } from '@testing-library/react'

vi.mock('@/lib/theme-context', async (orig) => {
  const { CHART_COLORS } = await import('@/lib/chart-data')
  return { ...(await orig<typeof import('@/lib/theme-context')>()), useChartColors: () => CHART_COLORS }
})

import DumbbellChart from './DumbbellChart'
import type { DumbbellData } from '@/lib/chart-data'
import { estimateTextWidth } from '@/lib/chart-text-layout'
import { VALUE_COLUMN_GAP } from '@/lib/dumbbell-lanes'
import { DUMBBELL_9_GROUPS } from '@/test-support/chart-repros'

afterEach(cleanup)

/**
 * The dumbbell's LANES, rendered (#1889 (a)–(c), #1431; D2, decided 2026-12-07e).
 *
 * The data are the live nine-school Post_Score comparison — the chart #1889 was filed on,
 * where nine dashed intervals shared one 56-px row, a label sat on two other schools'
 * dots and only 5 of 9 values printed.
 */
const CI: Record<string, [number, number]> = {
  Brookside: [68.2, 79.2], Frankin: [0.8, 153.2], Franklin: [79.9, 91.7], Garfield: [52.6, 67.4],
  Jefferson: [62.0, 77.9], Lincoln: [61.8, 73.5], 'Maple Ridge': [73.7, 86.1], Roosevelt: [58.7, 81.3],
  Washington: [53.2, 68.1],
}
const N: Record<string, number> = {
  Brookside: 15, Frankin: 2, Franklin: 13, Garfield: 12, Jefferson: 15, Lincoln: 15, 'Maple Ridge': 15,
  Roosevelt: 12, Washington: 11,
}
const SCHOOLS = DUMBBELL_9_GROUPS.dots.map(d => d.group)
const NINE: DumbbellData = {
  groupValues: SCHOOLS,
  rows: [{
    label: 'Post_Score',
    metricId: 1,
    dots: DUMBBELL_9_GROUPS.dots.map(d => ({
      groupValue: d.group, value: parseFloat(d.text), n: N[d.group],
      ciLower: CI[d.group][0], ciUpper: CI[d.group][1], ciMethod: 't_interval',
    })),
  }],
}

/** Each lane: its dot's centre, its interval's line, its value cell. */
function lanesDrawn(container: HTMLElement) {
  return Array.from(container.querySelectorAll('[data-lane]')).map(g => {
    const shape = g.querySelector(':scope > circle, :scope > rect, :scope > polygon')
    let cy = NaN
    if (shape?.tagName === 'circle') cy = Number(shape.getAttribute('cy'))
    else if (shape?.tagName === 'rect') cy = Number(shape.getAttribute('y')) + Number(shape.getAttribute('height')) / 2
    else if (shape) {
      const ys = (shape.getAttribute('points') ?? '').trim().split(/\s+/).map(p => Number(p.split(',')[1]))
      cy = (Math.min(...ys) + Math.max(...ys)) / 2
    }
    const ci = g.querySelector('g[data-ci] > line')
    return {
      group: g.getAttribute('data-lane')!,
      cy,
      ci: ci && { y1: Number(ci.getAttribute('y1')), y2: Number(ci.getAttribute('y2')), dash: ci.getAttribute('stroke-dasharray') },
      value: g.querySelector('[data-lane-value]'),
    }
  })
}

const texts = (container: HTMLElement, content: string) =>
  Array.from(container.querySelectorAll('text')).filter(t => t.textContent === content)

describe('DumbbellChart, nine groups: a lane each', () => {
  it('gives every school its own line — dot and interval together, no two at one height', () => {
    const lanes = lanesDrawn(render(<DumbbellChart data={NINE} showCI metricType="mean" />).container)
    expect(lanes.map(l => l.group)).toEqual(SCHOOLS)
    const heights = lanes.map(l => l.cy)
    expect(new Set(heights).size).toBe(9)
    expect([...heights].sort((a, b) => a - b)).toEqual(heights) // top to bottom in the groups' order
    for (const l of lanes) {
      expect(l.ci).not.toBeNull()
      expect([l.ci!.y1, l.ci!.y2]).toEqual([l.cy, l.cy])
      expect(l.ci!.dash).toBeNull() // solid: a lane has no connecting line to tell it from
    }
  })

  it('prints all nine values in the column, in the schools\' order (5 of 9 printed before)', () => {
    const { container } = render(<DumbbellChart data={NINE} showCI metricType="mean" />)
    const cells = lanesDrawn(container).map(l => l.value?.textContent)
    expect(cells).toEqual(DUMBBELL_9_GROUPS.dots.map(d => d.text))
    expect(container.querySelector('[data-hidden-values-note]')).toBeNull()
  })

  it('names each school once, in its lane — the legend is gone', () => {
    const { container } = render(<DumbbellChart data={NINE} showCI metricType="mean" />)
    for (const s of SCHOOLS) expect(texts(container, s)).toHaveLength(1)
  })

  /** The column stands right of the plot, right-aligned at the chart's edge, the widest value clear of the axis. */
  it('stands the value column right of the plot, clear of it', () => {
    const { container } = render(<DumbbellChart data={NINE} showCI metricType="mean" />)
    const cells = Array.from(container.querySelectorAll('[data-lane-value]'))
    const xs = new Set(cells.map(c => c.getAttribute('x')))
    expect(xs.size).toBe(1)
    expect(cells.every(c => c.getAttribute('text-anchor') === 'end')).toBe(true)
    const right = Number([...xs][0])
    expect(right).toBeLessThanOrEqual(700)
    const axis = Array.from(container.querySelectorAll('svg > line')).find(l => l.getAttribute('y1') === l.getAttribute('y2'))!
    const widest = Math.max(...DUMBBELL_9_GROUPS.dots.map(d => estimateTextWidth(d.text, 12, 600)))
    expect(Number(axis.getAttribute('x2')) + VALUE_COLUMN_GAP).toBeLessThanOrEqual(right - widest + 1e-6)
  })

  /** A wide value widens the column, and the plot gives way — it never runs into the axis. */
  it('widens the column for wide values', () => {
    const wide: DumbbellData = {
      groupValues: ['A', 'B', 'C'],
      rows: [{ label: 'Enrollment', metricId: 1, dots: [
        { groupValue: 'A', value: 12345.6, n: 3 }, { groupValue: 'B', value: 23456.7, n: 3 }, { groupValue: 'C', value: 34567.8, n: 3 },
      ] }],
    }
    const { container } = render(<DumbbellChart data={wide} metricType="proportion" />)
    const right = Number(container.querySelector('[data-lane-value]')!.getAttribute('x'))
    const axis = Array.from(container.querySelectorAll('svg > line')).find(l => l.getAttribute('y1') === l.getAttribute('y2'))!
    const widest = estimateTextWidth('34567.8%', 12, 600)
    expect(widest + VALUE_COLUMN_GAP).toBeGreaterThan(50) // past the one-line chart's margin
    expect(Number(axis.getAttribute('x2')) + VALUE_COLUMN_GAP).toBeLessThanOrEqual(right - widest + 1e-6)
  })

  /** #431: Frankin's interval (0.8–153.2) runs past both ends of the axis — arrowheads, not caps. */
  it('still arrows an interval clipped by the axis', () => {
    const { container } = render(<DumbbellChart data={NINE} showCI metricType="mean" />)
    const frankin = container.querySelector('[data-lane="Frankin"] g[data-ci]')!
    expect(frankin.querySelectorAll('polygon')).toHaveLength(2)
  })
})

describe('DumbbellChart: D2\'s threshold, through the component', () => {
  const data = (groups: string[], withCI: boolean): DumbbellData => ({
    groupValues: groups,
    rows: [{
      label: 'Q', metricId: 1,
      dots: groups.map((g, i) => ({ groupValue: g, value: 50 + 10 * i, n: 9, ...(withCI ? { ciLower: 45 + 10 * i, ciUpper: 55 + 10 * i } : {}) })),
    }],
  })
  const laneCount = (groups: string[], withCI: boolean, showCI = withCI) =>
    render(<DumbbellChart data={data(groups, withCI)} showCI={showCI} metricType="mean" />).container.querySelectorAll('[data-lane]').length

  it('draws two groups with intervals in lanes, and without them on one line', () => {
    expect(laneCount(['A', 'B'], true)).toBe(2)
    cleanup()
    expect(laneCount(['A', 'B'], false)).toBe(0)
    cleanup()
    // intervals in the data but not drawn: one line
    expect(laneCount(['A', 'B'], true, false)).toBe(0)
  })

  it('draws three groups in lanes with or without intervals, and one group on its line', () => {
    expect(laneCount(['A', 'B', 'C'], false)).toBe(3)
    cleanup()
    expect(laneCount(['A'], true)).toBe(0)
  })
})

describe('DumbbellChart lanes: what a lane says', () => {
  /** #1363 + #1431: the undefined group keeps its lane — no dot, "—" in its value cell, the reason in its tooltip. */
  it('keeps a lane for a group with no value, "—" where its value would be', () => {
    const data: DumbbellData = {
      groupValues: ['Female', 'Male', 'Other'],
      rows: [{ label: 'Uses the service', metricId: 1, dots: [
        { groupValue: 'Female', value: null, undefinedReason: 'insufficient_n', n: 1 },
        { groupValue: 'Male', value: 0, n: 6 },
        { groupValue: 'Other', value: 40, n: 5 },
      ] }],
    }
    const { container } = render(<DumbbellChart data={data} metricType="proportion" />)
    const female = container.querySelector('[data-lane="Female"]')!
    expect(female.querySelector('circle, rect, polygon')).toBeNull()
    const mark = female.querySelector('[data-undefined-statistic]')!
    expect(mark.lastChild?.textContent).toBe('—')
    expect(mark.querySelector('title')?.textContent).toMatch(/^Female: .+, n = 1$/)
    expect(container.querySelector('[data-lane="Male"] [data-lane-value]')?.textContent).toBe('0.0%')
  })

  /** The lanes follow the chart's group order (the legend's, every other chart's), whatever order a row lists its dots in. */
  it('orders a row\'s lanes by the chart\'s groups, not by the row\'s own order', () => {
    const data: DumbbellData = {
      groupValues: ['Grade 3', 'Grade 4', 'Grade 5'],
      rows: [{ label: 'Q', metricId: 1, dots: [
        { groupValue: 'Grade 5', value: 73, n: 4 }, { groupValue: 'Grade 3', value: 71, n: 4 }, { groupValue: 'Grade 4', value: 70.5, n: 4 },
      ] }],
    }
    const { container } = render(<DumbbellChart data={data} metricType="mean" />)
    expect(lanesDrawn(container).map(l => l.group)).toEqual(['Grade 3', 'Grade 4', 'Grade 5'])
  })

  /** A name wider than the gutter is cut to it with "…", and the whole name stays in its tooltip. */
  it('cuts a long group name to the gutter and keeps it whole in the tooltip', () => {
    const long = 'Thurgood Marshall Academy for Mathematics and Science'
    const data: DumbbellData = {
      groupValues: [long, 'B', 'C'],
      rows: [{ label: 'Q', metricId: 1, dots: [
        { groupValue: long, value: 60, n: 4 }, { groupValue: 'B', value: 70, n: 4 }, { groupValue: 'C', value: 80, n: 4 },
      ] }],
    }
    const { container } = render(<DumbbellChart data={data} metricType="mean" />)
    const name = container.querySelector(`[data-lane="${long}"] > text`) as SVGTextElement
    const shown = name.lastChild?.textContent ?? ''
    expect(shown.endsWith('…')).toBe(true)
    expect(name.querySelector('title')?.textContent).toBe(long)
    // right-aligned 10 px left of the plot, and no wider than the gutter left of that
    expect(name.getAttribute('text-anchor')).toBe('end')
    expect(Number(name.getAttribute('x'))).toBe(220 - 10)
    expect(estimateTextWidth(shown, 12)).toBeLessThanOrEqual(220 - 10 - 8)
  })

  it('carries the legend\'s group n in the lane\'s name, and the per-question n in its value cell', () => {
    const { container } = render(
      <DumbbellChart data={NINE} showCI metricType="mean" showGroupN groupNs={N} showVariableN="all" />,
    )
    expect(texts(container, 'Brookside (n=15)')).toHaveLength(1)
    expect(container.querySelector('[data-lane="Frankin"] [data-lane-value]')?.textContent).toBe('77.0 n=2')
  })
})
