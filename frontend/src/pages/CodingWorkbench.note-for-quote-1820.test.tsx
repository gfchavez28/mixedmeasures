/**
 * #1820 — *Add Note to Quoted Segment* reaches the Notes panel however it was laid out.
 *
 * Measured 2026-11-26f (install B): with the Notes panel COLLAPSED — its default — the menu item
 * opened the panel with no *"Add a note to this excerpt?"* banner, and the note typed next was
 * saved with neither quote nor passage; with the panel already open the same steps worked. A
 * collapsed `CollapsiblePanel` does not mount its children, and the item made a ref call into the
 * panel in the same pass that opened it. The request now travels as STATE the panel reads when it
 * mounts — and it opens the whole right column too (#39), which unmounts the panel the same way.
 *
 * Harness: `CodingWorkbench.test.tsx`'s (the page rendered for real, the API mocked).
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'
import { VirtuosoMockContext } from 'react-virtuoso'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ThemeProvider } from '@/lib/theme-context'
import type { Conversation, Segment } from '@/lib/api'

const h = vi.hoisted(() => ({
  getConversation: vi.fn(),
  listConversations: vi.fn(),
  listSegments: vi.fn(),
  listCodes: vi.fn(),
  listCategories: vi.fn(),
  listNotes: vi.fn(),
  createNote: vi.fn(),
  listSpeakers: vi.fn(),
  getProject: vi.fn(),
  listCoders: vi.fn(),
  listExcerpts: vi.fn(),
  coderCoverage: vi.fn(),
  listCodeSets: vi.fn(),
}))

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  return {
    ...actual,
    conversationsApi: { ...actual.conversationsApi, get: h.getConversation, list: h.listConversations },
    segmentsApi: { ...actual.segmentsApi, list: h.listSegments },
    codesApi: { ...actual.codesApi, list: h.listCodes },
    categoriesApi: { ...actual.categoriesApi, list: h.listCategories },
    notesApi: { ...actual.notesApi, listForConversation: h.listNotes, create: h.createNote },
    speakersApi: { ...actual.speakersApi, list: h.listSpeakers },
    projectsApi: { ...actual.projectsApi, get: h.getProject },
    authApi: { ...actual.authApi, listCoders: h.listCoders },
    excerptsApi: { ...actual.excerptsApi, list: h.listExcerpts },
    codeAnalysisApi: { ...actual.codeAnalysisApi, coderCoverage: h.coderCoverage },
    codeSetsApi: { ...actual.codeSetsApi, list: h.listCodeSets },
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

const segment = (id: number, order: number, text: string, extra: Partial<Segment> = {}): Segment => ({
  id, conversation_id: 9, speaker_id: 1, speaker_name: 'P1', is_facilitator: false,
  speaker_color_index: 0, speaker_color: null, sequence_order: order,
  start_time: null, end_time: null, text, group_id: null, excerpts: [],
  applied_codes: [], applied_code_details: [], attached_notes: [],
  is_merged: false, is_split: false, created_at: '2026-09-02T00:00:00+00:00',
  ...extra,
})

// Turn 51 is QUOTED whole (quote 300), with no note yet — the menu offers the item.
const SEGMENTS = [
  segment(51, 0, 'The first turn of the interview.', {
    excerpts: [{ id: 300, start_offset: null, end_offset: null, has_note: false, note_id: null, note_preview: null }],
  }),
  segment(52, 1, 'The second turn.'),
]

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

let store: Record<string, string> = {}

beforeEach(() => {
  store = {}
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => (k in store ? store[k] : null),
      setItem: (k: string, v: string) => { store[k] = String(v) },
      removeItem: (k: string) => { delete store[k] },
      clear: () => { store = {} },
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
  vi.clearAllMocks()
  h.getConversation.mockResolvedValue(CONVERSATION)
  h.listConversations.mockResolvedValue([CONVERSATION])
  h.listSegments.mockResolvedValue({ segments: SEGMENTS, total: 2, coded_count: 0, participant_total: 2, participant_coded: 0 })
  h.listCodes.mockResolvedValue({ codes: [], total: 0 })
  h.listCategories.mockResolvedValue({ categories: [] })
  h.listNotes.mockResolvedValue({ notes: [], total: 0 })
  h.createNote.mockResolvedValue({ id: 77, content: 'Why it matters', segment_id: 51, excerpt_id: 300 })
  h.listSpeakers.mockResolvedValue([])
  h.getProject.mockResolvedValue({ id: 1, name: 'Study', description: null })
  h.listCoders.mockResolvedValue([{ id: 1, username: 'Alice', display_color: null, archived: false }])
  h.listExcerpts.mockResolvedValue({ excerpts: [], total: 0 })
  h.coderCoverage.mockResolvedValue({ coders: [], count: 0 })
  h.listCodeSets.mockResolvedValue({ sets: [] })
})

afterEach(cleanup)

const BANNER = 'Add a note to this excerpt?'

async function addNoteToTheQuote() {
  const rows = await screen.findAllByRole('option')
  fireEvent.contextMenu(rows[0])
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Add Note to Quoted Segment' }))
}

async function writeTheNote() {
  const input = await screen.findByRole('textbox', { name: 'Search or add note' })
  fireEvent.change(input, { target: { value: 'Why it matters' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(h.createNote).toHaveBeenCalledTimes(1))
  return h.createNote.mock.calls[0]
}

const notesToggle = (expanded: boolean) =>
  screen.getByRole('button', { name: 'Notes', expanded })

describe('#1820 — a note for a quote keeps its quote, whatever the panel layout', () => {
  it('🔴 Notes panel COLLAPSED (its default): the item opens it, asks, and the note is saved with its quote and passage', async () => {
    renderWorkbench()
    await screen.findAllByRole('option')
    expect(notesToggle(false)).toBeInTheDocument()
    await addNoteToTheQuote()
    expect(await screen.findByText(BANNER)).toBeInTheDocument()
    expect(notesToggle(true)).toBeInTheDocument()
    expect(await writeTheNote()).toEqual([9, { content: 'Why it matters', excerpt_id: 300, segment_id: 51 }])
  })

  it('CONTROL: with the Notes panel already open, the same steps save it the same way', async () => {
    renderWorkbench()
    await screen.findAllByRole('option')
    fireEvent.click(notesToggle(false))
    await screen.findByRole('textbox', { name: 'Search or add note' })
    await addNoteToTheQuote()
    expect(await screen.findByText(BANNER)).toBeInTheDocument()
    expect(await writeTheNote()).toEqual([9, { content: 'Why it matters', excerpt_id: 300, segment_id: 51 }])
  })

  it('🔴 the whole right column FOLDED (#39): the item opens the column and the panel, and asks', async () => {
    store['mm-right-column-collapsed-conversation'] = '1'
    renderWorkbench()
    await screen.findAllByRole('option')
    expect(screen.getByRole('button', { name: 'Expand panels' })).toBeInTheDocument()
    await addNoteToTheQuote()
    expect(await screen.findByText(BANNER)).toBeInTheDocument()
    expect(await writeTheNote()).toEqual([9, { content: 'Why it matters', excerpt_id: 300, segment_id: 51 }])
  })

  it('the request is taken ONCE: closing and reopening the panel after dismissing it does not ask again', async () => {
    renderWorkbench()
    await screen.findAllByRole('option')
    await addNoteToTheQuote()
    expect(await screen.findByText(BANNER)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss excerpt prompt' }))
    fireEvent.click(notesToggle(true))
    fireEvent.click(notesToggle(false))
    await screen.findByRole('textbox', { name: 'Search or add note' })
    expect(screen.queryByText(BANNER)).toBeNull()
  })
})
