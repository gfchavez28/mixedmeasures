/**
 * `lib/bar-label-layout.ts` by itself — the room a horizontal bar chart keeps for its labels and
 * the report `BarLabelLayer` hands its chart (G1, the chart-legibility build's Phase 4,
 * 2026-12-09).
 *
 * ⚠️ **Why this file exists.** Ten chart files read this module, and until G1 no test imported
 * it: it was exercised only through the charts' jsdom renders, which left three of its rules
 * free to change unnoticed (G1's mutation sweep, the scoping's §20): the floor that keeps a chart
 * whose labels fit at the margin it always had, the gap the renderer draws between a value and
 * its `(n=…)`, and the layout comparison that decides whether a chart re-reads its names'
 * thinning. Each rule below has a case where it ALONE decides.
 *
 * Oracles: the renderer's own spacing (`BarLabelLayer` draws the note as a `<tspan dx={NOTE_GAP}>`,
 * so the judged run must hold that gap), recharts' band arithmetic (`rechartsBarSlots`, held to
 * the bars recharts draws by `chart-bar-geometry.test.tsx`), and the margin the charts had before
 * the build (70 px — `HorizontalBarChart`'s and `GroupedScalarBarChart`'s fixed right margin).
 */
import { describe, expect, it } from 'vitest'
import {
  BAR_GAP, groupedBandHeight, H_OUTSIDE_OFFSET, horizontalLabelMargin, labelRunWidth, NOTE_GAP,
  sameBarLabelLayout, type BarLabelLayout,
} from './bar-label-layout'
import { rechartsBarSlots } from './chart-bar-geometry'
import { estimateTextWidth } from './chart-text-layout'

const FS = 12

describe('labelRunWidth — a value and its (n=…) judged as the run the renderer draws', () => {
  it('holds the gap the renderer draws between them (the note is a <tspan dx={NOTE_GAP}>)', () => {
    const value = estimateTextWidth('62.0', FS, 500)
    const note = estimateTextWidth('(n=20)', FS, 400)
    expect(NOTE_GAP).toBeGreaterThan(0)
    expect(labelRunWidth('62.0', '(n=20)', FS, 500)).toBeCloseTo(value + NOTE_GAP + note, 9)
  })

  it('measures the note in the regular weight whatever the value’s weight', () => {
    const bold = labelRunWidth('62.0', '(n=20)', FS, 700) - estimateTextWidth('62.0', FS, 700)
    expect(bold).toBeCloseTo(NOTE_GAP + estimateTextWidth('(n=20)', FS, 400), 9)
  })

  it('a value alone is just the value; a note alone has no gap before it', () => {
    expect(labelRunWidth('62.0', null, FS, 500)).toBeCloseTo(estimateTextWidth('62.0', FS, 500), 9)
    expect(labelRunWidth('62.0', '', FS, 500)).toBeCloseTo(estimateTextWidth('62.0', FS, 500), 9)
    expect(labelRunWidth('', '(n=20)', FS, 500)).toBeCloseTo(estimateTextWidth('(n=20)', FS, 400), 9)
  })
})

describe('horizontalLabelMargin — the right margin a horizontal bar chart keeps for its labels', () => {
  const FLOOR = 70 // the fixed margin before the build

  it('keeps the margin the chart always had when its labels fit inside it', () => {
    // "4.5" is 19 px: far inside 70. The floor is the only thing deciding here.
    expect(horizontalLabelMargin([{ value: '4.5' }, { value: '3.9' }], FS, 500, FLOOR)).toBe(FLOOR)
  })

  it('widens for the widest run: its offset past the bar, the run, and 4 px to the edge', () => {
    const runs = [{ value: '1000.0', note: '(n=12345)' }, { value: '3.0', note: '(n=9)' }]
    const widest = estimateTextWidth('1000.0', FS, 500) + NOTE_GAP + estimateTextWidth('(n=12345)', FS, 400)
    const margin = horizontalLabelMargin(runs, FS, 500, FLOOR)
    expect(margin).toBeGreaterThan(FLOOR)
    expect(margin).toBeGreaterThanOrEqual(H_OUTSIDE_OFFSET + widest + 4)
    expect(margin).toBeLessThan(H_OUTSIDE_OFFSET + widest + 4 + 1) // rounded up to a whole pixel, no more
  })

  it('no runs (labels off, every value undefined): the floor', () => {
    expect(horizontalLabelMargin([], FS, 500, FLOOR)).toBe(FLOOR)
    expect(horizontalLabelMargin([{ value: '' }], FS, 500, FLOOR)).toBe(FLOOR)
  })
})

describe('groupedBandHeight — a band tall enough that recharts keeps every bar at its size', () => {
  it.each([[2, 20], [3, 16], [9, 12]])('%i groups at %i px: recharts draws each bar at its size, gaps kept', (groups, barSize) => {
    // recharts shrinks a band's bars only when they and their gaps do not fit it (the gaps go first).
    const band = groupedBandHeight(groups, barSize)
    const slots = rechartsBarSlots({ band, count: groups, barSize })
    expect(slots.every(s => s.size === barSize)).toBe(true)
    for (let i = 1; i < slots.length; i++) expect(slots[i].offset - slots[i - 1].offset).toBe(barSize + BAR_GAP)
  })
})

describe('sameBarLabelLayout — whether a chart keeps the layout it has', () => {
  const base: BarLabelLayout = { shown: 20, total: 44, tickStep: 2, unplacedMissing: [{ index: 3, series: 1 }] }

  it('the same report is the same layout; no layout yet is never the same', () => {
    expect(sameBarLabelLayout(base, { ...base, unplacedMissing: [{ index: 3, series: 1 }] })).toBe(true)
    expect(sameBarLabelLayout(null, base)).toBe(false)
  })

  it.each<[string, Partial<BarLabelLayout>]>([
    ['the values shown', { shown: 21 }],
    ['the values in all', { total: 43 }],
    // A wider chart (a Canvas resized, a window widened) can keep its counts and name more categories.
    ['the names’ thinning', { tickStep: 1 }],
    ['how many undefined groups found no room', { unplacedMissing: [] }],
    ['which category an unplaced group is in', { unplacedMissing: [{ index: 4, series: 1 }] }],
    ['which group it is', { unplacedMissing: [{ index: 3, series: 2 }] }],
  ])('differs when only %s differs', (_what, change) => {
    expect(sameBarLabelLayout(base, { ...base, ...change })).toBe(false)
  })
})
