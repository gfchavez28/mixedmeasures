/**
 * #2053 — *New speaker…* in a turn's list of speakers.
 *
 * The list offered only speakers the project already had. Real Radix list and dialogs: the
 * dialog must open only once the list has closed (#1994), though closing it ends the edit and
 * unmounts the list's own trigger.
 *
 * Harness mirrors `CodingWorkbench.text-edit.test.tsx`.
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
import type { CreatedSpeaker } from '@/lib/api/speakers'

const listSegments = vi.fn()
const listSpeakers = vi.fn()
const createSpeaker = vi.fn()
const updateSegment = vi.fn()
const toastSuccess = vi.fn()

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {
    success: (...a: unknown[]) => toastSuccess(...a), error: vi.fn(), info: vi.fn(), warning: vi.fn(),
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
      updateSegment: (...a: unknown[]) => updateSegment(...a),
    },
    codesApi: { ...actual.codesApi, list: async () => ({ codes: [], total: 0 }) },
    categoriesApi: { ...actual.categoriesApi, list: async () => ({ categories: [] }) },
    notesApi: { ...actual.notesApi, listForConversation: async () => [] },
    speakersApi: {
      ...actual.speakersApi,
      list: (...a: unknown[]) => listSpeakers(...a),
      create: (...a: unknown[]) => createSpeaker(...a),
    },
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

const segment = (id: number, order: number): Segment => ({
  id, conversation_id: 9, speaker_id: 1, speaker_name: 'Speaker 1', is_facilitator: false,
  speaker_color_index: 0, speaker_color: null, sequence_order: order,
  start_time: null, end_time: null, text: `Turn ${id}.`, group_id: null, excerpts: [],
  applied_codes: [], applied_code_details: [], attached_notes: [],
  is_merged: false, is_split: false, created_at: '2026-09-02T00:00:00+00:00',
})

const SPEAKER_1 = { id: 1, name: 'Speaker 1', is_facilitator: false, color_index: 0, color: null, participant: null }
const NOOR: CreatedSpeaker = {
  id: 7, name: 'Noor', is_facilitator: false, color_index: 1, color: null,
  participant: { id: 70, identifier: 'Noor', display_name: 'Noor' },
  participant_id: 70, participant_created: true,
}

const refusal = (detail: unknown) => ({ status: 409, response: { status: 409, data: { detail } } })
const WITHDRAWN = refusal({ error: 'withdrawn_identifier', message: 'A withdrawal remembers that name.' })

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

/** Press the second turn's speaker name, then *New speaker…* in the list it opens. */
async function openDialog() {
  const names = await screen.findAllByTitle('Speaker 1 (click to change)')
  fireEvent.click(names[1])
  fireEvent.click(await screen.findByRole('option', { name: 'New speaker…' }))
  return screen.findByRole('dialog', { name: 'New speaker' })
}

async function add(name: string, { facilitator = false } = {}) {
  const dialog = await openDialog()
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'Name or ID' }), { target: { value: name } })
  if (facilitator) fireEvent.click(within(dialog).getByRole('checkbox', { name: /^Facilitator/ }))
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add speaker' }))
  return dialog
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
  // Radix's list asks these of the browser; jsdom has neither.
  Element.prototype.scrollIntoView = vi.fn()
  Element.prototype.hasPointerCapture = vi.fn(() => false)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.clearAllMocks()
  listSegments.mockResolvedValue({
    segments: [segment(51, 0), segment(52, 1)],
    total: 2, coded_count: 0, participant_total: 2, participant_coded: 0,
  })
  listSpeakers.mockResolvedValue([SPEAKER_1])
  createSpeaker.mockResolvedValue(NOOR)
  updateSegment.mockResolvedValue({ ...segment(52, 1), speaker_id: 7, speaker_name: 'Noor' })
})

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('#2053 — New speaker… on a turn', () => {
  it('is offered when the project has no speaker to choose', async () => {
    listSpeakers.mockResolvedValue([])
    renderWorkbench()
    expect(await openDialog()).toBeInTheDocument()
  })

  it('opens the dialog after the list closes, with the cursor in the field', async () => {
    renderWorkbench()
    const dialog = await openDialog()
    expect(screen.queryByRole('option')).not.toBeInTheDocument()
    expect(within(dialog).getByRole('textbox', { name: 'Name or ID' })).toHaveFocus()
  })

  it('closing it puts focus on the turns, where the arrow keys go on', async () => {
    renderWorkbench()
    const dialog = await openDialog()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByRole('listbox', { name: 'Transcript segments' })).toHaveFocus())
    expect(createSpeaker).not.toHaveBeenCalled()
  })

  it('makes the speaker, gives THIS turn to them, and says who they are', async () => {
    renderWorkbench()
    await add('  Noor ')
    await waitFor(() => expect(updateSegment).toHaveBeenCalledWith(9, 52, { speaker_id: 7 }))
    expect(createSpeaker).toHaveBeenCalledTimes(1)
    expect(createSpeaker).toHaveBeenCalledWith(1, { name: 'Noor', is_facilitator: false })
    expect(toastSuccess).toHaveBeenCalledWith('Added Noor as a new participant.')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    // The list is asked again, or the new speaker is in no other turn's list.
    await waitFor(() => expect(listSpeakers.mock.calls.length).toBeGreaterThan(1))
  })

  it('undo gives the turn back to its first speaker', async () => {
    renderWorkbench()
    await add('Noor')
    await waitFor(() => expect(updateSegment).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Undo' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(updateSegment).toHaveBeenLastCalledWith(9, 52, { speaker_id: 1 }))
  })

  it('sends the facilitator mark', async () => {
    createSpeaker.mockResolvedValue({ ...NOOR, name: 'Dr Lee', is_facilitator: true, participant_id: null, participant_created: false })
    renderWorkbench()
    await add('Dr Lee', { facilitator: true })
    await waitFor(() => expect(createSpeaker).toHaveBeenCalledWith(1, { name: 'Dr Lee', is_facilitator: true }))
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('Added Dr Lee as a facilitator.'))
  })

  it('a refusal is said in the dialog, which keeps what was typed; the turn is untouched', async () => {
    createSpeaker.mockRejectedValue(refusal('“Speaker 1” is already a speaker in this project.'))
    renderWorkbench()
    const dialog = await add('Speaker 1')
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('already a speaker')
    const field = within(dialog).getByRole('textbox', { name: 'Name or ID' })
    expect(field).toHaveValue('Speaker 1')
    expect(field).toHaveAccessibleDescription(/already a speaker/)
    expect(updateSegment).not.toHaveBeenCalled()
  })

  it('a name from a withdrawal is asked about; only a yes sends it again', async () => {
    createSpeaker.mockRejectedValueOnce(WITHDRAWN)
    renderWorkbench()
    await add('Maria')
    const ask = await screen.findByRole('alertdialog', { name: 'Use a name from a withdrawal?' })
    expect(ask).toHaveAccessibleDescription('A withdrawal remembers that name.')
    expect(createSpeaker).toHaveBeenCalledTimes(1)
    fireEvent.click(within(ask).getByRole('button', { name: 'Add anyway' }))
    await waitFor(() => expect(createSpeaker).toHaveBeenLastCalledWith(
      1, { name: 'Maria', is_facilitator: false, confirm_withdrawn: true }))
    await waitFor(() => expect(updateSegment).toHaveBeenCalledWith(9, 52, { speaker_id: 7 }))
  })

  it('a no leaves the dialog as it was, and nothing is written', async () => {
    createSpeaker.mockRejectedValueOnce(WITHDRAWN)
    renderWorkbench()
    await add('Maria')
    const ask = await screen.findByRole('alertdialog')
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
    expect(screen.getByRole('textbox', { name: 'Name or ID' })).toHaveValue('Maria')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(createSpeaker).toHaveBeenCalledTimes(1)
    expect(updateSegment).not.toHaveBeenCalled()
  })

  it('choosing a speaker from the list still takes one press', async () => {
    listSpeakers.mockResolvedValue([SPEAKER_1, { ...SPEAKER_1, id: 2, name: 'Sam' }])
    renderWorkbench()
    fireEvent.click((await screen.findAllByTitle('Speaker 1 (click to change)'))[1])
    fireEvent.click(await screen.findByRole('option', { name: 'Sam' }))
    await waitFor(() => expect(updateSegment).toHaveBeenCalledWith(9, 52, { speaker_id: 2 }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
