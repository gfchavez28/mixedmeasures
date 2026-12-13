/**
 * #1817 — Text Coding's Cross-Analysis under the MACHINE layer while blind shows the model's
 * coding, as the Qualitative page does since #1814.
 *
 * Measured 2026-11-26f (install C, a machine coder holding a copy of Priya's 11 Staff-survey
 * codings): blind, as Priya, *Machine* — Code Density read 0.0 and Response Length listed every
 * answer as *(Uncoded)*, under *"Blind mode is on — these counts and the CSV hold only your own
 * coding."* The panel sent `coder_ids=[self]` under every layer, which the server reads as "the
 * viewer, within the machine layer": nothing. It now asks `withheldCoderScope` (the project's
 * model ids under Machine, the viewer otherwise) and says the notice only where
 * `blindNoticeApplies` (the people's layer).
 *
 * The second block is the population: every view that offers a layer picker answers both
 * questions through those two helpers — #1814 built them for one view and missed this one.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { readFileSync } from 'node:fs'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { TextCodingColumn } from '@/lib/api'
import { stripComments } from '@/lib/strip-comments'
import { SOURCE_SCAN_TIMEOUT_MS, sourceFiles, srcRel } from '@/test-support/source-tree'

const h = vi.hoisted(() => ({
  blind: { blind: true, withholding: true, settled: true },
  kinds: { known: true, failed: false, hasMachine: true, hasActiveMachine: true, machineIds: [9] as number[] | null },
}))

const filteredFrequencies = vi.fn((..._a: unknown[]) => new Promise(() => {}))
const responseLength = vi.fn((..._a: unknown[]) => new Promise(() => {}))
const codeDensity = vi.fn((..._a: unknown[]) => new Promise(() => {}))
const exportCrossAnalysis = vi.fn((..._a: unknown[]) => Promise.resolve())

vi.mock('@/lib/api', () => ({
  textAnalysisApi: {
    filteredFrequencies: (...a: unknown[]) => filteredFrequencies(...a),
    crossTabulation: vi.fn(() => new Promise(() => {})),
    codeDensity: (...a: unknown[]) => codeDensity(...a),
    responseLength: (...a: unknown[]) => responseLength(...a),
    exportCrossAnalysis: (...a: unknown[]) => exportCrossAnalysis(...a),
  },
  datasetsApi: { allColumns: vi.fn(() => Promise.resolve({ columns: [] })) },
  recodeApi: { getFrequencies: vi.fn(() => new Promise(() => {})) },
}))
vi.mock('@/hooks/useBlindMode', () => ({
  useBlindMode: () => ({ ...h.blind, blindLens: new Set<number>(), toggleReveal: () => {} }),
}))
vi.mock('@/hooks/useCoders', () => ({
  useCoders: () => ({
    coders: [
      { id: 2, username: 'Priya', color: null, coder_type: 'human' },
      { id: 3, username: 'Bob', color: null, coder_type: 'human' },
      { id: 9, username: 'model-a', color: null, coder_type: 'machine' },
    ],
    multiCoder: true,
  }),
}))
vi.mock('@/hooks/useConsensusStatus', () => ({
  useConsensusStatus: () => ({ data: { exists: false, stale_count: 0 } }),
}))
vi.mock('@/hooks/useCoderCoverage', () => ({ useProjectCoderKinds: () => h.kinds }))
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 2, username: 'Priya' } }) }))

import CrossAnalysisPanel from './CrossAnalysisPanel'

const COLUMN: TextCodingColumn = {
  column_id: 10, dataset_id: 5, dataset_name: 'Staff survey', column_name: 'q1', column_text: 'What helped?',
  column_type: 'open_text', sequence_order: 0, total_rows: 9, non_empty_rows: 9, coded_rows: 9,
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  h.blind = { blind: true, withholding: true, settled: true }
  h.kinds = { known: true, failed: false, hasMachine: true, hasActiveMachine: true, machineIds: [9] }
})

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <CrossAnalysisPanel projectId={1} focalColumnIds={[10]} textColumns={[COLUMN]} />
    </QueryClientProvider>,
  )
}

const lastArgs = (fn: { mock: { calls: unknown[][] } }) => fn.mock.calls[fn.mock.calls.length - 1][1] as Record<string, unknown>

describe('#1817 — the Machine layer while blind reads the model’s coding', () => {
  it('🔴 every read and the CSV ask for this project’s models under Machine', async () => {
    renderPanel()
    fireEvent.click(screen.getByRole('tab', { name: 'Machine' }))
    await waitFor(() => expect(lastArgs(responseLength)).toMatchObject({ layer_scope: 'machine', coder_ids: '9' }))
    expect(lastArgs(codeDensity)).toMatchObject({ layer_scope: 'machine', coder_ids: '9' })
    // (The subgroup comparison is asked only once a filter is set — `readyFilters` — and takes
    // the same `coderIncludeArr`.)
    fireEvent.click(screen.getByRole('button', { name: /Export Cross-Analysis/ }))
    expect(lastArgs(exportCrossAnalysis)).toMatchObject({ layer_scope: 'machine', coder_ids: '9' })
  })

  it('CONTROL: under Coders the same blind panel asks for the viewer alone', async () => {
    renderPanel()
    await waitFor(() => expect(lastArgs(responseLength)).toMatchObject({ layer_scope: 'human', coder_ids: '2' }))
    expect(lastArgs(codeDensity)).toMatchObject({ layer_scope: 'human', coder_ids: '2' })
  })

  it('every archived and active model counts: all of the project’s model ids are asked', async () => {
    h.kinds = { ...h.kinds, machineIds: [9, 14] }
    renderPanel()
    fireEvent.click(screen.getByRole('tab', { name: 'Machine' }))
    await waitFor(() => expect(lastArgs(responseLength)).toMatchObject({ coder_ids: '9,14' }))
  })

  it('the “only your own coding” notice is said under Coders and not under Machine', () => {
    renderPanel()
    expect(screen.getByText(/Blind mode is on — these counts and the CSV hold only your own coding/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: 'Machine' }))
    expect(screen.queryByText(/Blind mode is on/)).toBeNull()
  })

  it('nothing withheld: Machine sends no coder scope (every model), as before', async () => {
    h.blind = { blind: false, withholding: false, settled: true }
    renderPanel()
    fireEvent.click(screen.getByRole('tab', { name: 'Machine' }))
    await waitFor(() => expect(lastArgs(responseLength)).toMatchObject({ layer_scope: 'machine' }))
    expect(lastArgs(responseLength).coder_ids).toBeUndefined()
  })
})

describe('#1817 — every view offering a layer picker answers whose coding, and its notice, through the helpers', () => {
  it('🔴 each file calling showLayerPicker/offeredLayerScopes also calls withheldCoderScope and blindNoticeApplies', { timeout: SOURCE_SCAN_TIMEOUT_MS }, () => {
    const files = sourceFiles({
      ext: 'both', floor: 300,
      sentinels: ['components/CrossAnalysisPanel.tsx', 'pages/QualitativeAnalysisView.tsx', 'lib/coding-layers.ts'],
    })
    const pickers = files
      .filter(abs => srcRel(abs) !== 'lib/coding-layers.ts')
      .map(abs => ({ rel: srcRel(abs), src: stripComments(readFileSync(abs, 'utf8'), abs) }))
      .filter(f => /\b(showLayerPicker|offeredLayerScopes)\(/.test(f.src))
    // Self-check: the population is the two views #1817 is about, at least.
    expect(pickers.map(p => p.rel)).toEqual(expect.arrayContaining(['components/CrossAnalysisPanel.tsx', 'pages/QualitativeAnalysisView.tsx']))
    for (const { rel, src } of pickers) {
      expect(src, `${rel} offers a layer but does not ask withheldCoderScope`).toMatch(/\bwithheldCoderScope\(/)
      expect(src, `${rel} offers a layer but does not ask blindNoticeApplies`).toMatch(/\bblindNoticeApplies\(/)
    }
  })

  // #1877 — a SAVED layer has no picker: the Canvas Timeline embed and its export replay the
  // material's layer, and narrowed to the viewer on every layer, so a Machine-layer Timeline drew
  // nothing while blind. Every file that turns a layer into a Timeline lens (`timedLayerFor(`)
  // answers whose coding through `withheldCoderScope` — directly (the page) or through the one
  // resolver the Canvas's two readers share, which asks both helpers.
  it('🔴 each file turning a layer into a Timeline lens asks withheldCoderScope, directly or through resolveTimelineCoderLens', { timeout: SOURCE_SCAN_TIMEOUT_MS }, () => {
    const files = sourceFiles({
      ext: 'both', floor: 300,
      sentinels: ['components/canvas/QualTimelineEmbed.tsx', 'lib/canvas-export.ts', 'lib/timed-analytics.ts'],
    })
    const all = files.map(abs => ({ rel: srcRel(abs), src: stripComments(readFileSync(abs, 'utf8'), abs) }))
    const readers = all
      .filter(f => f.rel !== 'lib/timed-analytics.ts')
      .filter(f => /\btimedLayerFor\(/.test(f.src))
    // Self-check: the page and the Canvas's two readers, at least.
    expect(readers.map(r => r.rel)).toEqual(expect.arrayContaining([
      'pages/QualitativeAnalysisView.tsx', 'components/canvas/QualTimelineEmbed.tsx', 'lib/canvas-export.ts',
    ]))
    for (const { rel, src } of readers) {
      expect(src, `${rel} builds a Timeline lens from a layer but asks neither withheldCoderScope nor resolveTimelineCoderLens`)
        .toMatch(/\b(withheldCoderScope|resolveTimelineCoderLens)\(/)
    }
    const resolver = all.find(f => f.rel === 'components/canvas/qual-timeline-params.ts')!.src
    expect(resolver, 'resolveTimelineCoderLens must ask withheldCoderScope').toMatch(/\bwithheldCoderScope\(/)
    expect(resolver, 'resolveTimelineCoderLens must ask blindNoticeApplies').toMatch(/\bblindNoticeApplies\(/)
  })
})
