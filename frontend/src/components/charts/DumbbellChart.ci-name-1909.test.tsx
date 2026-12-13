/**
 * #1909 (b) — a dumbbell's interval lines carry no name of their own.
 *
 * Each point's group was named by its `<title>` (*"Brookside: 73.7, 95% CI: [68.2, 79.2], n = 15"*,
 * the method from `ciLabel`) and the interval's lines sat inside a SECOND named group,
 * *"95% confidence interval: 68.2 to 79.2"* — hard-coded "95%", no method qualifier, no unit, so
 * the two could disagree (name-sweep run 20, in Chrome's tree; Lighthouse called the unroled
 * `aria-label` prohibited). Both draws are held: a lane (two or more groups with intervals) and
 * the one-line row (a single group with one).
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup } from '@testing-library/react'

vi.mock('@/lib/theme-context', async (orig) => {
  const { CHART_COLORS } = await import('@/lib/chart-data')
  return { ...(await orig<typeof import('@/lib/theme-context')>()), useChartColors: () => CHART_COLORS }
})

import DumbbellChart from './DumbbellChart'
import type { DumbbellData } from '@/lib/chart-data'

afterEach(cleanup)

const data = (groups: string[]): DumbbellData => ({
  groupValues: groups,
  rows: [{
    label: 'Post_Score', metricId: 1,
    dots: groups.map((g, i) => ({ groupValue: g, value: 70 + 5 * i, n: 15, ciLower: 65 + 5 * i, ciUpper: 75 + 5 * i, ciMethod: 't' })),
  }],
})

describe.each([
  ['lanes (three groups)', ['Brookside', 'Franklin', 'Garfield']],
  ['the one-line row (one group)', ['Brookside']],
])('%s', (_draw, groups) => {
  it('draws each interval, named by the point it belongs to and by nothing else', () => {
    const { container } = render(<DumbbellChart data={data(groups)} showCI metricType="mean" />)
    const intervals = container.querySelectorAll('g[data-ci]')
    expect(intervals).toHaveLength(groups.length) // population: every interval drawn
    for (const g of intervals) {
      expect(g.hasAttribute('aria-label')).toBe(false)
      expect(g.querySelector('[aria-label]')).toBeNull()
      // The point's own title still gives the interval, with its method.
      const title = g.parentElement?.querySelector(':scope > title')?.textContent ?? ''
      expect(title).toMatch(/CI: \[\d/)
    }
    expect(container.querySelector('[aria-label*="confidence interval"]')).toBeNull()
  })
})
