/**
 * #2169 on the Canvas: an embed of grouped qualitative bars says in its picture what the page says,
 * and its exported table holds the GROUPS (it was each source's counts, everyone in them). With
 * nothing in a group the sentence stands for the chart, in every format.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { TooltipProvider } from '@/components/ui/tooltip'

vi.mock('@/hooks/useAnalysisScope', () => ({ useAnalysisScope: () => ({ coderIds: null, coderScope: undefined, scopeKey: 'every-coder', scopeReady: true }) }))
vi.mock('@/components/qualitative-analysis/QualBarChart', () => ({ default: () => <p>bars by group</p> }))
vi.mock('@/lib/api', () => ({
  metricsApi: { quickCompute: vi.fn(), crossTabulation: vi.fn(), analysisColumns: vi.fn() },
  comparisonsApi: { groupComparison: vi.fn() },
  codeAnalysisApi: { sourceFrequencies: vi.fn(), frequencies: vi.fn(), saturation: vi.fn(), cooccurrence: vi.fn(), demographicComparison: vi.fn() },
  codesApi: { list: vi.fn() }, categoriesApi: { list: vi.fn() }, observationsApi: { list: vi.fn(), listSegments: vi.fn() },
}))

import { codeAnalysisApi, type CanvasTheme } from '@/lib/api'
import { docxChartTables, fetchChartTables } from '@/lib/canvas-export'
import InlineChartRenderer from './InlineChartRenderer'

const g = (total: number, coded: number, pay: number, team: number) => ({
  total_segments: total, total_word_count: 1, coded_segments: coded,
  code_counts: { 5: { count: pay, word_count: 1 }, 6: { count: team, word_count: 1 } },
})
const answer = (groups: (object | null)[], over = {}) => ({
  group_by: null, group_by_column_id: 26, group_by_name: 'Pay (code)', group_by_code: true,
  codes: [{ id: 5, name: 'Pay', is_universal: false }, { id: 6, name: 'Team', is_universal: false }],
  sources: groups.map((x, i) => ({ source_type: 'conversation', source_id: i, source_label: `Talk ${i}`, total_segments: 3, coded_segments: 2, code_counts: { 5: { count: 2 }, 6: { count: 2 } }, groups: x })),
  totals: { total_segments: groups.length * 3, coded_segments: groups.length * 2 }, ...over,
})
const SOME = answer([{ Applied: g(3, 2, 1, 1) }, { Applied: g(3, 1, 1, 0) }, null])
const NOBODY = answer([null, null])
const CONFIG = {
  tab: 'descriptives', chart_type: 'bar', code_mode: 'codes', code_ids: [5, 6], conversation_ids: [1, 2, 3], show_chart_n: true, group_by_column_id: 26,
}
const BY = 'Grouped by Pay (code)'
const LEFT = '3 of 9 segments are in no group and left out: not linked to a participant, or with no value for Pay (code). '
  + 'A code has a value only for people whose material is all marked as fully coded.'

const serve = (a: unknown) => vi.mocked(codeAnalysisApi.sourceFrequencies).mockResolvedValue(a as never)
function embed(a: unknown, config: Record<string, unknown> = CONFIG) {
  serve(a)
  return render(
    <TooltipProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <InlineChartRenderer projectId={1} materialId={7} content={config} onFigure={() => {}} />
      </QueryClientProvider>
    </TooltipProvider>,
  ).container
}
const exported = async (a: unknown, config: Record<string, unknown> = CONFIG) => {
  serve(a)
  const theme = { id: 1, content: { type: 'doc', content: [{ type: 'chart-embed', attrs: { materialId: 7, config: JSON.stringify(config) } }] } }
  const lens = { blind: false, self: null, machineCoderIds: new Set<number>() as ReadonlySet<number>, selfName: null }
  return fetchChartTables([theme as unknown as CanvasTheme], 3, lens)
}

beforeEach(() => { vi.mocked(codeAnalysisApi.sourceFrequencies).mockReset() })
afterEach(cleanup)

describe('the embed', () => {
  it('says both lines, and its own N, inside what is captured for Word, HTML and PDF', async () => {
    const container = embed(SOME)
    await screen.findByText('bars by group')
    const picture = within(container.querySelector('[data-chart-capture-root]') as HTMLElement)
    expect(picture.getByText(BY)).toBeInTheDocument()
    expect(picture.getByText(LEFT)).toBeInTheDocument()
    expect(picture.getByText('N = 3')).toBeInTheDocument()           // the groups' coded segments, not all 6
  })

  it('🔴 with nothing in a group, why — and nothing that could be captured as a chart', async () => {
    const container = embed(NOBODY)
    expect(await screen.findByText(/^None of these segments has a value for the grouping variable\. 6 of 6 segments/)).toBeInTheDocument()
    expect(container.querySelector('[data-chart-capture-root]')).toBeNull()
    expect(screen.queryByText('bars by group')).toBeNull()
  })

  it('CONTROL — an ungrouped one says neither and keeps its N', async () => {
    const container = embed(answer([null, null], { group_by_column_id: null, group_by_name: null }), { ...CONFIG, group_by_column_id: null })
    await screen.findByText('bars by group')
    expect(screen.getByText('N = 4')).toBeInTheDocument()
    expect(container).not.toHaveTextContent(/Grouped by|left out/)
  })
})

describe('its exported table', () => {
  it('🔴 holds the groups drawn, over every source, and says what the picture says', async () => {
    const tables = await exported(SOME)
    expect(tables.get(7)!.table).toEqual({ headers: ['Code', 'Applied'], rows: [['Pay', '2'], ['Team', '1']], note: `${BY}. ${LEFT}` })
    expect(tables.get(7)!.html).toContain(BY)
    expect(tables.get(7)!.md).toContain(BY)
  })

  it('with nothing in a group, the reason and no table, in Word too', async () => {
    const tables = await exported(NOBODY)
    const why = 'None of these segments has a value for the grouping variable.'
    expect(tables.get(7)!.md).toContain(why)
    expect(tables.get(7)!.html).toContain(why)
    expect(docxChartTables(tables).get(7)).toEqual({ headers: [], rows: [], message: expect.stringContaining(why) })
  })

  it('CONTROL — ungrouped it is each source’s counts, as before', async () => {
    const tables = await exported(answer([null], { group_by_column_id: null }), { ...CONFIG, group_by_column_id: null })
    expect(tables.get(7)!.table!.headers).not.toContain('Applied')
    expect(tables.get(7)!.table).not.toHaveProperty('note')
  })
})
