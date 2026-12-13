/**
 * The stacked bars' segment labels on the shared layout (the chart-legibility build, Phase 3 step
 * 3, part 2, 2026-12-08d) — `StackedBarLabelLayer`, for the Analysis stacked bar (standard and
 * diverging) and the qualitative one — and #1923, the diverging chart's middle answer drawn in two
 * places.
 *
 * On the code before it, 9 of these 11 fail — 7 on their own property:
 *  - the Analysis stacked bar hid a segment's label whenever the segment was under 40 px, whatever
 *    the label said, and drew it whenever the segment was 40 px or more, whether it fitted or not
 *    — silently either way;
 *  - the qualitative stacked bar drew every label (`<LabelList position="center">`), across its
 *    neighbours when the segment was narrower than its text;
 *  - the diverging chart stacked its middle answer's left half AFTER the left-hand answers, so
 *    recharts drew it at the far left end of the bar (#1923).
 * The 2-px neighbour test fails there on its count line only (the 40-px guess kept clear by hiding),
 * and the tooltip test because the tooltip was not exported; *None* and *Outside* are controls of
 * unchanged behaviour and pass there by design. The neighbour, zero-line and tall-label tests each
 * kill a mutant of `StackedBarLabelLayer` no other test did.
 *
 * Read as the picture is: labels on the row's BAND (`dataLabelsByCategory`), segments as the
 * `<path>`s recharts drew, a label's box from its anchor and the measured width estimate.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, cleanup } from '@testing-library/react'

vi.mock('recharts', async (orig) => {
  const { withSizedResponsiveContainer } = await import('@/test-support/recharts-render')
  return withSizedResponsiveContainer(await orig<typeof import('recharts')>())
})
vi.mock('@/lib/theme-context', async (orig) => {
  const { CHART_COLORS } = await import('@/lib/chart-data')
  return { ...(await orig<typeof import('@/lib/theme-context')>()), useChartColors: () => CHART_COLORS }
})

import StackedHorizontalBarChart, { DivergingTooltip } from './StackedHorizontalBarChart'
import QualStackedBar from '@/components/qualitative-analysis/QualStackedBar'
import { dataLabelsByCategory, stubChartGlobals } from '@/test-support/recharts-render'
import { estimateTextWidth, hiddenValuesNote, lineHeight } from '@/lib/chart-text-layout'
import { shapeDivergingStackedBars } from '@/lib/chart-data'
import type { StackedBarData } from '@/lib/chart-data'
import type { SourceFrequenciesResponse } from '@/lib/api'

beforeEach(stubChartGlobals)
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const COLOURS = ['#1d4ed8', '#0f766e', '#7c3aed', '#b45309', '#be123c']
const LIKERT = ['Strongly disagree', 'Disagree', 'Neutral', 'Agree', 'Strongly agree']

/** A stacked bar's data from each row's COUNTS (percentages derived from them). */
function stacked(responses: string[], rows: [string, number[]][]): StackedBarData {
  return {
    responseLabels: responses,
    colors: Object.fromEntries(responses.map((r, i) => [r, COLOURS[i]])),
    rows: rows.map(([label, counts], i) => {
      const n = counts.reduce((a, b) => a + b, 0)
      return {
        label, fullLabel: label, metricId: i + 1, totalN: n,
        segments: responses.map((r, j) => ({ label: r, count: counts[j], percentage: (counts[j] / n) * 100 })),
      }
    }),
  }
}

interface Rect { left: number; right: number; top: number; bottom: number; fill: string | null }
function segments(container: Element): Rect[] {
  return [...container.querySelectorAll('.recharts-bar path.recharts-rectangle')].map(p => {
    const x = Number(p.getAttribute('x')); const y = Number(p.getAttribute('y'))
    const w = Number(p.getAttribute('width')); const h = Number(p.getAttribute('height'))
    return { left: Math.min(x, x + w), right: Math.max(x, x + w), top: Math.min(y, y + h), bottom: Math.max(y, y + h), fill: p.getAttribute('fill') }
  })
}

/** Every drawn value label — the layer's, or recharts' own lists before it. */
const valueLabels = (container: Element) => [...container.querySelectorAll('.mm-bar-value-labels text, .recharts-label-list text')]

/**
 * Every drawn label's box (its anchor is its middle), measured on the label's own font, held to
 * the segment it is drawn in: wholly inside it and 2 px clear of every other segment.
 */
function labelsOverrunning(container: Element, fontSize: number): string[] {
  const segs = segments(container)
  const out: string[] = []
  for (const t of valueLabels(container)) {
    const text = t.textContent ?? ''
    const x = Number(t.getAttribute('x'))
    const y = Number(t.getAttribute('y'))
    const w = estimateTextWidth(text, fontSize, 500)
    const box = { left: x - w / 2, right: x + w / 2 }
    const own = segs.find(s => s.top <= y && y <= s.bottom + fontSize && s.left <= x && x <= s.right)
    if (!own) { out.push(`${text}: on no segment`); continue }
    if (box.left < own.left - 0.5 || box.right > own.right + 0.5) out.push(`${text}: wider than its segment`)
    const sameRow = segs.filter(s => s !== own && s.top === own.top)
    if (sameRow.some(s => box.left < s.right + 2 && s.left - 2 < box.right)) out.push(`${text}: on a neighbour`)
  }
  return out
}

const note = (container: Element) => container.querySelector('[data-hidden-values-note]')?.textContent ?? null

describe('the Analysis stacked bar (Phase 3 step 3, part 2)', () => {
  it('labels a segment under 40 px when its label fits — the old guess hid every one', () => {
    // 20 counts across a 640-px plot: a segment of 1 is 32 px, and "1" is 8 px.
    const data = stacked(['A', 'B', 'C'], [['Q1', [1, 18, 1]], ['Q2', [10, 5, 5]]])
    const { container } = render(<StackedHorizontalBarChart data={data} mode="count" />)
    expect(Object.fromEntries(dataLabelsByCategory(container))).toEqual({ Q1: ['1', '18', '1'], Q2: ['10', '5', '5'] })
    expect(note(container)).toBeNull()
  })

  it('hides a label wider than its segment and says how many it shows — the old guess drew it across its neighbour', () => {
    const fontSize = 18
    // Preconditions: 7 % of the 640-px plot is 44.8 px — the old guess drew it — and "7.0%",
    // centred and 2 px clear of its neighbour, needs more; its line still fits the 24-px bar.
    expect(0.07 * 640).toBeGreaterThanOrEqual(40)
    expect(estimateTextWidth('7.0%', fontSize, 500)).toBeGreaterThan(0.07 * 640 - 4)
    expect(lineHeight(fontSize)).toBeLessThan(24)
    const data = stacked(['Yes', 'No'], [['Q1', [7, 93]], ['Q2', [50, 50]]])
    const { container } = render(<StackedHorizontalBarChart data={data} mode="100%" formatting={{ dataLabelFontSize: fontSize }} />)
    expect(Object.fromEntries(dataLabelsByCategory(container))).toEqual({ Q1: ['93.0%'], Q2: ['50.0%', '50.0%'] })
    expect(labelsOverrunning(container, fontSize)).toEqual([])
    expect(note(container)).toBe(hiddenValuesNote(3, 4))
  })

  it('a label keeps 2 px off the segments beside it — fitting inside its own is not enough', () => {
    // The middle answer steps through the widths where "x.x%" fits its segment with under 4 px
    // to spare (6.4 px a point on the 640-px plot).
    const shares = Array.from({ length: 21 }, (_, i) => 4 + i / 4)
    const data = stacked(['Before', 'Middle', 'After'], shares.map(p => [`Q ${p}`, [4500 - 50 * p, 100 * p, 5500 - 50 * p]]))
    const { container } = render(<StackedHorizontalBarChart data={data} mode="100%" />)
    const middles = valueLabels(container).filter(t => {
      const v = parseFloat(t.textContent ?? '')
      return v >= 4 && v <= 9
    })
    // Positive control: the wider middles are labelled.
    expect(middles.length).toBeGreaterThan(3)
    expect(labelsOverrunning(container, 12)).toEqual([])
    expect(note(container)).toBe(hiddenValuesNote(valueLabels(container).length, 3 * shares.length))
  })

  it('a label taller than its bar is hidden and counted — *Thin* bars under a 14-px data font hold none', () => {
    // Stated, not asked (Phase 1 judges a label by its LINE box, as the probe and guards read it):
    // a 14-px label's line is 17.6 px, a *Thin* bar 16. Before, every label was drawn over the bar's edges.
    expect(lineHeight(14)).toBeGreaterThan(16)
    expect(lineHeight(12)).toBeLessThanOrEqual(16)
    const data = stacked(['Yes', 'No'], [['Q1', [40, 60]], ['Q2', [50, 50]]])
    const thin14 = render(<StackedHorizontalBarChart data={data} mode="100%" formatting={{ barSize: 16, dataLabelFontSize: 14 }} />).container
    expect(valueLabels(thin14)).toHaveLength(0)
    expect(note(thin14)).toBe(hiddenValuesNote(0, 4))
    cleanup()
    // Positive control: the same bars hold a 12-px label.
    const thin12 = render(<StackedHorizontalBarChart data={data} mode="100%" formatting={{ barSize: 16, dataLabelFontSize: 12 }} />).container
    expect(valueLabels(thin12)).toHaveLength(4)
    expect(note(thin12)).toBeNull()
  })

  it('Data labels: None draws no label and no line', () => {
    const data = stacked(['Yes', 'No'], [['Q1', [7, 93]], ['Q2', [50, 50]]])
    const { container } = render(<StackedHorizontalBarChart data={data} mode="100%" formatting={{ dataLabels: 'none', dataLabelFontSize: 20 }} />)
    expect(valueLabels(container)).toHaveLength(0)
    expect(note(container)).toBeNull()
  })
})

describe('the diverging stacked bar', () => {
  const diverging = (rows: [string, number[]][]) => shapeDivergingStackedBars(stacked(LIKERT, rows), 'Neutral', 'center', false)
  const NEUTRAL = COLOURS[2]

  it('#1923: the middle answer is ONE segment across zero, its halves meeting on the zero line', () => {
    const { container } = render(
      <StackedHorizontalBarChart data={stacked(LIKERT, [])} mode="100%"
        divergingData={diverging([['Q1 Useful', [10, 20, 30, 25, 15]], ['Q2 Clear', [25, 15, 20, 15, 25]]])} />,
    )
    const zero = Number(container.querySelector('.recharts-reference-line line')!.getAttribute('x1'))
    const halves = segments(container).filter(s => s.fill === NEUTRAL)
    expect(halves).toHaveLength(4)
    for (const top of new Set(halves.map(h => h.top))) {
      const [left, right] = halves.filter(h => h.top === top).sort((a, b) => a.left - b.left)
      expect(left.right).toBeCloseTo(zero, 6)
      expect(right.left).toBeCloseTo(zero, 6)
    }
  })

  it('the middle answer is labelled once, clear of the zero line it is drawn across', () => {
    // 20 % in the middle of a ±70 axis: each half 45.7 px, the label 40.4 — centred on its half,
    // it came 1.9 px from the line.
    const { container } = render(
      <StackedHorizontalBarChart data={stacked(LIKERT, [])} mode="100%"
        divergingData={diverging([['Q1 Useful', [0, 20, 20, 30, 30]], ['Q2 Clear', [25, 15, 20, 15, 25]]])} />,
    )
    const zero = Number(container.querySelector('.recharts-reference-line line')!.getAttribute('x1'))
    const labels = Object.fromEntries(dataLabelsByCategory(container))
    expect(labels['Q1 Useful']).toEqual(['20.0%', '20.0%', '30.0%', '30.0%'])
    const neutral = valueLabels(container).filter(t => {
      const x = Number(t.getAttribute('x'))
      return t.textContent === '20.0%' && x > zero && x < zero + 60
    })
    expect(neutral.length).toBeGreaterThan(0)
    for (const t of neutral) {
      const left = Number(t.getAttribute('x')) - estimateTextWidth('20.0%', 12, 500) / 2
      expect(left - (zero + 0.75)).toBeGreaterThanOrEqual(2 - 1e-9)
    }
    expect(labelsOverrunning(container, 12)).toEqual([])
  })

  it('a label beside the zero line keeps 2 px off it even where nothing else bounds it', () => {
    // Four answers split at the boundary, nothing in *Strongly agree*: each row's *Agree* runs
    // from the zero line to the bar's end, so only the line can push its label aside. The rest
    // of each row is on the left, so the axis is ±100 (3.2 px a point); the shares step through
    // the widths where a label fits its segment with under 4 px to spare.
    const FOUR = ['Strongly disagree', 'Disagree', 'Agree', 'Strongly agree']
    const shares = Array.from({ length: 21 }, (_, i) => 6 + i / 2)
    const rows: [string, number[]][] = shares.map(p => [`Q ${p}`, [500 - 10 * p, 500, 10 * p, 0]])
    const div = shapeDivergingStackedBars(stacked(FOUR, rows), null, 'boundary', false)
    const { container } = render(<StackedHorizontalBarChart data={stacked(FOUR, [])} mode="100%" divergingData={div} />)
    const zero = Number(container.querySelector('.recharts-reference-line line')!.getAttribute('x1'))
    const right = valueLabels(container).filter(t => Number(t.getAttribute('x')) > zero)
    // Positive control: the wider shares are labelled.
    expect(right.length).toBeGreaterThan(3)
    for (const t of right) {
      const left = Number(t.getAttribute('x')) - estimateTextWidth(t.textContent ?? '', 12, 500) / 2
      expect(left - (zero + 0.75), t.textContent ?? '').toBeGreaterThanOrEqual(2 - 1e-9)
    }
    expect(labelsOverrunning(container, 12)).toEqual([])
    // Three drawn answers a row; the ones that do not fit are counted under the chart.
    expect(note(container)).toBe(hiddenValuesNote(valueLabels(container).length, 3 * shares.length))
  })

  it('the tooltip lists the answers in the scale’s order, not the stacking order (the middle answer first)', () => {
    const row = {
      label: 'Q1', _totalN: 20, _metricId: 1,
      ...Object.fromEntries(LIKERT.flatMap(l => [[`_pct_${l}`, 20], [`_count_${l}`, 4]])),
    }
    const entry = (name: string) => ({ name, value: 10, fill: '#000', dataKey: name, payload: row })
    // As the chart stacks them since #1923: the middle answer's halves, then each side outwards.
    const payload = ['Neutral_left', 'Neutral_right', 'Disagree', 'Strongly disagree', 'Agree', 'Strongly agree'].map(entry)
    const { container } = render(<DivergingTooltip active payload={payload} label="Q1" order={LIKERT} />)
    const names = [...container.querySelectorAll('.text-mm-text-secondary')].map(s => s.textContent)
    expect(names).toEqual(LIKERT.map(l => `${l}:`))
  })
})

describe('the qualitative stacked bar', () => {
  const CODES: [number, string][] = [[101, 'Barriers'], [102, 'Cost'], [103, 'Distance']]
  function frequencies(sources: [string, number[]][]): SourceFrequenciesResponse {
    return {
      group_by: null,
      codes: CODES.map(([id, name], i) => ({
        id, name, color: null, category_id: null, category_name: null, is_universal: false,
        numeric_id: i + 1, participant_count: 0, record_count: 0,
      })),
      sources: sources.map(([label, counts], i) => ({
        source_type: 'conversation', source_id: 900 + i, source_label: label,
        dataset_id: null, dataset_name: null,
        total_segments: 300, total_word_count: 6000, coded_segments: 200, import_order: i,
        code_counts: Object.fromEntries(CODES.map(([id], j) => [String(id), { count: counts[j], word_count: counts[j] * 10 }])),
        groups: null,
      })),
      totals: {
        total_segments: 600, total_word_count: 12000, coded_segments: 400, total_sources: 2,
        total_conversations: 2, total_documents: 0, total_observations: 0, total_text_columns: 0,
        coded_transcript_segments: 400, coded_texts: 0, total_participants: 0, total_records: 0, unlinked_speaker_count: 0,
      },
    }
  }
  // Codes as rows, a source per segment: Cost's "1" for Interview 1 sits in a sliver of a 241-count bar.
  const data = frequencies([['Interview 1', [40, 1, 30]], ['Interview 2', [40, 240, 30]]])

  it('Inside: a label wider than its segment is hidden and counted — it was drawn across its neighbours', () => {
    const { container } = render(
      <QualStackedBar data={data} orientation="codes-rows" sortOrder="import" customOrder={[]} dataLabels="inside" />,
    )
    expect(Object.fromEntries(dataLabelsByCategory(container))).toEqual({ Barriers: ['40', '40'], Cost: ['240'], Distance: ['30', '30'] })
    expect(labelsOverrunning(container, 10)).toEqual([])
    expect(note(container)).toBe(hiddenValuesNote(5, 6))
  })

  it('Outside, the qualitative default, still draws no segment label (only *Inside* does)', () => {
    const { container } = render(
      <QualStackedBar data={data} orientation="codes-rows" sortOrder="import" customOrder={[]} dataLabels="outside" />,
    )
    expect(valueLabels(container)).toHaveLength(0)
    expect(note(container)).toBeNull()
  })
})
