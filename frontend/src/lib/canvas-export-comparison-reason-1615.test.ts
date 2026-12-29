/**
 * #1615 (lead addition from r6's found-beside) — a Canvas comparison the server answered with no
 * rows and a REASON exports that reason, as the embed shows it on screen. Before, the file printed
 * nothing for it (the embed said D275's sentence, now "This comparison uses a variable worked out
 * from coding, which is hidden while blind.", and the document said nothing at all).
 *
 * Positive control: an empty answer with no reason (a server that predates the field) still
 * exports nothing, exactly as before.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { CanvasTheme } from '@/lib/api'

vi.mock('html-to-image', () => ({ toPng: vi.fn() }))
vi.mock('@/lib/api', () => ({
  metricsApi: { quickCompute: vi.fn(), crossTabulation: vi.fn() },
  comparisonsApi: { groupComparison: vi.fn() },
  codeAnalysisApi: {},
  codesApi: { list: vi.fn() },
  observationsApi: { list: vi.fn(), listSegments: vi.fn() },
}))

import { comparisonsApi } from '@/lib/api'
import { docxChartTables, fetchChartTables } from './canvas-export'
import { recordsLeftOutNote } from './records-left-out'

const NO_MACHINES: ReadonlySet<number> = new Set()
const LENS = { blind: true, self: 7, machineCoderIds: NO_MACHINES, selfName: null }
const COMPARISON = {
  column_ids: [1], domain_ids: [], compare_by: 9, rc_view: 'comparisons',
  test_type: 'auto', nonparametric: false,
}

function themeWithChart(config: Record<string, unknown>): CanvasTheme[] {
  return [{ id: 1, content: { type: 'doc', content: [
    { type: 'chart-embed', attrs: { materialId: 1, config: JSON.stringify(config) } },
  ] } } as unknown as CanvasTheme]
}

beforeEach(() => {
  vi.mocked(comparisonsApi.groupComparison).mockReset()
})

describe('an emptied comparison exports its reason (#1615)', () => {
  it('a rating score withheld while blind: the file says so, in the embed’s words', async () => {
    vi.mocked(comparisonsApi.groupComparison).mockResolvedValue(
      { rows: [], groups: [], unavailable_reason: 'rating_withheld_blind' } as never,
    )
    const tables = await fetchChartTables(themeWithChart(COMPARISON), 4, LENS)
    const entry = tables.get(1)
    expect(entry?.md).toContain('This comparison uses a variable worked out from coding, which is hidden while blind.')
    // #1637: and Word, which printed "Chart data unavailable".
    expect(docxChartTables(tables).get(1)?.message).toBe('This comparison uses a variable worked out from coding, which is hidden while blind.')
    expect(entry?.html).toContain('This comparison uses a variable worked out from coding, which is hidden while blind.')
  })

  it('positive control: no reason sent — the file stays empty, as before', async () => {
    vi.mocked(comparisonsApi.groupComparison).mockResolvedValue({ rows: [], groups: [] } as never)
    // An empty export is no entry at all (`md: ''` is dropped from the map) — today's behaviour.
    const tables = await fetchChartTables(themeWithChart(COMPARISON), 4, LENS)
    expect(tables.has(1)).toBe(false)
    expect(comparisonsApi.groupComparison).toHaveBeenCalledTimes(1)
  })
})

describe('row 62 (3b) — who is in no group travels into the file', () => {
  const left_out = { records: 7, of: 23, not_linked: 3, no_value: 4, variables: ['Trust (code)'], by_code: true }
  const exported = async (payload: object) => {
    vi.mocked(comparisonsApi.groupComparison).mockResolvedValue(payload as never)
    return (await fetchChartTables(themeWithChart(COMPARISON), 4, LENS)).get(1)
  }

  it('under the table', async () => {
    const stats = ['Applied', 'Not applied'].map(group => ({ group, n: 8, mean: 3, sd: 1, median: 3 }))
    const rows = [{ label: 'Score', full_label: 'Score', source_id: 1, source_type: 'column', group_stats: stats, test: null, test_omitted_reason: 'no_variance', untested_groups: [] }]
    const payload = { rows, groups: ['Applied', 'Not applied'], correction: 'holm', family_size: 0 }
    expect((await exported({ ...payload, left_out }))?.html).toContain(recordsLeftOutNote(left_out))
    expect((await exported({ ...payload, left_out: null }))?.html).not.toContain('left out')
  })

  it('in place of a table nobody is in', async () => {
    const entry = await exported({ rows: [], groups: [], unavailable_reason: 'no_group_values', left_out })
    expect(entry?.html).toContain(`None of these records has a value for the grouping variable. ${recordsLeftOutNote(left_out)}`)
  })
})
