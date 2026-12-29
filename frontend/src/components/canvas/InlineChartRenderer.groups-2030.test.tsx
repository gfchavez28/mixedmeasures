/**
 * #2030 and D410 on the Canvas (row 62, 3c-2): an embed's captured picture says what its groups are
 * of and who is in none; with nobody in a group the sentence stands in its place; and the Markdown,
 * HTML and Word tables say the same.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { TooltipProvider } from '@/components/ui/tooltip'

vi.mock('@/hooks/useAnalysisScope', () => ({ useAnalysisScope: () => ({ coderIds: null, coderScope: undefined, scopeKey: 'every-coder', scopeReady: true }) }))
vi.mock('@/components/charts/GroupedScalarBarChart', () => ({ default: () => <p>bars by group</p> }))
vi.mock('@/lib/api', () => ({
  metricsApi: { quickCompute: vi.fn(), crossTabulation: vi.fn(), analysisColumns: vi.fn() },
  comparisonsApi: { groupComparison: vi.fn() },
  codeAnalysisApi: { sourceFrequencies: vi.fn(), frequencies: vi.fn(), saturation: vi.fn(), cooccurrence: vi.fn(), demographicComparison: vi.fn() },
  codesApi: { list: vi.fn() }, categoriesApi: { list: vi.fn() }, observationsApi: { list: vi.fn(), listSegments: vi.fn() },
}))
vi.mock('@/lib/theme-context', async () => {
  const { CHART_COLORS } = await import('@/lib/chart-data')
  return { useTheme: () => ({ isDark: false, mode: 'light', toggleTheme: vi.fn(), setTheme: vi.fn() }), useChartColors: () => CHART_COLORS }
})

import { metricsApi, type CanvasTheme } from '@/lib/api'
import { docxChartTables, fetchChartTables } from '@/lib/canvas-export'
import { recordsLeftOutNote } from '@/lib/records-left-out'
import InlineChartRenderer from './InlineChartRenderer'

const LEFT = { records: 14, of: 33, not_linked: 3, no_value: 11, variables: ['Trust (code)'], by_code: true }
const ALL_OUT = { ...LEFT, records: 33, no_value: 30 }
const metric = (groups: [string | null, number][], over = {}) => ({
  id: 1, name: 'Wellbeing', input_source_label: 'Wellbeing', metric_type: 'mean', input_source_id: 5, input_source_type: 'dataset_column',
  grouping_column_id: 26, grouping_column_id_2: null, grouping_mode: 'column', grouping_names: ['Trust (code)'], left_out: LEFT,
  results: groups.map(([group_value, valid_n]) => ({ group_value, valid_n, result_data: { mean: 5 } })), ...over,
})
const SOME = metric([[null, 14], ['Applied', 14], ['Not applied', 5]])
const NOBODY = metric([[null, 33]], { unavailable_reason: 'no_group_values', left_out: ALL_OUT })
const CONFIG = { column_ids: [5], domain_ids: [], metric_type: 'mean', chart_type: 'horizontal_bar', grouping_column_id: 26 }

const answer = (m: unknown) => vi.mocked(metricsApi.quickCompute).mockResolvedValue({ metrics: [m], computed_count: 0, reused_count: 1 } as never)
function embed(m: unknown, config: Record<string, unknown> = CONFIG, onFigure: (f: unknown) => void = () => {}) {
  answer(m)
  return render(
    <TooltipProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <InlineChartRenderer projectId={1} materialId={7} content={config} onFigure={onFigure} />
      </QueryClientProvider>
    </TooltipProvider>,
  ).container
}
const exported = async (m: unknown, config: Record<string, unknown> = CONFIG) => {
  answer(m)
  const theme = { id: 1, content: { type: 'doc', content: [{ type: 'chart-embed', attrs: { materialId: 7, config: JSON.stringify(config) } }] } }
  const lens = { blind: false, self: null, machineCoderIds: new Set<number>() as ReadonlySet<number>, selfName: null }
  return fetchChartTables([theme as unknown as CanvasTheme], 3, lens)
}

class NoopResizeObserver { observe() {} unobserve() {} disconnect() {} }
vi.stubGlobal('ResizeObserver', NoopResizeObserver)
beforeEach(() => { vi.mocked(metricsApi.quickCompute).mockReset() })
afterEach(cleanup)

describe('the embed', () => {
  it('carries both lines inside what is captured for Word, HTML and PDF', async () => {
    const container = embed(SOME)
    await screen.findByText('bars by group')
    const picture = within(container.querySelector('[data-chart-capture-root]') as HTMLElement)
    expect(picture.getByText('Grouped by Trust (code)')).toBeInTheDocument()
    expect(picture.getByText(recordsLeftOutNote(LEFT)!)).toBeInTheDocument()
  })

  it('with nobody in a group, why — and nothing that could be captured as a chart', async () => {
    const container = embed(NOBODY)
    const said = await screen.findByText(/None of these records has a value for the grouping variable/)
    expect(said).toHaveTextContent(recordsLeftOutNote(ALL_OUT)!)
    expect(container.querySelector('[data-chart-capture-root]')).toBeNull()
  })

  it('an ungrouped chart says neither', async () => {
    const container = embed(metric([[null, 33]], { grouping_column_id: null, grouping_names: [], left_out: null }), { ...CONFIG, grouping_column_id: null })
    await vi.waitFor(() => expect(container.querySelector('[data-chart-capture-root]')).not.toBeNull())
    expect(container).not.toHaveTextContent(/Grouped by|left out/)
  })
})

describe('a blind coder’s embed of a chart by a code', () => {
  const HIDDEN = metric([], { withheld_while_blind: true, left_out: null })
  it('says it is hidden, and reports no figure: numbers left out are not numbers that changed', async () => {
    const figure = vi.fn()
    const container = embed(HIDDEN, CONFIG, figure)
    expect(await screen.findByText(/worked out from coding, which is hidden while blind/)).toBeInTheDocument()
    expect(container.querySelector('[data-chart-capture-root]')).toBeNull()
    expect(figure.mock.calls.every(([f]) => f === null)).toBe(true)
    cleanup()
    embed(SOME, CONFIG, figure)                        // control: one with its numbers has a figure
    await screen.findByText('bars by group')
    expect(figure).toHaveBeenLastCalledWith(expect.objectContaining({ headline: 'n = 19' }))
  })

  it('and its export says the same, with no empty table', async () => {
    const tables = await exported(HIDDEN)
    expect(tables.get(7)!.md).toContain('hidden while blind')
    expect(docxChartTables(tables).get(7)).toMatchObject({ headers: [], message: expect.stringContaining('hidden while blind') })
  })
})

describe('its exported table', () => {
  it('says both under it, in Markdown, HTML and Word', async () => {
    const tables = await exported(SOME)
    const note = `Grouped by Trust (code). ${recordsLeftOutNote(LEFT)}`
    expect(tables.get(7)!.html).toContain(note)
    expect(tables.get(7)!.md).toContain('Grouped by Trust (code).')
    expect(docxChartTables(tables).get(7)).toMatchObject({ note })
    expect(tables.get(7)!.table!.rows.map(r => r[1])).toEqual(['Applied', 'Not applied'])
  })

  it('with nobody in a group, the reason and no table', async () => {
    const tables = await exported(NOBODY)
    expect(tables.get(7)!.md).toContain('None of these records has a value for the grouping variable.')
    expect(tables.get(7)!.html).toContain('33 of 33 records are in no group')
    // Word printed "Chart data unavailable" here.
    expect(docxChartTables(tables).get(7)).toEqual({
      headers: [], rows: [], message: `None of these records has a value for the grouping variable. ${recordsLeftOutNote(ALL_OUT)}` })
  })

  it('an ungrouped chart’s table carries no note', async () => {
    const tables = await exported(metric([[null, 33]], { grouping_column_id: null, grouping_names: [], left_out: null }), { ...CONFIG, grouping_column_id: null })
    expect(tables.get(7)!.table).not.toHaveProperty('note')
  })
})
