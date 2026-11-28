/**
 * #1814 — while blind, the Qualitative page's *Machine* layer shows the MODEL's coding.
 *
 * Every door on the page was sent the viewer's own id while blind mode withheld, and the server
 * narrows WITHIN the machine layer by that scope (pinned on purpose:
 * `backend/tests/test_quote_board_layer_1758.py::test_a_coder_scope_narrows_within_the_machine_layer`),
 * so a blind viewer's Machine layer was empty on every view — while a model is not a colleague
 * (#989) and Model comparison is "narrowed, never hidden". DECIDED 2026-11-26d (option 1): under
 * Machine while withholding the scope is this project's models, from its coverage (never the
 * roster, #1791), and the viewer's own while they are unknown.
 *
 * What this holds, on the page (the fix is in its wiring):
 *   1. blind, Machine: the board's read sends the project's model — an ARCHIVED one included —
 *      never the viewer; the notice "only your own codes" is not shown (it would be false);
 *   2. blind, Coders: still the viewer alone, and the notice shows (the control);
 *   3. blind, Machine, coverage unanswered: no read at all — never one under the viewer's id;
 *   4. blind, *By Source* on Machine: the model's chips show and no person's does; on Consensus
 *      (this view reads the workbench payload, which carries no consensus rows) the viewer's own,
 *      never a colleague's.
 * Fixture: Alice (1, the viewer) and Bob (2) on the roster, blind by default; a model (3).
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, cleanup, waitFor, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'
import { TooltipProvider } from '@/components/ui/tooltip'

const listQuoted = vi.fn()
const listSegments = vi.fn()
const coderCoverage = vi.fn()

const ALICE = 1, BOB = 2, MODEL = 3, ARCHIVED_MODEL = 4
const code = (id: number, name: string) => ({
  id, project_id: 1, numeric_id: id, name, description: null, color: '#2563eb',
  is_universal: false, is_active: true, created_at: '', updated_at: '',
  usage_count: 1, category_id: null, category_name: null, category_color: null, category_order: null,
})
const CODES = [code(10, 'Alice theme'), code(11, 'Bob theme'), code(12, 'Model theme')]
const details = (pairs: [number, number][]) => pairs.map(([code_id, user_id]) => ({
  code_id, user_id, attribution: null, is_universal: false, magnitude: null, magnitude_conflict: null,
}))
const QUOTE = {
  excerpt_id: 1, source_type: 'segment', segment_id: 101, dataset_value_id: null,
  text: 'A quoted turn', full_segment_text: 'A quoted turn', is_sub_segment: false,
  start_offset: null, end_offset: null, start_time: null, end_time: null,
  segment_start_time: null, segment_end_time: null, speaker_name: 'Ana', speaker_is_facilitator: false,
  participant_id: null, participant_name: null, source_name: 'Interview 1', sequence_order: 0,
  conversation_id: 5, conversation_date: null, conversation_sort_key: 5,
  document_id: null, document_name: null, observation_id: null, observation_name: null,
  dataset_id: null, dataset_name: null, column_id: null, column_name: null,
  applied_code_ids: [12], applied_code_details: [{ code_id: 12, user_id: MODEL }],
  applied_codes: [{ id: 12, name: 'Model theme', color: null, category_id: null, category_name: null, category_color: null }],
  excerpt_note: null, context_before: null, context_before_speaker: null, created_at: '',
}
const coverageItem = (user_id: number, username: string, coder_type: string, archived = false) =>
  ({ user_id, username, display_color: null, archived, coder_type })
const COVERAGE = {
  coders: [
    coverageItem(ALICE, 'Alice', 'human'), coverageItem(BOB, 'Bob', 'human'),
    coverageItem(MODEL, 'Model', 'ai'), coverageItem(ARCHIVED_MODEL, 'Old model', 'ai', true),
  ],
  count: 4,
}

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  const never = () => new Promise(() => {})
  return {
    ...actual,
    codesApi: { ...actual.codesApi, list: () => Promise.resolve({ codes: CODES, total: CODES.length }) },
    categoriesApi: { ...actual.categoriesApi, list: () => Promise.resolve({ categories: [] }) },
    conversationsApi: {
      ...actual.conversationsApi,
      list: () => Promise.resolve({
        conversations: [{ id: 5, name: 'Interview 1', segment_count: 1, coded_count: 1 }], total: 1,
      }),
    },
    documentsApi: { ...actual.documentsApi, list: () => Promise.resolve([]) },
    observationsApi: { ...actual.observationsApi, list: () => Promise.resolve([]) },
    segmentsApi: { ...actual.segmentsApi, list: (...a: unknown[]) => listSegments(...a) },
    materialsApi: { ...actual.materialsApi, list: () => Promise.resolve({ collections: [] }) },
    authApi: {
      ...actual.authApi,
      listCoders: () => Promise.resolve([
        { id: ALICE, username: 'Alice', display_color: null, archived: false, coder_type: 'human' },
        { id: BOB, username: 'Bob', display_color: null, archived: false, coder_type: 'human' },
        { id: MODEL, username: 'Model', display_color: null, archived: false, coder_type: 'ai' },
      ]),
    },
    excerptsApi: { ...actual.excerptsApi, listQuoted: (...a: unknown[]) => listQuoted(...a) },
    codeAnalysisApi: {
      ...actual.codeAnalysisApi,
      frequencies: () => Promise.resolve({
        frequencies: [{ code_id: 12, segment_count: 1, text_count: 0 }], total_coded_segments: 1, total_coded_texts: 0,
      }),
      textColumnsWithCoding: () => Promise.resolve([]),
      demographicFilters: () => Promise.resolve({ filters: [] }),
      consensusStatus: () => Promise.resolve({ exists: true, stale_count: 0 }),
      coderCoverage: (...a: unknown[]) => coderCoverage(...a),
      revealBlindMode: () => Promise.resolve(),
      machineAgreement: never,
      sourceFrequencies: never,
      demographicComparison: never,
      saturation: never,
    },
  }
})
vi.mock('@/layouts/ProjectLayout', () => ({
  useProjectLayout: () => ({ projectId: 1, openCodebook: vi.fn(), setBreadcrumbLabel: vi.fn() }),
}))
vi.mock('@/lib/auth-context', () => ({
  useAuth: () => ({ user: { id: ALICE, username: 'Alice' }, refreshAuth: vi.fn() }),
}))

import QualitativeAnalysisView from './QualitativeAnalysisView'

function renderPage(query: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <MemoryRouter initialEntries={[`/projects/1/analysis/qualitative?${query}`]}>
          <Routes>
            <Route path="/projects/:projectId/analysis/qualitative" element={<QualitativeAnalysisView />} />
          </Routes>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  )
}

class NoopResizeObserver { observe() {} unobserve() {} disconnect() {} }
let store: Record<string, string> = {}
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', NoopResizeObserver)
  store = {}   // nothing revealed: two people on the roster, so blind by default
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => (k in store ? store[k] : null),
      setItem: (k: string, v: string) => { store[k] = String(v) },
      removeItem: (k: string) => { delete store[k] },
      clear: () => { store = {} },
    },
  })
  vi.clearAllMocks()
  coderCoverage.mockResolvedValue(COVERAGE)
  listQuoted.mockResolvedValue({
    excerpts: [QUOTE], total_excerpts: 1, total_conversation_excerpts: 1,
    total_comment_excerpts: 0, total_document_excerpts: 0, total_observation_excerpts: 0,
  })
  listSegments.mockResolvedValue({
    coded_count: 1,
    segments: [{
      id: 101, text: 'T one', speaker_name: 'Ana', is_facilitator: false, sequence_order: 1,
      applied_codes: [10, 11, 12],
      applied_code_details: details([[10, ALICE], [11, BOB], [12, MODEL]]),
    }],
  })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const lastBoardParams = () =>
  listQuoted.mock.calls[listQuoted.mock.calls.length - 1]?.[1] as Record<string, unknown> | undefined
const BOARD_NOTICE = /each quote shows only your own codes/

describe('#1814 — the Quote Board while blind, by layer', () => {
  it('Machine: the project’s models (the archived one included), never the viewer — and no “only your own” notice', async () => {
    renderPage('tab=quoteboard&layer=machine')
    expect(await screen.findByText('1 quoted', {}, { timeout: 3000 })).toBeInTheDocument()
    await waitFor(() => expect(lastBoardParams()?.layer_scope).toBe('machine'))
    expect(lastBoardParams()?.coder_ids).toBe(`${MODEL},${ARCHIVED_MODEL}`)
    // Never once under the viewer's id (which empties the machine layer on the server).
    for (const call of listQuoted.mock.calls) {
      expect((call[1] as Record<string, unknown>).coder_ids).not.toBe(String(ALICE))
    }
    expect(screen.queryByText(BOARD_NOTICE)).not.toBeInTheDocument()
  })

  it('CONTROL — Coders: the viewer alone, and the notice says so', async () => {
    renderPage('tab=quoteboard')
    expect(await screen.findByText('1 quoted', {}, { timeout: 3000 })).toBeInTheDocument()
    await waitFor(() => expect(lastBoardParams()?.layer_scope).toBe('human'))
    expect(lastBoardParams()?.coder_ids).toBe(String(ALICE))
    expect(screen.getByText(BOARD_NOTICE)).toBeInTheDocument()
  })

  it('Machine with the project’s coverage FAILED: the read goes ahead, scoped to the viewer (fail closed, never stuck)', async () => {
    coderCoverage.mockRejectedValue(new Error('coverage failed'))
    renderPage('tab=quoteboard&layer=machine')
    await waitFor(() => expect(lastBoardParams()?.layer_scope).toBe('machine'), { timeout: 3000 })
    expect(lastBoardParams()?.coder_ids).toBe(String(ALICE))
  })

  it('Machine with the project’s coverage unanswered: no read, rather than one under the viewer', async () => {
    coderCoverage.mockImplementation(() => new Promise(() => {}))
    renderPage('tab=quoteboard&layer=machine')
    // The page drew (its tab bar), and the board asked nothing.
    expect(await screen.findByRole('tab', { name: /Quote Board/ }, { timeout: 3000 })).toBeInTheDocument()
    await new Promise(r => setTimeout(r, 300))
    expect(listQuoted).not.toHaveBeenCalled()
  })
})

/** A passage's row in the By Source reader (the code names also appear in the sidebar's list). */
const row = (text: string) => {
  const el = screen.getByText(text).closest('div.items-start')
  if (!(el instanceof HTMLElement)) throw new Error(`no row for ${text}`)
  return within(el)
}

describe('#1814 — By Source while blind, by layer', () => {
  const BY_SOURCE = 'tab=content&contentMode=by-source&contentSrc=c:5'

  it('Machine: the model’s chips, and no person’s — the viewer’s own included', async () => {
    renderPage(`${BY_SOURCE}&layer=machine`)
    await waitFor(() => {
      expect(row('T one').getByText('Model theme')).toBeInTheDocument()   // positive, same DOM
      expect(row('T one').queryByText('Alice theme')).toBeNull()
      expect(row('T one').queryByText('Bob theme')).toBeNull()
    })
  })

  it('Consensus: the viewer’s own (the payload holds no consensus rows) — never a colleague’s', async () => {
    renderPage(`${BY_SOURCE}&layer=consensus`)
    await waitFor(() => {
      expect(row('T one').getByText('Alice theme')).toBeInTheDocument()
      expect(row('T one').queryByText('Bob theme')).toBeNull()
      expect(row('T one').queryByText('Model theme')).toBeNull()
    })
  })
})
