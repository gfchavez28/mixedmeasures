/**
 * #1990 — a Machine-layer Timeline on a Canvas says it shows the model's coding.
 *
 * Before it a Timeline of the Coders layer and one of the Machine layer were two identical
 * "5 codes" blocks: on the Canvas, in Markdown and in Word (the people's one captioned only while
 * blind, #1962), and as two identical "5 codes" entries in the Materials drawer. Provenance is
 * the third of MM's five questions.
 *
 * Fixture (#1877's): a person (1), a colleague (2) and two models (3, and 4 — archived, so only
 * coverage names it). NOT blind here — #1877's file holds the blind case — so the scope is the
 * saved coder filter, or every model in the project.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { render, screen, cleanup, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { CanvasTheme } from '@/lib/api'

vi.mock('html-to-image', () => ({ toPng: vi.fn() }))

vi.mock('@/lib/api', () => ({
  codesApi: { list: vi.fn() },
  categoriesApi: { list: vi.fn() },
  observationsApi: { list: vi.fn(), listSegments: vi.fn() },
  codeAnalysisApi: { coderCoverage: vi.fn() },
}))

vi.mock('@/hooks/useBlindMode', () => ({
  useBlindMode: () => ({ blind: false, withholding: false, settled: true, blindLens: new Set<number>(), toggleReveal: vi.fn() }),
}))
const MACHINE_IDS = vi.hoisted(() => new Set<number>([3]))
vi.mock('@/hooks/useCoders', () => ({
  useMachineCoderIds: () => MACHINE_IDS,
  useCoders: () => ({
    coders: [],
    coderMap: new Map([
      [1, { id: 1, username: 'ana', display_color: '#3b82f6' }],
      [2, { id: 2, username: 'bram', display_color: '#ef4444' }],
      [3, { id: 3, username: 'model-x', display_color: '#10b981', coder_type: 'ai' }],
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
import { machineTimelineCaption, resolveTimelineCoderLens, timelineModelNames } from './qual-timeline-params'
import { docxChartTables, fetchChartTables } from '@/lib/canvas-export'
import { layerNameSuffix, projectMachineNames } from '@/lib/coding-layers'
import { stripComments } from '@/lib/strip-comments'

const CODES = [
  { id: 70, name: 'Rapport', color: '#3b82f6', is_active: true, category_id: null, category_color: null },
  { id: 71, name: 'Silence', color: '#ef4444', is_active: true, category_id: null, category_color: null },
]
const OBSERVATIONS = [{ id: 1, name: 'Playground morning', media_duration_seconds: 600, segmentation_frozen_at: null }]
const detail = (code_id: number, user_id: number) => ({ code_id, user_id, attribution: null, is_universal: false })
const CLIPS = [
  { id: 11, sequence_order: 1, start_time: 0, end_time: 60, text: 'a', applied_codes: [70], attached_notes: [], created_at: '',
    applied_code_details: [detail(70, 1), detail(70, 2), detail(70, 3), detail(70, 4)] },
  { id: 12, sequence_order: 2, start_time: 120, end_time: 180, text: 'b', applied_codes: [71], attached_notes: [], created_at: '',
    applied_code_details: [detail(71, 2), detail(71, 3)] },
]
const COVERAGE = {
  coders: [
    { user_id: 1, username: 'ana', display_color: null, archived: false, coder_type: 'human' },
    { user_id: 2, username: 'bram', display_color: null, archived: false, coder_type: 'human' },
    { user_id: 3, username: 'model-x', display_color: null, archived: false, coder_type: 'ai' },
    { user_id: 4, username: 'model-y', display_color: null, archived: true, coder_type: 'ai' },
  ],
  count: 4,
}

function config(layer: 'human' | 'machine', coderIds: number[] = []): Record<string, unknown> {
  return {
    tab: 'descriptives', chart_type: 'timeline', source: 'all', code_mode: 'codes',
    code_ids: [70, 71], conversation_ids: [], text_column_ids: [], document_ids: [],
    observation_ids: [1], exclude_facilitator: true, participant_ids: [], coder_ids: coderIds,
    layer_scope: layer,
  }
}
function renderEmbed(layer: 'human' | 'machine', coderIds: number[] = []) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <QualTimelineEmbed projectId={3} params={extractQualComputeParams(config(layer, coderIds))} />
    </QueryClientProvider>,
  )
}
const drawn = () => screen.findByRole('table', { name: /Playground morning/i })

const BOTH = 'Shows the Machine layer: codes imported from the models “model-x” and “model-y”, not a person’s coding.'
const ONE = 'Shows the Machine layer: codes imported from the model “model-x”, not a person’s coding.'
const NONE_NAMED = 'Shows the Machine layer: codes imported from a model, not a person’s coding.'

afterEach(cleanup)
beforeEach(() => {
  for (const m of [codesApi.list, categoriesApi.list, observationsApi.list, observationsApi.listSegments, codeAnalysisApi.coderCoverage]) {
    vi.mocked(m).mockReset()
  }
  vi.mocked(codesApi.list).mockResolvedValue({ codes: CODES, total: 2 } as never)
  vi.mocked(categoriesApi.list).mockResolvedValue({ categories: [], total: 0 } as never)
  vi.mocked(observationsApi.list).mockResolvedValue(OBSERVATIONS as never)
  vi.mocked(observationsApi.listSegments).mockResolvedValue(CLIPS as never)
  vi.mocked(codeAnalysisApi.coderCoverage).mockResolvedValue(COVERAGE as never)
})

describe('#1990 — the words', () => {
  it('names no model, one, two, or a list', () => {
    expect(machineTimelineCaption(null)).toBe(NONE_NAMED)
    expect(machineTimelineCaption([])).toBe(NONE_NAMED)
    expect(machineTimelineCaption(['model-x'])).toBe(ONE)
    expect(machineTimelineCaption(['model-x', 'model-y'])).toBe(BOTH)
    expect(machineTimelineCaption(['a', 'b', 'c'])).toBe(
      'Shows the Machine layer: codes imported from the models “a”, “b” and “c”, not a person’s coding.')
  })

  it('the models are the project’s (archived included), narrowed by the lens’s include set', () => {
    const names = projectMachineNames(COVERAGE.coders)
    expect([...names]).toEqual([[3, 'model-x'], [4, 'model-y']]) // people left out
    const lens = (saved: number[] | null) => resolveTimelineCoderLens(saved, false, 1, true, MACHINE_IDS, 'machine', null)
    expect(timelineModelNames(lens(null), names)).toEqual(['model-x', 'model-y'])
    expect(timelineModelNames(lens([3, 1]), names)).toEqual(['model-x'])
    expect(timelineModelNames(lens(null), null), 'unknown models: name none').toBeNull()
  })

  it('a saved figure’s automatic name carries a layer that is not the people’s', () => {
    expect(layerNameSuffix('human')).toBe('')
    expect(layerNameSuffix('machine')).toBe(' · Machine layer')
    expect(layerNameSuffix('consensus')).toBe(' · Consensus layer')
  })
})

describe('#1990 — the Canvas embed', () => {
  it('a Machine-layer Timeline says whose coding it shows: every model in the project', async () => {
    renderEmbed('machine')
    await drawn()
    const line = screen.getByText(BOTH)
    // Left out of the captured image: every export prints it as the table's caption.
    expect(line).toHaveAttribute('data-exclude-export')
  })

  it('a saved coder filter narrows the models it names', async () => {
    renderEmbed('machine', [3])
    await drawn()
    expect(screen.getByText(ONE)).toBeInTheDocument()
  })

  it('a failed coverage read still draws, and names no model', async () => {
    vi.mocked(codeAnalysisApi.coderCoverage).mockRejectedValue(new Error('500'))
    renderEmbed('machine')
    await drawn()
    expect(screen.getByText(NONE_NAMED)).toBeInTheDocument()
  })

  it('control — the people’s layer says nothing of the kind, and asks for no coverage', async () => {
    renderEmbed('human')
    const table = await drawn()
    expect(within(table).getByRole('row', { name: /^Rapport/ })).toBeInTheDocument()
    expect(screen.queryByText(/Machine layer/)).not.toBeInTheDocument()
    expect(codeAnalysisApi.coderCoverage).not.toHaveBeenCalled()
  })
})

describe('#1990 — the export says it too, in every format', () => {
  const theme = (layer: 'human' | 'machine'): CanvasTheme[] => [{
    id: 1,
    content: { type: 'doc', content: [{ type: 'chart-embed', attrs: { materialId: 1, config: JSON.stringify(config(layer)) } }] },
  } as unknown as CanvasTheme]
  const lens = { blind: false, self: 1, machineCoderIds: MACHINE_IDS as ReadonlySet<number>, selfName: 'ana' }

  it('the Machine layer’s table is captioned in Markdown, HTML and Word', async () => {
    const tables = await fetchChartTables(theme('machine'), 3, lens)
    const t = tables.get(1)!
    expect(t.table!.caption).toBe(BOTH)
    expect(t.md).toContain(BOTH)
    expect(t.html).toContain(`<p class="caption">${BOTH}</p>`)
    expect(docxChartTables(tables).get(1)!.caption).toBe(BOTH)
  })

  it('not blind, a failed coverage read keeps the table and names no model', async () => {
    vi.mocked(codeAnalysisApi.coderCoverage).mockRejectedValue(new Error('500'))
    const t = (await fetchChartTables(theme('machine'), 3, lens)).get(1)!
    expect(t.md).toContain('| Playground morning | Silence | 1 |')
    expect(t.table!.caption).toBe(NONE_NAMED)
  })

  it('control — the people’s layer, not blind, has no caption', async () => {
    const t = (await fetchChartTables(theme('human'), 3, lens)).get(1)!
    expect(t.table!.caption).toBeUndefined()
    expect(codeAnalysisApi.coderCoverage).not.toHaveBeenCalled()
  })
})

describe('#1990 — the Qualitative page names the layer in every automatic name', () => {
  const src = stripComments(readFileSync(join(__dirname, '../../pages/QualitativeAnalysisView.tsx'), 'utf-8'))
  const body = src.match(/const generateAutoName = useCallback\(\(\) => \{([\s\S]*?)\n {2}\}, \[([^\]]*)\]\)/)

  it('reads the layer once and appends it on every return', () => {
    expect(body, 'generateAutoName').not.toBeNull()
    expect(body![1]).toMatch(/const layer = layerNameSuffix\(qa\.layerScope\)/)
    const returns = body![1].match(/return [^\n]+/g) ?? []
    expect(returns.length, 'the population: every return').toBeGreaterThanOrEqual(4)
    for (const r of returns) expect(r).toMatch(/\$\{layer\}`$/)
    expect(body![2]).toMatch(/\bqa\.layerScope\b/)
  })
})
