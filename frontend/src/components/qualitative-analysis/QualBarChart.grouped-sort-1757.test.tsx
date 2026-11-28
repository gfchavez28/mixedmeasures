/**
 * #1757 AL-5 — under a Group by, the qualitative bar chart's *Sort* did nothing: the
 * grouped path drew `axis.drawn` in payload order and never read `sortOrder`. It now
 * takes the code axis from `qual-chart-data.ts::orderedDrawnCodes`, the rule every
 * other qualitative chart orders by (`orderCodeAxis` over the whole selection's sizes).
 *
 * Read from what the chart DRAWS — the y-axis categories in drawn order.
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

import QualBarChart from './QualBarChart'
import { stubChartGlobals, yAxisCategories } from '@/test-support/recharts-render'
import type { SourceFrequenciesResponse } from '@/lib/api'
import type { QualSortOrder } from '@/lib/qual-analysis-types'

beforeEach(stubChartGlobals)
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

// Import order, alphabetical and count order all DISAGREE (#675's fixture rule).
const CODES: [number, string][] = [[101, 'Trust'], [102, 'Cost'], [103, 'Distance'], [104, 'Barriers'], [105, 'Access']]
const counts = (vals: number[]) =>
  Object.fromEntries(CODES.map(([id], i) => [String(id), { count: vals[i], word_count: vals[i] * 10 }]))

// Whole-selection counts: Trust 1, Cost 3, Distance 6, Barriers 2, Access 4.
const GROUPED: SourceFrequenciesResponse = {
  group_by: 'gender',
  codes: CODES.map(([id, name], i) => ({
    id, name, color: null, category_id: null, category_name: null, is_universal: false,
    numeric_id: i + 1, participant_count: 0, record_count: 0,
  })),
  sources: [{
    source_type: 'conversation', source_id: 900, source_label: 'Interview 1',
    dataset_id: null, dataset_name: null,
    total_segments: 20, total_word_count: 400, coded_segments: 16, import_order: 0,
    code_counts: counts([1, 3, 6, 2, 4]),
    groups: {
      Men: { total_segments: 10, total_word_count: 200, coded_segments: 8, code_counts: counts([1, 2, 1, 2, 2]) },
      Women: { total_segments: 10, total_word_count: 200, coded_segments: 8, code_counts: counts([0, 1, 5, 0, 2]) },
    },
  }],
  totals: {
    total_segments: 20, total_word_count: 400, coded_segments: 16, total_sources: 1,
    total_conversations: 1, total_documents: 0, total_observations: 0, total_text_columns: 0,
    coded_transcript_segments: 16, coded_texts: 0, total_participants: 0, total_records: 0, unlinked_speaker_count: 0,
  },
}

const drawnOrder = (sortOrder: QualSortOrder, customOrder: number[] = []) =>
  yAxisCategories(render(
    <QualBarChart data={GROUPED} valueMode="count" denominatorMode="total" sortOrder={sortOrder}
      customOrder={customOrder} groupBy="gender" />,
  ).container).map(c => c.category)

describe('AL-5 — Sort orders the codes of a grouped bar chart', () => {
  it('import order (the control: unchanged)', () => {
    expect(drawnOrder('import')).toEqual(['Trust', 'Cost', 'Distance', 'Barriers', 'Access'])
  })

  it('alphabetical', () => {
    expect(drawnOrder('alpha')).toEqual(['Access', 'Barriers', 'Cost', 'Distance', 'Trust'])
  })

  it('count, high to low — by the whole selection, as the ungrouped bar ranks them', () => {
    expect(drawnOrder('count_desc')).toEqual(['Distance', 'Access', 'Cost', 'Barriers', 'Trust'])
  })

  it('custom', () => {
    expect(drawnOrder('custom', [104, 101])).toEqual(['Barriers', 'Trust', 'Cost', 'Distance', 'Access'])
  })
})
