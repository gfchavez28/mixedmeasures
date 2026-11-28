/**
 * #1758 (AL-1, AL-2) — the Quote Board's read carries the page's coding LAYER and its coder
 * FILTER.
 *
 * Driven in the 2026-11-22 controls round (P1): the board was identical under Coders and
 * Consensus, and unchanged under *Just me* — its request carried neither (`quoteFilterParams`
 * sent `coder_ids` only while blind, and no layer at all). The server half — what a quote's
 * codes are under each layer and scope — is `backend/tests/test_quote_board_layer_1758.py`.
 *
 * Fixture: two people (Alice, the viewer, and Bob) and a model, colleagues revealed, so the coder
 * filter is offered and what a request carries is the FILTER's scope; a consensus layer exists
 * and the project's coverage names the model, so all three layers are offered.
 * Harness: the #1537 filter-state test's.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, cleanup, waitFor, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'
import { TooltipProvider } from '@/components/ui/tooltip'

const listQuoted = vi.fn((..._a: unknown[]) => new Promise(() => {}))

const CODE = {
  id: 601, project_id: 1, numeric_id: 2, name: 'A', description: null, color: null,
  is_universal: false, is_active: true, created_at: '', updated_at: '',
  usage_count: 0, category_id: null, category_name: null, category_color: null, category_order: null,
}
/** #1758 AL-26 — a code no quote on the board carries. */
const CODE_UNUSED = { ...CODE, id: 602, numeric_id: 3, name: 'Unclear' }
/** One quote, carrying code A only. */
const QUOTE = {
  excerpt_id: 1, source_type: 'segment', segment_id: 11, dataset_value_id: null,
  text: 'A quoted turn', full_segment_text: 'A quoted turn', is_sub_segment: false,
  start_offset: null, end_offset: null, start_time: null, end_time: null,
  segment_start_time: null, segment_end_time: null, speaker_name: 'Ana', speaker_is_facilitator: false,
  participant_id: null, participant_name: null, source_name: 'Interview 1', sequence_order: 0,
  conversation_id: 5, conversation_date: null, conversation_sort_key: 5,
  document_id: null, document_name: null, observation_id: null, observation_name: null,
  dataset_id: null, dataset_name: null, column_id: null, column_name: null,
  applied_code_ids: [601], applied_code_details: [{ code_id: 601, user_id: 1 }],
  applied_codes: [{ id: 601, name: 'A', color: null, category_id: null, category_name: null, category_color: null }],
  excerpt_note: null, context_before: null, context_before_speaker: null, created_at: '',
}
const ALICE = { id: 1, username: 'Alice', display_color: null, archived: false, coder_type: 'human' }
const BOB = { id: 2, username: 'Bob', display_color: null, archived: false, coder_type: 'human' }
const MODEL = { id: 3, username: 'Model', display_color: null, archived: false, coder_type: 'ai' }

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  const never = () => new Promise(() => {})
  return {
    ...actual,
    codesApi: { ...actual.codesApi, list: () => Promise.resolve({ codes: [CODE, CODE_UNUSED], total: 2 }) },
    categoriesApi: { ...actual.categoriesApi, list: () => Promise.resolve({ categories: [] }) },
    conversationsApi: { ...actual.conversationsApi, list: () => Promise.resolve({ conversations: [], total: 0 }) },
    documentsApi: { ...actual.documentsApi, list: () => Promise.resolve([]) },
    observationsApi: { ...actual.observationsApi, list: () => Promise.resolve([]) },
    materialsApi: { ...actual.materialsApi, list: () => Promise.resolve({ collections: [] }) },
    authApi: { ...actual.authApi, listCoders: () => Promise.resolve([ALICE, BOB, MODEL]) },
    excerptsApi: { ...actual.excerptsApi, listQuoted: (...a: unknown[]) => listQuoted(...a) },
    codeAnalysisApi: {
      ...actual.codeAnalysisApi,
      // One coded passage: the page draws a tab's body only when something is coded (`hasCoding`).
      frequencies: () => Promise.resolve({
        frequencies: [{ code_id: 601, segment_count: 1, text_count: 0 }], total_coded_segments: 1, total_coded_texts: 0,
      }),
      textColumnsWithCoding: () => Promise.resolve([]),
      demographicFilters: () => Promise.resolve({ filters: [] }),
      consensusStatus: () => Promise.resolve(CONSENSUS_STATUS),
      coderCoverage: () => Promise.resolve(COVERAGE),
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
  useAuth: () => ({ user: { id: 1, username: 'Alice' }, refreshAuth: vi.fn() }),
}))

import QualitativeAnalysisView from './QualitativeAnalysisView'

const CONSENSUS_STATUS = { exists: true, stale_count: 0 }
const COVERAGE = {
  coders: [
    { user_id: 1, username: 'Alice', display_color: null, archived: false, coder_type: 'human' },
    { user_id: 2, username: 'Bob', display_color: null, archived: false, coder_type: 'human' },
    { user_id: 3, username: 'Model', display_color: null, archived: false, coder_type: 'ai' },
  ],
  count: 3,
}

function renderBoard(query = '') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  // ⚠️ Nothing is seeded: the consensus status and the coverage the layer picker rests on answer
  // AFTER the first frame, as on the running app. Until #1791 the page reset a saved layer to
  // Coders before they answered, so this file pre-seeded both to work around it; it no longer
  // does, and every non-default case here would read as the default if the reset came back.
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <MemoryRouter initialEntries={[`/projects/1/analysis/qualitative?tab=quoteboard${query}`]}>
          <Routes>
            <Route path="/projects/:projectId/analysis/qualitative" element={<QualitativeAnalysisView />} />
          </Routes>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  )
}

/** The params of the board's latest read, once the page has settled on its scope. */
async function boardParams(expectLayer: string): Promise<Record<string, unknown>> {
  const last = () => listQuoted.mock.calls[listQuoted.mock.calls.length - 1]
  await waitFor(() => {
    expect((last()?.[1] as Record<string, unknown> | undefined)?.layer_scope).toBe(expectLayer)
  })
  return last()[1] as Record<string, unknown>
}

class NoopResizeObserver { observe() {} unobserve() {} disconnect() {} }

let store: Record<string, string> = {}
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', NoopResizeObserver)
  // Colleagues REVEALED (`useBlindMode`'s per-(project, coder) override), so the scope a request
  // carries is the coder FILTER's — never blind mode's, which would also send the viewer alone.
  store = { 'mm-blind-revealed-1-1': '1' }
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => (k in store ? store[k] : null),
      setItem: (k: string, v: string) => { store[k] = String(v) },
      removeItem: (k: string) => { delete store[k] },
      clear: () => {},
    },
  })
  listQuoted.mockClear()
})
afterEach(() => { cleanup() })

describe('#1758 — the Quote Board reads the page’s layer and coder filter', () => {
  it('asks for people’s coding by default, every coder', async () => {
    renderBoard()
    const params = await boardParams('human')
    expect(params.coder_ids).toBeUndefined()
  })

  it('sends the coder filter when one is set (AL-2) — not only while blind', async () => {
    // A COLLEAGUE, so the filter cannot be mistaken for blind mode's viewer-alone scope.
    renderBoard('&coders=2')
    const params = await boardParams('human')
    expect(params.coder_ids).toBe('2')
  })

  it('sends the consensus layer (AL-1), with no coder scope — moot on one synthetic coder', async () => {
    renderBoard('&layer=consensus&coders=1')
    const params = await boardParams('consensus')
    expect(params.coder_ids).toBeUndefined()
  })

  it('sends the machine layer (AL-1), and the coder filter within it', async () => {
    renderBoard('&layer=machine&coders=3')
    const params = await boardParams('machine')
    expect(params.coder_ids).toBe('3')
  })
})

describe('#1758 (review) — blind, the board’s notice speaks only where the chips are the viewer’s', () => {
  const NOTICE = /each quote shows only your own codes/
  const resolveBoard = () => listQuoted.mockImplementation(() => Promise.resolve({
    excerpts: [QUOTE], total_excerpts: 1, total_conversation_excerpts: 1,
    total_comment_excerpts: 0, total_document_excerpts: 0, total_observation_excerpts: 0,
  }))

  it('blind on the Coders layer: the board is the viewer’s own coding, and says so', async () => {
    delete store['mm-blind-revealed-1-1']   // two people on the roster: blind by default
    resolveBoard()
    renderBoard()
    // The board's own count: the Hide list lists every code before the board answers, so a
    // code checkbox would not prove the board drew.
    expect(await screen.findByText('1 quoted', {}, { timeout: 3000 })).toBeInTheDocument()
    expect(screen.getByText(NOTICE)).toBeInTheDocument()
    expect((listQuoted.mock.calls[listQuoted.mock.calls.length - 1][1] as Record<string, unknown>).coder_ids).toBe('1')
  })

  it('blind on Consensus: the consensus layer, not the viewer’s own — no such notice', async () => {
    delete store['mm-blind-revealed-1-1']
    resolveBoard()
    renderBoard('&layer=consensus')
    expect(await screen.findByText('1 quoted', {}, { timeout: 3000 })).toBeInTheDocument()   // the board drew
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument()
  })
})

describe('#1758 (review) — the board offers coding only where the viewer’s own coding is on it', () => {
  const resolveBoard = () => listQuoted.mockImplementation(() => Promise.resolve({
    excerpts: [QUOTE], total_excerpts: 1, total_conversation_excerpts: 1,
    total_comment_excerpts: 0, total_document_excerpts: 0, total_observation_excerpts: 0,
  }))
  const drawn = async () => expect(await screen.findByText('1 quoted', {}, { timeout: 3000 })).toBeInTheDocument()

  it('Coders, every coder: a card offers Add code (positive control)', async () => {
    resolveBoard()
    renderBoard()
    await drawn()
    expect(screen.getByRole('button', { name: 'Add code' })).toBeInTheDocument()
  })

  it('Coders, a filter to a colleague: read-only — the viewer’s own codes are not on it', async () => {
    resolveBoard()
    renderBoard('&coders=2')
    await drawn()
    expect(screen.queryByRole('button', { name: 'Add code' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'A' })).toBeInTheDocument()   // the chip still draws, read-only
  })

  it('Consensus: read-only — an added code is the viewer’s, and would not show here', async () => {
    resolveBoard()
    renderBoard('&layer=consensus')
    await drawn()
    expect(screen.queryByRole('button', { name: 'Add code' })).not.toBeInTheDocument()
  })
})

describe('#1758 (AL-26) — Hide from Board lists the codes a quote on the board carries', () => {
  it('lists A, carried by the one quote, and not Unclear, which no quote carries', async () => {
    listQuoted.mockImplementation(() => Promise.resolve({
      excerpts: [QUOTE], total_excerpts: 1, total_conversation_excerpts: 1,
      total_comment_excerpts: 0, total_document_excerpts: 0, total_observation_excerpts: 0,
    }))
    renderBoard()
    expect(await screen.findByRole('checkbox', { name: 'A' })).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: 'Unclear' })).not.toBeInTheDocument()
  })
})
