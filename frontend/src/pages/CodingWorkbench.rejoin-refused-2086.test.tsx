// @vitest-environment jsdom
/**
 * #2086 — a refused *Rejoin* on the transcript page is said.
 *
 * The engine refuses while another part of the split has been merged or split again, and its
 * sentence says what to undo first. *Rejoin* is the one act on this page that is off the undo
 * stack, so `useHistory` does not report it: the refusal was an unhandled rejection and the
 * dialog simply closed. Document Coding sends its *Rejoin* through the stack.
 *
 * Harness mirrors `CodingWorkbench.new-speaker-2053.test.tsx`.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'
import { VirtuosoMockContext } from 'react-virtuoso'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ThemeProvider } from '@/lib/theme-context'
import type { Conversation, Segment } from '@/lib/api'

const listSegments = vi.fn()
const unsplit = vi.fn()
const toastError = vi.fn()

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {
    success: vi.fn(), error: (...a: unknown[]) => toastError(...a), info: vi.fn(), warning: vi.fn(),
  }),
}))

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  return {
    ...actual,
    conversationsApi: {
      ...actual.conversationsApi,
      get: async () => CONVERSATION,
      list: async () => [CONVERSATION],
    },
    segmentsApi: {
      ...actual.segmentsApi,
      list: (...a: unknown[]) => listSegments(...a),
      unsplit: (...a: unknown[]) => unsplit(...a),
    },
    codesApi: { ...actual.codesApi, list: async () => ({ codes: [], total: 0 }) },
    categoriesApi: { ...actual.categoriesApi, list: async () => ({ categories: [] }) },
    notesApi: { ...actual.notesApi, listForConversation: async () => [] },
    speakersApi: { ...actual.speakersApi, list: async () => [] },
    projectsApi: { ...actual.projectsApi, get: async () => ({ id: 1, name: 'Study', description: null }) },
    authApi: {
      ...actual.authApi,
      listCoders: async () => [{ id: 1, username: 'Alice', display_color: null, archived: false }],
    },
    excerptsApi: { ...actual.excerptsApi, list: async () => ({ excerpts: [], total: 0 }) },
    codeAnalysisApi: { ...actual.codeAnalysisApi, coderCoverage: async () => ({ coders: [], count: 0 }) },
    codeSetsApi: { ...actual.codeSetsApi, list: async () => ({ sets: [] }) },
  }
})

vi.mock('@/layouts/ProjectLayout', () => ({
  useProjectLayout: () => ({ projectId: 1, setBreadcrumbLabel: vi.fn(), openCodebook: vi.fn() }),
}))
vi.mock('@/lib/auth-context', () => ({
  useAuth: () => ({ user: { id: 1, username: 'Alice' }, refreshAuth: vi.fn() }),
}))
vi.mock('@/components/VideoPane', () => ({ default: () => null }))

import CodingWorkbench from './CodingWorkbench'

const CONVERSATION: Conversation = {
  id: 9, project_id: 1, name: 'Interview 9', subject_id: null, conversation_date: null,
  status: 'in_progress',
  created_at: '2026-09-02T00:00:00+00:00', updated_at: '2026-09-02T00:00:00+00:00',
  segment_count: 2, coded_segment_count: 0, speaker_count: 1, code_count: 0,
  media_filename: null, media_format: null, media_type: null, media_duration_seconds: null,
  media_offset_seconds: 0, media_is_vbr: null, has_media: false, media_size_bytes: null,
  media_version: null,
}

const segment = (id: number, order: number, split: boolean): Segment => ({
  id, conversation_id: 9, speaker_id: 1, speaker_name: 'Speaker 1', is_facilitator: false,
  speaker_color_index: 0, speaker_color: null, sequence_order: order,
  start_time: null, end_time: null, text: `Turn ${id}.`, group_id: null, excerpts: [],
  applied_codes: [], applied_code_details: [], attached_notes: [],
  is_merged: false, is_split: split, created_at: '2026-09-02T00:00:00+00:00',
})

const REFUSAL = 'Another part of this split has since been merged or split again. Undo that later change first.'

function renderWorkbench() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <ThemeProvider>
        <TooltipProvider>
          <MemoryRouter initialEntries={['/projects/1/conversations/9']}>
            <VirtuosoMockContext.Provider value={{ viewportHeight: 1000, itemHeight: 48 }}>
              <Routes>
                <Route path="/projects/:projectId/conversations/:conversationId" element={<CodingWorkbench />} />
              </Routes>
            </VirtuosoMockContext.Provider>
          </MemoryRouter>
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  )
}

/** Right-click the split part, choose *Rejoin*, and confirm. */
async function rejoin() {
  const rows = await screen.findAllByRole('option')
  fireEvent.contextMenu(rows[0])
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Rejoin' }))
  const dialog = await screen.findByRole('alertdialog', { name: 'Rejoin Segment' })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Rejoin' }))
  await waitFor(() => expect(unsplit).toHaveBeenCalledWith(9, 51))
}

beforeEach(() => {
  const store: Record<string, string> = {}
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => (k in store ? store[k] : null),
      setItem: (k: string, v: string) => { store[k] = String(v) },
      removeItem: (k: string) => { delete store[k] },
      clear: () => { for (const k of Object.keys(store)) delete store[k] },
    },
  })
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      matches: false, media: query, onchange: null,
      addEventListener: () => {}, removeEventListener: () => {},
      addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    }),
  })
  Element.prototype.scrollIntoView = vi.fn()
  Element.prototype.hasPointerCapture = vi.fn(() => false)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.clearAllMocks()
  listSegments.mockResolvedValue({
    segments: [segment(51, 0, true), segment(52, 1, false)],
    total: 2, coded_count: 0, participant_total: 2, participant_coded: 0,
  })
})

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('#2086 — Rejoin on the transcript page', () => {
  it("says the engine's reason when it is refused, and does not re-read the transcript", async () => {
    unsplit.mockRejectedValue({ status: 409, response: { status: 409, data: { detail: REFUSAL } } })
    renderWorkbench()
    await rejoin()
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(REFUSAL))
    expect(listSegments).toHaveBeenCalledTimes(1)
  })

  it('says nothing of the kind when it works, and re-reads the transcript', async () => {
    unsplit.mockResolvedValue({ restored_segment: segment(50, 0, false), deleted_count: 2 })
    renderWorkbench()
    await rejoin()
    await waitFor(() => expect(listSegments.mock.calls.length).toBeGreaterThan(1))
    expect(toastError).not.toHaveBeenCalled()
  })
})
