/**
 * The horizontal bar charts' value labels, laid out for the whole chart by `BarLabelLayer`
 * (the chart-legibility build, Phase 3 step 3, 2026-12-08c).
 *
 * Held here, each against something OUTSIDE the layer — recharts' own drawn rectangles and
 * error bars, and the DOM's text:
 *  - the comparison grouped bar's label starts past its CI whisker, not on it (Phase 0 saw the
 *    whisker run through it: the label began 4 px past the bar, the whisker went on);
 *  - its bars are drawn at the size they ask for (three groups drew 13.8-px bars for 20 — the
 *    section's height left out its x axis), so an inside label fits;
 *  - an inside label that does not fit its bar is hidden and COUNTED in the line under the
 *    chart (the old `width > 40` guesses hid it without a word);
 *  - where the whisker crosses an inside label's place at the bar's end, it stands at the base;
 *  - the descriptive bar's `(n=…)` rides after its value as one run, both past the whisker;
 *  - a run wider than the old fixed 70-px margin gets the room, instead of being cut off;
 *  - the qualitative grouped bar's labels, which had no fit check at all, are judged too.
 *
 * ⚠️ jsdom computes no text width; positions come from recharts' geometry at 800 px
 * (`recharts-render.ts`) and widths from the module's measured table. The picture is checked
 * in a browser (the Phase 3 kit).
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

import GroupedScalarBarChart from './GroupedScalarBarChart'
import HorizontalBarChart from './HorizontalBarChart'
import FrequencyBarChart from './FrequencyBarChart'
import QualBarChart from '@/components/qualitative-analysis/QualBarChart'
import { stubChartGlobals, CHART_TEST_WIDTH } from '@/test-support/recharts-render'
import { estimateTextWidth } from '@/lib/chart-text-layout'
import { DEFAULT_FORMATTING, type BarDatum, type GroupedScalarSection } from '@/lib/chart-data'
import type { MetricDefinitionResponse, SourceFrequenciesResponse } from '@/lib/api'

beforeEach(stubChartGlobals)
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const FS = DEFAULT_FORMATTING.dataLabelFontSize

/** recharts' drawn bars, per series, top to bottom. */
const bars = (c: Element) =>
  [...c.querySelectorAll('.recharts-bar')].flatMap((layer, series) =>
    [...layer.querySelectorAll('path.recharts-rectangle')].map(p => {
      const x = Number(p.getAttribute('x')); const y = Number(p.getAttribute('y'))
      const w = Number(p.getAttribute('width')); const h = Number(p.getAttribute('height'))
      return { series, left: Math.min(x, x + w), right: Math.max(x, x + w), top: Math.min(y, y + h), bottom: Math.max(y, y + h) }
    }))
/** The far end of the error bar recharts drew across a bar's middle. */
const whiskerEnd = (c: Element, bar: { top: number; bottom: number }) => {
  const xs = [...c.querySelectorAll('.recharts-errorBar line')].flatMap(l => {
    const y1 = Number(l.getAttribute('y1')); const y2 = Number(l.getAttribute('y2'))
    const inside = (y: number) => y >= bar.top && y <= bar.bottom
    return inside(y1) && inside(y2) ? [Number(l.getAttribute('x1')), Number(l.getAttribute('x2'))] : []
  })
  return xs.length ? Math.max(...xs) : null
}
/**
 * Every value label drawn — by the layer, or by recharts' per-bar renderers (what HEAD drew;
 * read too, so a run against the old code fails on the PROPERTY, not on an empty selector).
 */
const valueLabels = (c: Element) =>
  [...c.querySelectorAll('text[data-value-label], .recharts-label-list text')]
    .filter(t => !/^\(n=/.test(t.textContent ?? ''))
    .map(t => ({
    el: t,
    text: [...t.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join(''),
    note: t.querySelector('tspan')?.textContent ?? null,
    x: Number(t.getAttribute('x')),
    y: Number(t.getAttribute('y')),
    anchor: t.getAttribute('text-anchor'),
  }))
const hiddenNote = (c: Element) => c.querySelector('[data-hidden-values-note]')?.textContent ?? null

const SCHOOLS = ['Adams', 'Brook', 'Cedar']
const section = (groups: Partial<GroupedScalarSection['groups'][number]>[]): GroupedScalarSection => ({
  metricId: 1, metricName: 'Post_Score',
  groups: groups.map((g, i) => ({ groupValue: SCHOOLS[i], value: null, n: 20, ...g })),
})

describe('the comparison grouped bar (GroupedScalarBarChart)', () => {
  const withCI = [section([
    { value: 62, ciLower: 55, ciUpper: 69 },
    { value: 71, ciLower: 60, ciUpper: 82 },
    { value: 58, ciLower: 50.5, ciUpper: 65.5 },
  ])]

  it('each value label starts past its own whisker — HEAD put it 4 px past the bar, on the whisker', () => {
    const { container } = render(<GroupedScalarBarChart sections={withCI} groupValues={SCHOOLS} metricType="mean" showCI />)
    const drawn = bars(container)
    const labels = valueLabels(container)
    // Population: three bars, three whiskers, three labels — or the comparison proves nothing.
    expect(drawn).toHaveLength(3)
    expect(labels.map(l => l.text)).toEqual(['62.0', '71.0', '58.0'])
    for (const bar of drawn) {
      const end = whiskerEnd(container, bar)
      expect(end, `series ${bar.series}'s whisker`).not.toBeNull()
      expect(end!).toBeGreaterThan(bar.right + 4 + 10) // the whisker reaches well past HEAD's label start
      const label = labels.find(l => l.y > bar.top && l.y < bar.bottom + 6)!
      expect(label.x).toBeCloseTo(end! + 4, 0)
      expect(label.anchor ?? 'start').toBe('start')
    }
    expect(hiddenNote(container)).toBeNull()
  })

  it('draws its bars at the size they ask for — three groups drew 13.8 px for 20 (the section left out its x axis)', () => {
    const { container } = render(<GroupedScalarBarChart sections={withCI} groupValues={SCHOOLS} metricType="mean" />)
    const drawn = bars(container)
    expect(drawn).toHaveLength(3)
    for (const b of drawn) expect(b.bottom - b.top).toBeCloseTo(DEFAULT_FORMATTING.barSize - 4, 6)
  })

  it('inside: every label fits its bar now; with a whisker across the bar\'s end, the label stands at the base', () => {
    const plain = render(<GroupedScalarBarChart sections={withCI} groupValues={SCHOOLS} metricType="mean" formatting={{ dataLabels: 'inside' }} />)
    const atEnd = valueLabels(plain.container)
    expect(atEnd).toHaveLength(3)
    const drawn = bars(plain.container)
    for (const l of atEnd) {
      const bar = drawn.find(b => l.y > b.top && l.y < b.bottom + 6)!
      expect(l.anchor).toBe('end')
      expect(l.x).toBeCloseTo(bar.right - 6, 3)
    }
    cleanup()
    const ci = render(<GroupedScalarBarChart sections={withCI} groupValues={SCHOOLS} metricType="mean" showCI formatting={{ dataLabels: 'inside' }} />)
    const atBase = valueLabels(ci.container)
    expect(atBase).toHaveLength(3)
    for (const l of atBase) {
      const bar = bars(ci.container).find(b => l.y > b.top && l.y < b.bottom + 6)!
      expect(l.anchor).toBe('start')
      expect(l.x).toBeCloseTo(bar.left + 6, 3)
    }
    expect(hiddenNote(ci.container)).toBeNull()
  })

  it('inside: a bar THINNER than a line of text holds no label — hidden and counted, never spilling over its edges', () => {
    // *Bar size* 16 → 12-px bars here, under a 12-px label's 15-px line.
    const { container } = render(
      <GroupedScalarBarChart sections={withCI} groupValues={SCHOOLS} metricType="mean" formatting={{ dataLabels: 'inside', barSize: 16 }} />,
    )
    const drawn = bars(container)
    expect(drawn).toHaveLength(3)
    for (const b of drawn) expect(b.bottom - b.top).toBeCloseTo(12, 6)
    expect(valueLabels(container)).toHaveLength(0)
    expect(hiddenNote(container)).toBe('0 of 3 values shown; the rest do not fit at this width.')
  })
})

describe('the descriptive horizontal bar (HorizontalBarChart)', () => {
  const datum = (label: string, value: number, extra: Partial<BarDatum> = {}): BarDatum =>
    ({ label, value, n: 40, ...extra } as BarDatum)

  it('inside: a bar too short for its label hides it and SAYS so — HEAD\'s `width > 40` hid it silently', () => {
    const data = [datum('Agree', 90), datum('Unsure', 3), datum('Disagree', 60)]
    const { container } = render(
      <HorizontalBarChart data={data} metricType="proportion" formatting={{ dataLabels: 'inside', xAxisMax: 100 }} isAnimationActive={false} />,
    )
    expect(bars(container)).toHaveLength(3)
    expect(valueLabels(container).map(l => l.text).sort()).toEqual(['60.0%', '90.0%'])
    expect(hiddenNote(container)).toBe('2 of 3 values shown; the rest do not fit at this width.')
  })

  it('the (n=…) rides after its value as one run, the run starting past the whisker', () => {
    const data = [datum('Q1', 50, { n: 12, ciLower: 40, ciUpper: 61 }), datum('Q2', 30, { n: 9, ciLower: 22, ciUpper: 38 })]
    const { container } = render(
      <HorizontalBarChart data={data} metricType="proportion" showCI showVariableN="all" formatting={{ xAxisMax: 100 }} isAnimationActive={false} />,
    )
    const labels = valueLabels(container)
    expect(labels.map(l => [l.text, l.note])).toEqual([['50.0%', '(n=12)'], ['30.0%', '(n=9)']])
    for (const bar of bars(container)) {
      const end = whiskerEnd(container, bar)!
      expect(end).toBeGreaterThan(bar.right + 10)
      const label = labels.find(l => l.y > bar.top && l.y < bar.bottom + 6)!
      expect(label.x).toBeCloseTo(end + 4, 0)
    }
  })

  it('inside, the (n=…) stands alone past the bar — and the line under the chart counts VALUES, never notes', () => {
    const data = [datum('Agree', 90, { n: 12 }), datum('Unsure', 3, { n: 7 }), datum('Disagree', 60, { n: 9 })]
    const { container } = render(
      <HorizontalBarChart data={data} metricType="proportion" showVariableN="all" formatting={{ dataLabels: 'inside', xAxisMax: 100 }} isAnimationActive={false} />,
    )
    const notes = [...container.querySelectorAll('text[data-value-note]')]
    expect(notes.map(n => n.textContent)).toEqual(['(n=12)', '(n=7)', '(n=9)'])
    for (const bar of bars(container)) {
      const note = notes.find(n => Number(n.getAttribute('y')) > bar.top && Number(n.getAttribute('y')) < bar.bottom + 6)!
      expect(Number(note.getAttribute('x'))).toBeCloseTo(bar.right + 4, 3)
    }
    // Three notes drawn, two values: the line counts the values alone.
    expect(hiddenNote(container)).toBe('2 of 3 values shown; the rest do not fit at this width.')
  })

  it('a negative mean is labelled past its far end, to the LEFT of its bar', () => {
    const data = [datum('Change in score', -2.5), datum('Other', 3)]
    const { container } = render(
      <HorizontalBarChart data={data} metricType="mean" isAnimationActive={false} />,
    )
    const drawn = bars(container)
    expect(drawn).toHaveLength(2)
    // The negative bar runs left from the base, so it starts further left than the positive one.
    const neg = [...drawn].sort((a, b) => a.left - b.left)[0]
    const label = valueLabels(container).find(l => l.text === '-2.5')!
    expect(label.anchor).toBe('end')
    expect(label.x).toBeCloseTo(neg.left - 4, 3)
  })

  it('a negative bar reaching the axis\'s start is labelled across its base — D1\'s rule turned on its side', () => {
    // The live example's Score Gain: Washington's −3.1 runs to the axis's left end, where the
    // names begin. HEAD drew it inside the bar; with no room past its end it now stands right of
    // the base (the vertical bars put a below-zero label above its base the same way).
    const data = [datum('Gain A', -3), datum('Gain B', 11.7), datum('Gain C', -0.1)]
    const { container } = render(
      <HorizontalBarChart data={data} metricType="mean" formatting={{ xAxisMin: -3, xAxisMax: 14 }} isAnimationActive={false} />,
    )
    const drawn = bars(container)
    expect(drawn).toHaveLength(3)
    const edge = [...drawn].sort((a, b) => a.left - b.left)[0]
    const label = valueLabels(container).find(l => l.text === '-3.0')!
    expect(label, 'the edge bar keeps its label').toBeDefined()
    expect(label.anchor ?? 'start').toBe('start')
    expect(label.x).toBeCloseTo(edge.right + 4, 3)
    // Gain C (−0.1) still has room past its end, and takes it.
    const near = valueLabels(container).find(l => l.text === '-0.1')!
    expect(near.anchor).toBe('end')
    expect(hiddenNote(container)).toBeNull()
  })

  it('a run wider than the old 70-px margin gets the room — it is drawn whole, inside the chart', () => {
    // The longest bar ends AT the plot's right edge (the axis ends at its value), so its run
    // lies wholly in the right margin — 70 px could not hold it.
    const data = [datum('Hours per week', 1000, { n: 12345 }), datum('Days', 300, { n: 12345 })]
    const { container } = render(
      <HorizontalBarChart data={data} metricType="mean" showVariableN="all" formatting={{ xAxisMin: 0, xAxisMax: 1000 }} isAnimationActive={false} />,
    )
    const longest = valueLabels(container).find(l => l.text === '1000.0')
    expect(longest, 'the longest bar\'s label is drawn').toBeDefined()
    const run = estimateTextWidth('1000.0', FS, 500) + 4 + estimateTextWidth('(n=12345)', FS, 400)
    expect(run + 4).toBeGreaterThan(70) // the old margin could not hold it
    expect(longest!.x + run).toBeLessThanOrEqual(CHART_TEST_WIDTH)
    expect(hiddenNote(container)).toBeNull()
  })
})

describe('the grouped frequency bar (FrequencyBarChart) — its rows did not count the gaps', () => {
  it('nine groups keep their 4-px gaps: a row is as tall as its bars AND gaps need', () => {
    // The payload's shape as `FrequencyBarChart.test.tsx` builds it, one result per group.
    const groups = 'ABCDEFGHI'.split('')
    const SCALE = ['Low', 'High']
    const metric = {
      id: 1, name: 'Math_Anxiety', input_source_label: 'Math_Anxiety', origin_context: null,
      metric_type: 'frequency_distribution',
      results: groups.map((g, k) => ({
        id: k + 1, group_value: g, valid_n: 20, total_n: 20, computed_at: '2026-12-08T00:00:00Z',
        result_data: { scale_order: SCALE, counts: { Low: 5 + k, High: 15 - k }, percentages: { Low: (5 + k) * 5, High: (15 - k) * 5 } },
      })),
    } as unknown as MetricDefinitionResponse
    const { container } = render(<FrequencyBarChart metrics={[metric]} />)
    const drawn = bars(container)
    expect(drawn).toHaveLength(18)
    const size = Math.max(12, DEFAULT_FORMATTING.barSize - 8)
    for (const b of drawn) expect(b.bottom - b.top).toBeCloseTo(size, 6)
    // Within a row, one series' bar to the next: the bar and recharts' 4-px gap (HEAD: 0 — gaps dropped).
    const firstRow = drawn.filter(b => b.top < drawn[0].top + 9 * (size + 4))
      .sort((a, b) => a.top - b.top).slice(0, 9)
    for (let i = 1; i < firstRow.length; i++) expect(firstRow[i].top - firstRow[i - 1].bottom).toBeCloseTo(4, 6)
  })
})

describe('the qualitative grouped bar (QualBarChart) — its labels had no fit check at all', () => {
  // The payload's shape as `QualBarChart.test.tsx` builds it: one code, one source, two groups.
  const freq = (counts: Record<string, number>): SourceFrequenciesResponse => {
    const total = Object.values(counts).reduce((a, b) => a + b, 0)
    return {
      group_by: 'role',
      codes: [{
        id: 1, name: 'Barriers', color: null, category_id: null, category_name: null, is_universal: false,
        numeric_id: 1, participant_count: 0, record_count: 0,
      }],
      sources: [{
        source_type: 'conversation', source_id: 900, source_label: 'Interview 1', dataset_id: null, dataset_name: null,
        total_segments: 500, total_word_count: 5000, coded_segments: 500, import_order: 0,
        code_counts: { '1': { count: total, word_count: total * 10 } },
        groups: Object.fromEntries(Object.entries(counts).map(([g, n]) => [g, {
          total_segments: 250, total_word_count: 2500, coded_segments: 250, code_counts: { '1': { count: n, word_count: n * 10 } },
        }])),
      }],
      totals: {
        total_segments: 500, total_word_count: 5000, coded_segments: 500, total_sources: 1,
        total_conversations: 1, total_documents: 0, total_observations: 0, total_text_columns: 0,
        coded_transcript_segments: 500, coded_texts: 0, total_participants: 0, total_records: 0, unlinked_speaker_count: 0,
      },
    } as unknown as SourceFrequenciesResponse
  }

  it('inside: the label that fits its bar is drawn, the one that does not is counted under the chart', () => {
    const { container } = render(
      <QualBarChart data={freq({ Staff: 400, Visitor: 1 })} valueMode="count" denominatorMode="total" sortOrder="alpha" customOrder={[]} groupBy="role" dataLabels="inside" />,
    )
    expect(bars(container)).toHaveLength(2)
    expect(valueLabels(container).map(l => l.text)).toEqual(['400'])
    expect(hiddenNote(container)).toBe('1 of 2 values shown; the rest do not fit at this width.')
  })
})
