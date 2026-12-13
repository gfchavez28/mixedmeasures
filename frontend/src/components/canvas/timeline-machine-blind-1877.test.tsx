/**
 * #1877 — a Timeline saved on the MACHINE layer, placed on a Canvas, read while blind.
 *
 * Blind mode withholds a COLLEAGUE's coding; a model is not a colleague (#989), and the
 * Qualitative page's Machine layer shows the model's coding while blind (#1814). The Canvas
 * embed and its export narrowed the lens to the viewer whatever the saved layer, so the
 * Machine layer drew nothing, under "this timeline shows only your own coding", and every
 * export carried an empty table.
 *
 * Fixture: the viewer (1, a person), a colleague (2, a person) and two models (3 and 4).
 * Rapport's clip is marked by all four; Silence's only by the colleague and model 3 — so the
 * Machine layer's answer (the models' marks: 2 and 1) differs from the viewer-only answer
 * (0 and 0, the layer having no person in it). Two models on one clip make the pooling
 * disclosure ("pools all visible coders") a fact on that layer.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { render, screen, cleanup, within, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { CanvasTheme } from '@/lib/api'

vi.mock('html-to-image', () => ({ toPng: vi.fn() }))

vi.mock('@/lib/api', () => ({
  codesApi: { list: vi.fn() },
  categoriesApi: { list: vi.fn() },
  observationsApi: { list: vi.fn(), listSegments: vi.fn() },
  codeAnalysisApi: { coderCoverage: vi.fn() },
}))

const blindState = { blind: true, withholding: true }
vi.mock('@/hooks/useBlindMode', () => ({
  useBlindMode: () => ({
    blind: blindState.blind,
    withholding: blindState.withholding,
    settled: true,
    blindLens: new Set<number>(),
    toggleReveal: vi.fn(),
  }),
}))
const MACHINE_IDS = vi.hoisted(() => new Set<number>([3, 4]))
vi.mock('@/hooks/useCoders', () => ({
  useMachineCoderIds: () => MACHINE_IDS,
  useCoders: () => ({
    coders: [
      { id: 1, username: 'ana', display_color: '#3b82f6' },
      { id: 2, username: 'bram', display_color: '#ef4444' },
      { id: 3, username: 'model-x', display_color: '#10b981', coder_type: 'ai' },
      { id: 4, username: 'model-y', display_color: '#f59e0b', coder_type: 'ai' },
    ],
    coderMap: new Map([
      [1, { id: 1, username: 'ana', display_color: '#3b82f6' }],
      [2, { id: 2, username: 'bram', display_color: '#ef4444' }],
      [3, { id: 3, username: 'model-x', display_color: '#10b981', coder_type: 'ai' }],
      [4, { id: 4, username: 'model-y', display_color: '#f59e0b', coder_type: 'ai' }],
    ]),
    multiCoder: true,
    status: 'ready',
  }),
}))
vi.mock('@/lib/auth-context', () => ({
  useAuth: () => ({ user: { id: 1, username: 'ana' } }),
}))

import { codesApi, categoriesApi, observationsApi, codeAnalysisApi } from '@/lib/api'
import QualTimelineEmbed from './QualTimelineEmbed'
import { extractQualComputeParams } from './inline-chart-params'
import { docxChartTables, fetchChartTables } from '@/lib/canvas-export'

const CODES = [
  { id: 70, name: 'Rapport', color: '#3b82f6', is_active: true, category_id: null, category_color: null },
  { id: 71, name: 'Silence', color: '#ef4444', is_active: true, category_id: null, category_color: null },
]
const OBSERVATIONS = [
  { id: 1, name: 'Playground morning', media_duration_seconds: 600, segmentation_frozen_at: null },
]
const detail = (code_id: number, user_id: number) =>
  ({ code_id, user_id, attribution: null, is_universal: false })
const CLIPS = [
  {
    id: 11, sequence_order: 1, start_time: 0, end_time: 60, text: 'a',
    applied_codes: [70], attached_notes: [], created_at: '',
    applied_code_details: [detail(70, 1), detail(70, 2), detail(70, 3), detail(70, 4)],
  },
  {
    id: 12, sequence_order: 2, start_time: 120, end_time: 180, text: 'b',
    applied_codes: [71], attached_notes: [], created_at: '',
    applied_code_details: [detail(71, 2), detail(71, 3)],
  },
]
/** The project's coverage: two people and the model (#1814's source of the model ids). */
const COVERAGE = {
  coders: [
    { user_id: 1, username: 'ana', display_color: null, archived: false, coder_type: 'human' },
    { user_id: 2, username: 'bram', display_color: null, archived: false, coder_type: 'human' },
    { user_id: 3, username: 'model-x', display_color: null, archived: false, coder_type: 'ai' },
    // Archived: its codings stay on the Machine layer (#1814), so it is in the scope too.
    { user_id: 4, username: 'model-y', display_color: null, archived: true, coder_type: 'ai' },
  ],
  count: 4,
}

function config(layer: 'human' | 'machine'): Record<string, unknown> {
  return {
    tab: 'descriptives', chart_type: 'timeline', source: 'all', code_mode: 'codes',
    code_ids: [70, 71], conversation_ids: [], text_column_ids: [], document_ids: [],
    observation_ids: [1], exclude_facilitator: true, participant_ids: [], coder_ids: [],
    layer_scope: layer,
  }
}

function renderEmbed(layer: 'human' | 'machine', qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const ui = () => (
    <QueryClientProvider client={qc}>
      <QualTimelineEmbed projectId={3} params={extractQualComputeParams(config(layer))} />
    </QueryClientProvider>
  )
  return { qc, ui, ...render(ui()) }
}

const marksIn = async (code: string) => {
  const table = await screen.findByRole('table', { name: /Playground morning/i })
  const row = within(table).getByRole('row', { name: new RegExp(`^${code}`) })
  return within(row).getAllByRole('cell')[0].textContent?.trim()
}
const titles = () => Array.from(document.querySelectorAll('[title]')).map(el => el.getAttribute('title') ?? '')

afterEach(cleanup)
beforeEach(() => {
  blindState.blind = true
  blindState.withholding = true
  for (const m of [codesApi.list, categoriesApi.list, observationsApi.list, observationsApi.listSegments, codeAnalysisApi.coderCoverage]) {
    vi.mocked(m).mockReset()
  }
  vi.mocked(codesApi.list).mockResolvedValue({ codes: CODES, total: 2 } as never)
  vi.mocked(categoriesApi.list).mockResolvedValue({ categories: [], total: 0 } as never)
  vi.mocked(observationsApi.list).mockResolvedValue(OBSERVATIONS as never)
  vi.mocked(observationsApi.listSegments).mockResolvedValue(CLIPS as never)
  vi.mocked(codeAnalysisApi.coderCoverage).mockResolvedValue(COVERAGE as never)
})

describe('#1877 — the Canvas embed of a Machine-layer Timeline, while blind', () => {
  it('draws the models’ marks, as the Qualitative page does', async () => {
    renderEmbed('machine')
    expect(await marksIn('Rapport')).toBe('2')
    expect(await marksIn('Silence')).toBe('1')
  })

  it('keeps the pooling disclosure there: two models’ marks on one clip count once', async () => {
    renderEmbed('machine')
    await marksIn('Rapport')
    expect(screen.getByText(/pools all visible coders/i)).toBeInTheDocument()
  })

  it('says nothing about "only your own coding" there — the sentence would be false', async () => {
    renderEmbed('machine')
    await marksIn('Rapport')
    expect(screen.queryByText(/only your own coding/i)).not.toBeInTheDocument()
  })

  it('never draws a colleague on the Machine layer: no mark of theirs, no name', async () => {
    renderEmbed('machine')
    await marksIn('Rapport')
    expect(titles().some(t => t.includes('bram'))).toBe(false)
    expect(screen.queryByText(/bram/)).not.toBeInTheDocument()
  })

  it('the people’s layer is unchanged: the viewer’s own marks, and the notice', async () => {
    renderEmbed('human')
    expect(await marksIn('Rapport')).toBe('1')
    expect(await marksIn('Silence')).toBe('0')
    expect(screen.getByText(/only your own coding/i)).toBeInTheDocument()
    expect(titles().some(t => t.includes('bram'))).toBe(false)
  })

  it('waits for the project’s models before drawing (an export must not capture the empty layer)', async () => {
    let answer: (v: unknown) => void = () => {}
    vi.mocked(codeAnalysisApi.coderCoverage).mockReturnValue(new Promise(r => { answer = r }) as never)
    const { qc } = renderEmbed('machine')
    await waitFor(() => expect(observationsApi.list).toHaveBeenCalled())
    await waitFor(() => expect(qc.isFetching()).toBe(1))
    expect(screen.getByText('Loading chart...')).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    // Positive control: the coverage answering is what releases it.
    answer(COVERAGE)
    expect(await marksIn('Silence')).toBe('1')
  })

  it('a FAILED coverage read stops the wait and fails closed: an empty layer, never a person', async () => {
    vi.mocked(codeAnalysisApi.coderCoverage).mockRejectedValue(new Error('500'))
    renderEmbed('machine')
    expect(await marksIn('Rapport')).toBe('0')
    expect(await marksIn('Silence')).toBe('0')
  })

  it('asks for the coverage on the Machine layer only — blind (the scope) or not (#1990: the models’ names)', async () => {
    renderEmbed('human')
    await marksIn('Rapport')
    expect(codeAnalysisApi.coderCoverage).not.toHaveBeenCalled()
    cleanup()
    blindState.blind = false
    blindState.withholding = false
    renderEmbed('machine')
    await marksIn('Rapport')
    expect(codeAnalysisApi.coderCoverage).toHaveBeenCalledTimes(1)
    cleanup()
    blindState.blind = true
    blindState.withholding = true
    renderEmbed('machine')
    await marksIn('Rapport')
    expect(codeAnalysisApi.coderCoverage).toHaveBeenCalledTimes(2)
  })
})

describe('#1877 — its export agrees with the embed', () => {
  const theme = (layer: 'human' | 'machine'): CanvasTheme[] => [{
    id: 1,
    content: { type: 'doc', content: [{ type: 'chart-embed', attrs: { materialId: 1, config: JSON.stringify(config(layer)) } }] },
  } as unknown as CanvasTheme]
  const blindLens = { blind: true, self: 1, machineCoderIds: MACHINE_IDS as ReadonlySet<number>, selfName: 'Alice' }

  it('the Machine layer’s table holds the models’ marks, not an empty table', async () => {
    const md = (await fetchChartTables(theme('machine'), 3, blindLens)).get(1)!.md
    expect(md).toContain('| Playground morning | Rapport | 2 |')
    expect(md).toContain('| Playground morning | Silence | 1 |')
  })

  it('the people’s layer stays the viewer’s own, and reads no coverage', async () => {
    const md = (await fetchChartTables(theme('human'), 3, blindLens)).get(1)!.md
    expect(md).toContain('| Playground morning | Rapport | 1 |')
    expect(md).toContain('| Playground morning | Silence | 0 |')
    expect(codeAnalysisApi.coderCoverage).not.toHaveBeenCalled()
  })

  // #1962: #1899's caption ("Shows only Alice’s coding") reached the people's layer and not the
  // Machine's, where the table holds the models' marks — none of them Alice's. The embed shows
  // no "only your own coding" notice there (above); the file now says nothing either.
  const CAPTION = 'Shows only Alice’s coding: colleagues’ coding was hidden when this was exported.'
  it('#1962 — the Machine layer’s file says nothing about "only Alice’s coding", in any format', async () => {
    const tables = await fetchChartTables(theme('machine'), 3, blindLens)
    const t = tables.get(1)!
    expect(t.md).toContain('| Playground morning | Silence | 1 |') // the model's mark
    expect(t.md).not.toContain('Shows only')
    expect(t.html).not.toContain('Shows only')
    // #1990: it says whose marks they are instead — the project's two models (the archived one
    // too), the withheld scope.
    const MACHINE = 'Shows the Machine layer: codes imported from the models “model-x” and “model-y”, not a person’s coding.'
    expect(t.table!.caption).toBe(MACHINE)
    expect(docxChartTables(tables).get(1)!.caption, 'and Word is sent the same line').toBe(MACHINE)
  })

  it('#1962 control — the people’s layer keeps the caption in every format', async () => {
    const tables = await fetchChartTables(theme('human'), 3, blindLens)
    const t = tables.get(1)!
    expect(t.table!.caption).toBe(CAPTION)
    expect(t.md).toContain(CAPTION)
    expect(t.html).toContain(`<p class="caption">${CAPTION}</p>`)
    expect(docxChartTables(tables).get(1)!.caption).toBe(CAPTION)
  })
})
