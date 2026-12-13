/**
 * #1913 (1) — the qualitative stacked bar, sources as bars and CODES as segments, told one code from
 * the next by colour alone, and every code with no colour drew the one fallback grey: the bundled
 * example (32 codes, none coloured) drew 32 segments and 32 legend swatches alike. Each uncoloured code
 * now takes a colour of the qualitative series palette, in code order.
 */
import { describe, it, expect } from 'vitest'
import type { CodeInfo, SourceEntry, SourceFrequenciesResponse } from '@/lib/api'
import { getCodeColor } from '@/lib/utils'
import { QUAL_GROUP_COLORS, shapeQualStackedBarData, stackedCodeColors } from './qual-chart-data'

const code = (id: number, name: string, color: string | null = null, category_color: string | null = null): CodeInfo => ({
  id, name, color, category_id: null, category_name: null, category_color,
  is_universal: false, numeric_id: id, participant_count: 0, record_count: 0,
} as CodeInfo)

const source = (id: number, counts: Record<number, number>): SourceEntry => ({
  source_type: 'conversation', source_id: id, source_label: `Interview ${id}`,
  dataset_id: null, dataset_name: null,
  total_segments: 20, total_word_count: 400, coded_segments: 15, import_order: id,
  code_counts: Object.fromEntries(Object.entries(counts).map(([c, n]) => [c, { count: n, word_count: n * 10 }])),
  groups: null,
})

function response(codes: CodeInfo[]): SourceFrequenciesResponse {
  return {
    codes,
    sources: [source(1, Object.fromEntries(codes.map((c, i) => [c.id, i + 1])))],
    totals: {
      total_segments: 20, total_word_count: 400, coded_segments: 15, total_sources: 1,
      total_conversations: 1, total_documents: 0, total_observations: 0, total_text_columns: 0,
      coded_transcript_segments: 15, coded_texts: 0, total_participants: 1, total_records: 0, unlinked_speaker_count: 0,
    },
    group_by: null,
  } as SourceFrequenciesResponse
}

describe('stackedCodeColors (#1913 1)', () => {
  it('uncoloured codes each take their own colour — HEAD drew them all in the one grey', () => {
    const codes = [code(1, 'Access'), code(2, 'Cost'), code(3, 'Staff'), code(4, 'Wait times')]
    const colors = Object.values(stackedCodeColors(codes))

    expect(new Set(colors).size).toBe(4)
    expect(colors).not.toContain(getCodeColor(code(9, 'x')))
    expect(colors).toEqual(QUAL_GROUP_COLORS.slice(0, 4))
  })

  it('a code\'s own colour, then its category\'s, still win', () => {
    const colors = stackedCodeColors([code(1, 'Own', '#123456'), code(2, 'Category', null, '#abcdef'), code(3, 'None')])

    expect(colors).toEqual({ Own: '#123456', Category: '#abcdef', None: QUAL_GROUP_COLORS[0] })
  })

  it('a code keeps its colour whatever the chart\'s sort (code order, not drawing order)', () => {
    const codes = [code(4, 'Wait times'), code(1, 'Access'), code(2, 'Cost'), code(3, 'Staff')]
    const byAlpha = shapeQualStackedBarData(response(codes), 'sources-rows', 'alpha', 'count', 'total').colors
    const byCount = shapeQualStackedBarData(response(codes), 'sources-rows', 'count_desc', 'count', 'total').colors

    expect(byAlpha).toEqual(byCount)
    expect(byAlpha.Access).toBe(QUAL_GROUP_COLORS[0]) // id 1
    expect(byAlpha['Wait times']).toBe(QUAL_GROUP_COLORS[3]) // id 4
  })

  it('past the palette the colours come round again (stated: no patterns on this chart yet)', () => {
    const codes = Array.from({ length: QUAL_GROUP_COLORS.length + 1 }, (_, i) => code(i + 1, `C${i + 1}`))
    const colors = stackedCodeColors(codes)

    expect(colors[`C${QUAL_GROUP_COLORS.length + 1}`]).toBe(QUAL_GROUP_COLORS[0])
  })
})
