/**
 * Every component that draws a chart is drawn by the real-browser chart check — or is listed here
 * with its reason (the chart-legibility build's G2, 2026-12-08f).
 *
 * This file runs in the ORDINARY `npm test` suite (jsdom), not in `npm run test:charts`, on
 * purpose: the browser check runs by hand, weekly and in the release kit, but a new chart file
 * should fail the next local test run, wherever it happens. The scoping's §2 history is fixes
 * that held for the charts someone remembered to check; this makes the list of charts a fact the
 * suite derives, not one a session recalls.
 *
 * Which files draw a chart is decided once, in `chart-population.ts` (shared with G4's
 * `chart-text-chokepoint.test.ts`, 2026-12-09). A file it catches that is not a chart goes in
 * `NOT_A_CHART` with the reason.
 */
import { describe, expect, it } from 'vitest'
import { SOURCE_SCAN_TIMEOUT_MS } from './source-tree'
import { chartPopulation, NOT_A_CHART } from './chart-population'
import { stripComments } from '@/lib/strip-comments'
import { GALLERY } from './chart-gallery'

/** Drawn only INSIDE a chart the gallery draws, so its cases cover them. */
const DRAWN_BY_HOST: Record<string, string> = {
  'components/charts/DumbbellLanes.tsx': 'components/charts/DumbbellChart.tsx',
}

const population = chartPopulation(stripComments)

const drawn = new Set(GALLERY.map(c => c.component))

describe('the chart gallery covers every chart', () => {
  it('finds the charts it knows are there (the rule still reads both kinds)', { timeout: SOURCE_SCAN_TIMEOUT_MS }, () => {
    // One recharts chart and one hand-drawn: a rule that stopped matching either kind would
    // report "every chart covered" over a population missing that kind.
    expect(population).toContain('components/charts/VerticalBarChart.tsx')
    expect(population).toContain('components/charts/BoxPlotChart.tsx')
    expect(population.length).toBeGreaterThanOrEqual(15)
  })

  it('draws every chart, or says why not', { timeout: SOURCE_SCAN_TIMEOUT_MS }, () => {
    const uncovered = population.filter(f => !drawn.has(f) && !(f in DRAWN_BY_HOST) && !(f in NOT_A_CHART))
    expect(
      uncovered,
      'a component that draws a chart has no case in src/test-support/chart-gallery.tsx — add one in its hardest states '
        + '(or, if it is not a chart, list it in NOT_A_CHART with the reason)',
    ).toEqual([])
  })

  it('lists nothing that is not in the population (a stale entry is an exemption nobody can see)', { timeout: SOURCE_SCAN_TIMEOUT_MS }, () => {
    const listed = [...Object.keys(DRAWN_BY_HOST), ...Object.keys(NOT_A_CHART), ...drawn]
    expect(listed.filter(f => !population.includes(f))).toEqual([])
    for (const host of Object.values(DRAWN_BY_HOST)) expect(drawn.has(host)).toBe(true)
  })
})
