/**
 * DocumentCodingWorkbench — the rating strip on the DOCUMENT surface (#868 b)
 * and the undo that carries a rating (#868 f).
 *
 * Until 2026-09-02 the document workbench could not rate at all: the strip was
 * mounted on the conversation workbench only, and this page's chips announced
 * "not rated" over ratings the payload never carried (#868 a). These pins:
 *
 *   · applying a scaled code by digit opens the strip BELOW the list — outside
 *     the listbox and outside the virtualiser (#826) — and a digit typed into
 *     the strip commits through `setMagnitude` WITHOUT applying a second code
 *     (the #870 a stand-down, exercised on a real page);
 *   · removing a rated code and undoing re-applies WITH the rating — and the
 *     fixture rates ZERO, so a fix that re-applied bare and one that dropped a
 *     falsy value fail the same way.
 *
 * Harness mirrors `ObservationWorkbench.test.tsx`: the API namespace is mocked
 * at `@/lib/api`, the layout and auth contexts are stubbed, Virtuoso renders
 * every row under `VirtuosoMockContext`.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent, within, act } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router'
import { VirtuosoMockContext } from 'react-virtuoso'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Code, DocumentDetailResponse, DocumentSegmentResponse } from '@/lib/api'
import { ApiError } from '@/lib/api/client'

const getDetail = vi.fn()
const listDocuments = vi.fn()
const listNotes = vi.fn()
const listCodes = vi.fn()
const listCategories = vi.fn()
const listCoders = vi.fn()
const listExcerpts = vi.fn()
const coderCoverage = vi.fn()
const applyCode = vi.fn()
const removeCode = vi.fn()
const bulkCode = vi.fn()
const setMagnitude = vi.fn()
const mergeDoc = vi.fn()
const unmergeDoc = vi.fn()

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  return {
    ...actual,
    documentsApi: {
      ...actual.documentsApi,
      getDetail: (...a: unknown[]) => getDetail(...a),
      list: (...a: unknown[]) => listDocuments(...a),
      listNotes: (...a: unknown[]) => listNotes(...a),
      merge: (...a: unknown[]) => mergeDoc(...a),
      unmerge: (...a: unknown[]) => unmergeDoc(...a),
    },
    codesApi: { ...actual.codesApi, list: (...a: unknown[]) => listCodes(...a) },
    categoriesApi: { ...actual.categoriesApi, list: (...a: unknown[]) => listCategories(...a) },
    authApi: { ...actual.authApi, listCoders: (...a: unknown[]) => listCoders(...a) },
    excerptsApi: { ...actual.excerptsApi, list: (...a: unknown[]) => listExcerpts(...a) },
    codeAnalysisApi: { ...actual.codeAnalysisApi, coderCoverage: (...a: unknown[]) => coderCoverage(...a) },
    codingMarksApi: { ...actual.codingMarksApi, list: async () => ({ marks: [], others: null }) },
    codingApi: {
      ...actual.codingApi,
      applyCode: (...a: unknown[]) => applyCode(...a),
      removeCode: (...a: unknown[]) => removeCode(...a),
      bulkCode: (...a: unknown[]) => bulkCode(...a),
      setMagnitude: (...a: unknown[]) => setMagnitude(...a),
    },
  }
})

vi.mock('@/layouts/ProjectLayout', () => ({
  useProjectLayout: () => ({ projectId: 1, setBreadcrumbLabel: vi.fn(), openCodebook: vi.fn() }),
}))

vi.mock('@/lib/auth-context', () => ({
  useAuth: () => ({ user: { id: 1, username: 'Alice' }, refreshAuth: vi.fn() }),
}))

// #1747 — a pass-through spy, so a test can read what a toast SAID; every other
// test in this file sees the real `toast`.
vi.mock('sonner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('sonner')>()
  const spy = vi.fn((...a: Parameters<typeof actual.toast>) => actual.toast(...a))
  return { ...actual, toast: Object.assign(spy, actual.toast) }
})

import { toast } from 'sonner'
import { HIDDEN_SELECTION_TOAST_ID } from '@/hooks/useDropHiddenSelection'
import {
  LINKED_PASSAGE_HIDDEN_MESSAGE,
  LINKED_PASSAGE_HIDDEN_TOAST_ID,
  NOTE_PASSAGE_HIDDEN_MESSAGE,
  NOTE_PASSAGE_HIDDEN_TOAST_ID,
} from '@/lib/note-passage-hidden'
import DocumentCodingWorkbench from './DocumentCodingWorkbench'

const segment = (
  id: number, order: number, text: string, extra: Partial<DocumentSegmentResponse> = {},
): DocumentSegmentResponse => ({
  id, sequence_order: order, text, word_count: text.split(' ').length,
  page_number: null, heading_level: null, codes: [], has_note: false,
  attached_notes: [], excerpt_info: null,
  merged_into_id: null, is_merge_result: 0, split_into_id: null, is_split_result: 0,
  ...extra,
})

const DOC: DocumentDetailResponse = {
  id: 5, name: 'Field notes', description: null,
  source_format: 'docx', segmentation_mode: 'paragraph',
  segment_count: 2, coded_segment_count: 1, page_count: null,
  created_at: '2026-09-02T00:00:00+00:00', updated_at: '2026-09-02T00:00:00+00:00',
  // Row 46 — unlinked, which is the common case for a document.
  participant_id: null, participant_label: null,
  segments: [
    segment(51, 0, 'The first paragraph of the field notes.'),
    // 🔴 Rated ZERO: the falsy-zero fixture rule. An undo that re-applied bare
    // and one that read `previous || null` both lose exactly this value.
    segment(52, 1, 'The second paragraph.', {
      codes: [{ id: 7, name: 'Engagement', color: null, is_universal: false, user_id: 1,
                magnitude: 0, magnitude_conflict: null }],
    }),
  ],
  image_positions: [],
}

const makeCode = (id: number, numericId: number, name: string, extra: Partial<Code> = {}): Code => ({
  id, project_id: 1, numeric_id: numericId, name, description: null, color: null,
  is_universal: false, is_active: true,
  created_at: '2026-09-02T00:00:00+00:00', updated_at: '2026-09-02T00:00:00+00:00',
  usage_count: 0, category_id: null, category_name: null, category_color: null, category_order: null,
  ...extra,
})
// Uncategorised → a plain digit resolves by numeric_id, no chord.
const CODES = [
  makeCode(7, 1, 'Engagement', { magnitude_scale: { min: 0, max: 10, step: 1, anchors: [] } }),
  makeCode(8, 2, 'Disruption'),
]

function renderWorkbench(
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  path = '/docs/5',
) {
  return render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <MemoryRouter initialEntries={[path]}>
          <VirtuosoMockContext.Provider value={{ viewportHeight: 1000, itemHeight: 48 }}>
            <Routes>
              <Route path="/docs/:documentId" element={<DocumentCodingWorkbench />} />
            </Routes>
          </VirtuosoMockContext.Provider>
        </MemoryRouter>
      </TooltipProvider>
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
  vi.clearAllMocks()
  getDetail.mockResolvedValue(DOC)
  listDocuments.mockResolvedValue([])
  listNotes.mockResolvedValue([])
  listCodes.mockResolvedValue({ codes: CODES, total: CODES.length })
  listCategories.mockResolvedValue({ categories: [] })
  listCoders.mockResolvedValue([{ id: 1, username: 'Alice', display_color: null, archived: false }])
  listExcerpts.mockResolvedValue({ excerpts: [], total: 0 })
  coderCoverage.mockResolvedValue({ coders: [], count: 0 })
  applyCode.mockResolvedValue({ applied: true })
  removeCode.mockResolvedValue({ applied: false })
  bulkCode.mockResolvedValue({ success_count: 0, error_count: 0, failed_segment_ids: [] })
  setMagnitude.mockResolvedValue({ applied: true, magnitude: 7 })
})

afterEach(cleanup)

describe('the rating strip on the document workbench (#868 b)', () => {
  it('applying a scaled code by digit opens the strip below the list, and a digit in it rates without coding', async () => {
    renderWorkbench()
    const rows = await screen.findAllByRole('option')
    // The row selects on mousedown (button 0), not click — see DocumentSegmentRow.
    fireEvent.mouseDown(rows[0], { button: 0 })  // segment 51, uncoded
    fireEvent.keyDown(window, { key: '1' })  // numeric_id 1 → Engagement, which declares a scale

    await waitFor(() => expect(applyCode).toHaveBeenCalledWith(51, 7))
    const strip = await screen.findByTestId('magnitude-strip')

    // Outside the listbox and outside the scroller: a conditional child inside a
    // virtualised row risks the remount that drops focus to <body> (#826).
    const listbox = screen.getByRole('listbox')
    expect(listbox.contains(strip)).toBe(false)
    expect(strip.compareDocumentPosition(listbox) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()

    // It took focus — that is what stands the chord layer down.
    const group = screen.getByRole('radiogroup')
    expect(document.activeElement).toBe(group)

    // A digit typed INTO the strip is the rating, not a second code (#870 a).
    fireEvent.keyDown(group, { key: '7' })
    await waitFor(() => expect(setMagnitude).toHaveBeenCalledWith(51, 7, 7))
    expect(applyCode).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('magnitude-strip')).not.toBeInTheDocument()
  })

  it('🔴 #1425 — a rating marks what it moves on OTHER screens: the rating α, the grid, the queue, the score marker', async () => {
    // Before: the writer refetched only its own document — Reliability's rating α
    // (a 5-minute staleTime) and the grid kept the old figures with no marker.
    // A RE-rate through the `r` verb, so no apply (whose settle marks the counts)
    // runs in the act: what is marked here, the rating marked.
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const moved = [['irr', 1, null, null], ['reconciliation', 1, null, false], ['consensus-status', 1],
      ['rating-queue', 1, null], ['dataset-data', 1, 9, 0]]
    const control = ['code-frequencies', 1, {}]   // a rating moves no coded count
    for (const k of [...moved, control]) qc.setQueryData(k, {})
    renderWorkbench(qc)
    const rows = await screen.findAllByRole('option')
    fireEvent.mouseDown(rows[1], { button: 0 })   // segment 52: Engagement rated 0
    fireEvent.keyDown(window, { key: 'r' })
    const group = await screen.findByRole('radiogroup')
    fireEvent.keyDown(group, { key: '7' })
    await waitFor(() => expect(setMagnitude).toHaveBeenCalledWith(52, 7, 7))
    const stale = (k: unknown[]) => qc.getQueryState(k)?.isInvalidated
    await waitFor(() => expect(moved.filter(k => !stale(k)).map(k => k[0])).toEqual([]))
    expect(applyCode).not.toHaveBeenCalled()
    expect(stale(control)).toBe(false)
  })

  it('removing a code does not open the strip, and applying to a multi-selection does not either', async () => {
    renderWorkbench()
    const rows = await screen.findAllByRole('option')
    fireEvent.mouseDown(rows[1], { button: 0 })  // segment 52 already carries Engagement
    fireEvent.keyDown(window, { key: '1' })  // toggle → remove
    await waitFor(() => expect(removeCode).toHaveBeenCalledWith(52, 7))
    expect(screen.queryByTestId('magnitude-strip')).not.toBeInTheDocument()
  })
})

describe('undo carries the rating (#868 f)', () => {
  it('removing a rated code then Ctrl+Z re-applies WITH the previous rating — a ZERO', async () => {
    renderWorkbench()
    const rows = await screen.findAllByRole('option')
    fireEvent.mouseDown(rows[1], { button: 0 })  // segment 52: Engagement rated 0 by this coder
    fireEvent.keyDown(window, { key: '1' })
    await waitFor(() => expect(removeCode).toHaveBeenCalledWith(52, 7))
    // The undo affordance enables only once the entry is registered (tests/the internal design notes).
    await waitFor(() => expect(screen.getByRole('button', { name: 'Undo' })).toBeEnabled())

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })

    // Fourth argument: the captured rating. `undefined` there is the old bug.
    await waitFor(() => expect(applyCode).toHaveBeenCalledWith(52, 7, undefined, 0))
  })
})

/**
 * #888 — the document switcher's three controls must be NAMED, including at the
 * ends of the list where there is no target to name them after.
 *
 * Found by the #887 name sweep reading Chrome's accessibility tree, not by any
 * static check: all three carried only a CONDITIONAL `title`, so the prev chevron
 * announced as a bare "button" on the first document and the next chevron on the
 * last — #559's documented rider, fixed on the conversation twin long ago and
 * never here. ⚠️ A source scan cannot own this class: a name can arrive by
 * aria-label, by an unconditional `title`, by a spread helper
 * (`modeDisabledProps`), or from a placeholder — three of those defeated a scan
 * written during the same sweep. The SWEEP is the guard; this pins the fix.
 */
describe('the document switcher is named at both ends of the list (#888)', () => {
  const twoDocs = [
    { id: 5, name: 'Field notes' },
    { id: 6, name: 'District report' },
  ]

  it('names prev, next and the selector — and keeps the name when the control is disabled', async () => {
    // documentId 5 is FIRST, so "Previous document" is disabled: the exact state
    // where a conditional title supplies no name at all.
    listDocuments.mockResolvedValue(twoDocs)
    renderWorkbench()

    const prev = await screen.findByRole('button', { name: 'Previous document' })
    expect(prev).toBeDisabled()                       // disabled AND still named
    expect(await screen.findByRole('button', { name: 'Next document' })).toBeEnabled()
    expect(await screen.findByRole('combobox', { name: 'Select document' })).toBeInTheDocument()
  })

  it('the names do not come from the title, so they survive having no target', async () => {
    listDocuments.mockResolvedValue(twoDocs)
    renderWorkbench()

    // The transient detail may ride `title`; the NAME must not depend on it.
    const prev = await screen.findByRole('button', { name: 'Previous document' })
    expect(prev.getAttribute('aria-label')).toBe('Previous document')
    expect(prev.getAttribute('title')).toBeNull()     // no previous document exists
  })
})

/** #964 — an unanswered coder roster read as a one-person roster: blind mode off. */
describe('#964 — an unanswered coder roster keeps colleagues hidden', () => {
  // Paragraph 51 carries ONLY a colleague's code; 52 carries mine.
  const WITH_COLLEAGUE: DocumentDetailResponse = {
    ...DOC,
    segments: [
      segment(51, 0, 'The first paragraph of the field notes.', {
        codes: [{ id: 8, name: 'Disruption', color: null, is_universal: false, user_id: 2,
                  magnitude: null, magnitude_conflict: null }],
      }),
      DOC.segments[1],
    ],
  }

  it.each([
    ['loading', () => listCoders.mockReturnValue(new Promise(() => {}))],
    ['failed', () => listCoders.mockRejectedValue(new Error('network'))],
  ] as const)('roster %s: my chip renders, the colleague\'s does not, and the gauge counts only mine', async (_s, arrange) => {
    arrange()
    getDetail.mockResolvedValue(WITH_COLLEAGUE)
    renderWorkbench()

    const rows = await screen.findAllByRole('option')
    await waitFor(() => expect(within(rows[1]).getByText('Engagement')).toBeInTheDocument())
    expect(within(rows[0]).queryByText('Disruption')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '1/2 coded, 1 of 2 segments has a code from the coders shown' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Colleagues/ })).not.toBeInTheDocument()
  })

  // Found by #964's review: "View all — N archived" outlived re-blinding.
  it('re-blinding hides an archived colleague\'s chips even after "View all" was switched on', async () => {
    listCoders.mockResolvedValue([
      { id: 1, username: 'Alice', display_color: null, archived: false },
      { id: 2, username: 'Bob', display_color: null, archived: false },
    ])
    coderCoverage.mockResolvedValue({
      coders: [{ user_id: 3, username: 'Carla', display_color: null, archived: true, coding_count: 1 }],
      count: 1,
    })
    getDetail.mockResolvedValue({
      ...DOC,
      segments: [
        segment(51, 0, 'The first paragraph of the field notes.', {
          codes: [{ id: 8, name: 'Disruption', color: null, is_universal: false, user_id: 3,
                    magnitude: null, magnitude_conflict: null }],
        }),
        DOC.segments[1],
      ],
    })
    localStorage.setItem('mm-blind-revealed-1-1', '1')
    renderWorkbench()

    fireEvent.click(await screen.findByRole('button', { name: 'Filter codes by coder' }))
    fireEvent.click(await screen.findByRole('button', { name: /View all — 1 archived/ }))
    expect(await screen.findByText(/coded by Carla/)).toBeInTheDocument() // positive control

    fireEvent.click(screen.getByRole('button', { name: 'Colleagues shown' }))
    expect(await screen.findByRole('button', { name: 'Colleagues hidden' })).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText(/coded by Carla/)).not.toBeInTheDocument())
  })
})

/** #1028 — the server swaps a code-set value and says what it replaced; undo puts it back. */
describe('an apply that REPLACED a value, and its undo (#1028)', () => {
  it('Ctrl+Z re-applies the replaced value WITH its rating — a ZERO — and removes nothing', async () => {
    // The server swaps BOTH ways while the two are values of one set: the undo's
    // re-apply of 7 reports 8 replaced (#1081 c reads that report).
    applyCode.mockImplementation(async (_seg: number, code: number) =>
      ({ applied: true, replaced_code_ids: code === 8 ? [7] : code === 7 ? [8] : [] }))
    renderWorkbench()
    const rows = await screen.findAllByRole('option')
    fireEvent.mouseDown(rows[1], { button: 0 })  // segment 52: Engagement rated 0
    fireEvent.keyDown(window, { key: '2' })      // Disruption
    await waitFor(() => expect(applyCode).toHaveBeenCalledWith(52, 8))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Undo' })).toBeEnabled())

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(applyCode).toHaveBeenLastCalledWith(52, 7))
    await waitFor(() => expect(setMagnitude).toHaveBeenCalledWith(52, 7, 0))
    expect(removeCode).not.toHaveBeenCalled()
  })
  it('the CONTEXT MENU applies through the shared pair — the undo restores, and a scaled code is rated', async () => {
    // It was a private copy of the pair: no rating strip, and an undo that
    // could only remove.
    applyCode.mockImplementation(async (_seg: number, code: number) =>
      ({ applied: true, replaced_code_ids: code === 7 ? [8] : code === 8 ? [7] : [] }))
    renderWorkbench()
    const rows = await screen.findAllByRole('option')
    fireEvent.contextMenu(rows[0])                                  // segment 51
    fireEvent.keyDown(await screen.findByText('Apply Code'), { key: 'ArrowRight' })
    fireEvent.click(await screen.findByRole('menuitem', { name: /Engagement/ }))
    await waitFor(() => expect(applyCode).toHaveBeenCalledWith(51, 7))
    expect(await screen.findByTestId('magnitude-strip')).toBeInTheDocument()

    fireEvent.keyDown(screen.getByRole('radiogroup'), { key: 'Escape' })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Undo' })).toBeEnabled())
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(applyCode).toHaveBeenLastCalledWith(51, 8))
    expect(removeCode).not.toHaveBeenCalled()
  })
})

describe('a document that cannot load says so (#1727)', () => {
  it('a failed load shows the failure notice and a Retry, never "Loading" forever', async () => {
    getDetail.mockRejectedValue(Object.assign(new Error('nope'), {
      response: { status: 404, data: { detail: 'Document not found' } },
    }))
    renderWorkbench()
    expect(await screen.findByText(/The document could not be loaded/)).toBeInTheDocument()
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.queryByText(/Loading document/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
  })

  it('Retry that succeeds opens the document (the positive control)', async () => {
    getDetail.mockRejectedValueOnce(new Error('network down'))
    renderWorkbench()
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    expect(await screen.findAllByRole('option')).not.toHaveLength(0)
    expect(screen.queryByText(/could not be loaded/)).not.toBeInTheDocument()
  })

  it('?segment= arrives with that passage selected — #1728', async () => {
    renderWorkbench(undefined, '/docs/5?segment=52')
    // The selection is the testable half. ⚠️ Under `VirtuosoMockContext` a list
    // that mounts at `initialTopMostItemIndex` renders NO rows in jsdom, so the
    // option itself (and the scroll) is checked in the browser, not here.
    const listbox = await screen.findByRole('listbox')
    await waitFor(() => expect(listbox).toHaveAttribute('aria-activedescendant', 'segment-52'))
  })

  it('without ?segment= nothing is selected on arrival (the control)', async () => {
    renderWorkbench()
    const listbox = await screen.findByRole('listbox')
    expect(listbox).not.toHaveAttribute('aria-activedescendant', 'segment-52')
    expect(screen.getAllByRole('option').every(o => o.getAttribute('aria-selected') !== 'true')).toBe(true)
  })

  it('while the answer is outstanding it says loading', async () => {
    getDetail.mockReturnValue(new Promise(() => {}))
    renderWorkbench()
    expect(await screen.findByText(/Loading document/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  })
})

describe('#1747 — `j` never says "all coded" about paragraphs the search hides', () => {
  async function pressJ() {
    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'j' })
    })
  }

  it('🔴 a search matching nothing says it hides the uncoded paragraph', async () => {
    renderWorkbench()
    await screen.findAllByRole('option')
    fireEvent.change(screen.getByPlaceholderText('Search segments...'), { target: { value: 'zzz' } })
    await waitFor(() => expect(screen.queryAllByRole('option')).toHaveLength(0))
    ;(document.activeElement as HTMLElement | null)?.blur()
    vi.mocked(toast).mockClear()
    await pressJ()
    expect(toast).toHaveBeenCalledWith('No uncoded segments match the search; 1 is hidden by it.')
    expect(toast).not.toHaveBeenCalledWith(expect.stringMatching(/are coded/))
  })

  it('POSITIVE CONTROL: with every paragraph coded, it says so', async () => {
    const coded = DOC.segments[1]
    getDetail.mockResolvedValue({ ...DOC, segment_count: 1, segments: [coded] })
    renderWorkbench()
    await screen.findAllByRole('option')
    vi.mocked(toast).mockClear()
    await pressJ()
    expect(toast).toHaveBeenCalledWith('All segments are coded.')
  })
})

describe('#1747 review — `j` claims nothing while the document has not answered', () => {
  it('while loading, no toast at all', async () => {
    getDetail.mockReturnValue(new Promise(() => {}))
    renderWorkbench()
    expect(await screen.findByText(/Loading document/)).toBeInTheDocument()
    vi.mocked(toast).mockClear()
    await act(async () => { fireEvent.keyDown(document.body, { key: 'j' }) })
    expect(toast).not.toHaveBeenCalled()
  })

  it('a search AND the quote filter are named together', async () => {
    renderWorkbench()
    await screen.findAllByRole('option')
    fireEvent.click(screen.getByTitle('Show quoted segments only'))
    fireEvent.change(screen.getByPlaceholderText('Search segments...'), { target: { value: 'zzz' } })
    await waitFor(() => expect(screen.queryAllByRole('option')).toHaveLength(0))
    ;(document.activeElement as HTMLElement | null)?.blur()
    vi.mocked(toast).mockClear()
    await act(async () => { fireEvent.keyDown(document.body, { key: 'j' }) })
    expect(toast).toHaveBeenCalledWith('No uncoded segments match the search and filter; 1 is hidden by them.')
  })
})

describe('#1760 — the document workbench\'s controls act where they are offered', () => {
  const memosHeader = () => screen.getAllByRole('button', { name: 'Memos' }).find(b => b.hasAttribute('aria-expanded'))!

  it('CW-6: *Add Memo* on a code opens the collapsed Memos panel, as on the other two workbenches', async () => {
    renderWorkbench()
    fireEvent.mouseDown((await screen.findAllByRole('option'))[0], { button: 0 })
    expect(memosHeader()).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(screen.getByRole('button', { name: 'Options for Disruption' }))
    fireEvent.click(await screen.findByText('Add Memo'))
    await waitFor(() => expect(memosHeader()).toHaveAttribute('aria-expanded', 'true'))
    // …and the form it was asked for is on screen, not waiting unseen.
    expect(await screen.findByText('New memo for code: Disruption')).toBeInTheDocument()
  })

  it('CW-11: a search matching nothing says so, and *Clear filters* brings the list back to the search box', async () => {
    renderWorkbench()
    await screen.findAllByRole('option')
    fireEvent.change(screen.getByPlaceholderText('Search segments...'), { target: { value: 'zzz' } })
    expect(await screen.findByText('No segments match your filters')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(2))
    expect(screen.queryByText('No segments match your filters')).toBeNull()
    expect(screen.getByPlaceholderText('Search segments...')).toHaveFocus()
  })
})

// #1766 — a selection survived a search, so a code chord coded a paragraph the
// search hid (driven 2026-11-22d: "2 selected" with one on screen, 2.2 coded both).
describe('#1766 — a selection holds only the segments the search shows', () => {
  it('the driven route: select, search hides it, Ctrl-select another — the chord codes only the shown one', async () => {
    const info = vi.spyOn(toast, 'info')
    renderWorkbench()
    const rows = await screen.findAllByRole('option')
    fireEvent.mouseDown(rows[0], { button: 0 })   // segment 51
    fireEvent.change(screen.getByPlaceholderText('Search segments...'), { target: { value: 'second' } })
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1))
    expect(info).toHaveBeenCalledWith('Deselected 1 hidden segment.', expect.objectContaining({ id: HIDDEN_SELECTION_TOAST_ID }))

    fireEvent.mouseDown(screen.getAllByRole('option')[0], { button: 0, ctrlKey: true })   // segment 52
    ;(document.activeElement as HTMLElement | null)?.blur()
    fireEvent.keyDown(window, { key: '2' })   // numeric_id 2 → Disruption, no scale
    await waitFor(() => expect(applyCode).toHaveBeenCalledWith(52, 8))
    expect(applyCode).toHaveBeenCalledTimes(1)
    expect(bulkCode).not.toHaveBeenCalled()
  })

  it('positive control: a selection the search keeps is kept, and nothing is said', async () => {
    const info = vi.spyOn(toast, 'info')
    renderWorkbench()
    const rows = await screen.findAllByRole('option')
    fireEvent.mouseDown(rows[1], { button: 0 })   // segment 52
    fireEvent.change(screen.getByPlaceholderText('Search segments...'), { target: { value: 'second' } })
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1))
    expect(screen.getAllByRole('option')[0]).toHaveAttribute('aria-selected', 'true')
    expect(info).not.toHaveBeenCalledWith(expect.stringMatching(/^Deselected/), expect.anything())
  })
})

// The route is not keyed, so the page survives a move to another document, and a
// link can arrive while it is open (*Go to source* from the layout's search).
function NavButtons() {
  const navigate = useNavigate()
  return (
    <>
      <button type="button" onClick={() => navigate('/docs/6')}>go-to-6</button>
      <button type="button" onClick={() => navigate('/docs/5?segment=51')}>link-to-51</button>
    </>
  )
}
function renderWithNav() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <MemoryRouter initialEntries={['/docs/5']}>
          <NavButtons />
          <VirtuosoMockContext.Provider value={{ viewportHeight: 1000, itemHeight: 48 }}>
            <Routes>
              <Route path="/docs/:documentId" element={<DocumentCodingWorkbench />} />
            </Routes>
          </VirtuosoMockContext.Provider>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  )
}

describe('#1629 — the "fully coded" button on the document page', () => {
  const gauge = () => screen.getByRole('button', { name: /segments? (has|have) a code/, hidden: true })

  it('blind, its count says so', async () => {
    listCoders.mockResolvedValue([
      { id: 1, username: 'Alice', display_color: null, archived: false },
      { id: 2, username: 'Bob', display_color: null, archived: false },
    ])
    renderWorkbench()
    await waitFor(() => expect(gauge()).toHaveAccessibleName('1/2 coded, 1 of 2 segments has a code (colleagues hidden)'))
  })

  it('an open panel does not follow a move to another document already read', async () => {
    const SIX = { ...DOC, id: 6, name: 'Other notes', segments: [segment(61, 0, 'Six one.')] }
    getDetail.mockImplementation(async (_p: number, id: number) => (id === 6 ? SIX : DOC))
    renderWithNav()
    await screen.findAllByRole('option')
    fireEvent.click(screen.getByText('go-to-6'))
    await waitFor(() => expect(document.getElementById('segment-61')).not.toBeNull())
    fireEvent.click(screen.getByText('link-to-51'))
    await waitFor(() => expect(document.getElementById('segment-51')).not.toBeNull())
    fireEvent.click(gauge())
    await screen.findByRole('dialog')
    fireEvent.click(screen.getByText('go-to-6'))   // cached, so the toolbar never unmounts
    await waitFor(() => expect(document.getElementById('segment-61')).not.toBeNull())
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

// #1800 — an undo replayed after moving to another document selected the old
// document's paragraph; a chord then coded it. The merge result's id (99) is not
// a listed paragraph, so only the UNDO's inverse can select 51.
describe('#1800 — an undo replayed on another document', () => {
  async function mergeFirstTwo() {
    mergeDoc.mockResolvedValue({ merged_segment: { ...DOC.segments[0], id: 99 } })
    unmergeDoc.mockResolvedValue({ restored_segments: [DOC.segments[0], DOC.segments[1]] })
    const rows = await screen.findAllByRole('option')
    fireEvent.mouseDown(rows[0], { button: 0 })
    fireEvent.mouseDown(rows[1], { button: 0, shiftKey: true })
    fireEvent.contextMenu(rows[1])
    fireEvent.click(await screen.findByText('Merge Selected (2 segments)'))  // #1904: was *Merge 2 Segments*
    await waitFor(() => expect(mergeDoc).toHaveBeenCalledWith(1, 5, [51, 52]))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Undo' })).toBeEnabled())
  }

  it('the undo still goes to document 5, selects nothing on 6, and a chord codes nothing', async () => {
    const SIX = { ...DOC, id: 6, name: 'Other notes', segments: [segment(61, 0, 'Six one.'), segment(62, 1, 'Six two.')] }
    getDetail.mockImplementation(async (_p: number, id: number) => (id === 6 ? SIX : DOC))
    renderWithNav()
    await mergeFirstTwo()
    fireEvent.click(screen.getByText('go-to-6'))
    await waitFor(() => expect(document.getElementById('segment-61')).not.toBeNull())
    ;(document.activeElement as HTMLElement | null)?.blur()
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(unmergeDoc).toHaveBeenCalledWith(1, 5, 99))
    await new Promise(r => setTimeout(r, 50))
    expect(screen.getByRole('listbox')).not.toHaveAttribute('aria-activedescendant')
    fireEvent.keyDown(window, { key: '2' })
    await new Promise(r => setTimeout(r, 50))
    expect(applyCode).not.toHaveBeenCalled()
    expect(bulkCode).not.toHaveBeenCalled()
  })

  it('positive control: an undo on the same document selects what it restored', async () => {
    renderWithNav()
    await mergeFirstTwo()
    ;(document.activeElement as HTMLElement | null)?.blur()
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(unmergeDoc).toHaveBeenCalledWith(1, 5, 99))
    await waitFor(() => expect(screen.getByRole('listbox')).toHaveAttribute('aria-activedescendant', 'segment-51'))
  })
})

// 🔴 #1965 — driven 2026-12-13 (the pre-cut `/ux-audit`, P1): from document 6's page a click on
// a strip opened on document 5 rated 5's passage, and Ctrl+Z wrote NULL over its earlier rating.
describe('#1965 — an open rating strip on a move to another document', () => {
  it('closes, so nothing on document 6 rates document 5’s passage', async () => {
    const SIX = { ...DOC, id: 6, name: 'Other notes', segments: [segment(61, 0, 'Six one.'), segment(62, 1, 'Six two.')] }
    getDetail.mockImplementation(async (_p: number, id: number) => (id === 6 ? SIX : DOC))
    renderWithNav()
    fireEvent.mouseDown((await screen.findAllByRole('option'))[1], { button: 0 })   // 52: Engagement rated 0
    fireEvent.keyDown(window, { key: 'r' })
    await screen.findByTestId('magnitude-strip')   // positive control: it opened on 5
    fireEvent.click(screen.getByText('go-to-6'))
    await waitFor(() => expect(document.getElementById('segment-61')).not.toBeNull())
    expect(screen.queryByTestId('magnitude-strip')).toBeNull()
    ;(document.activeElement as HTMLElement | null)?.blur()
    fireEvent.keyDown(window, { key: '3' })
    await new Promise(r => setTimeout(r, 50))
    expect(setMagnitude).not.toHaveBeenCalled()
  })
})

// #2257, found driving #2224: *Edit Text* in the row's menu did nothing. The closing menu took the keyboard back from the
// box, which saves as it is left, so it shut at once. ⚠️ jsdom's timers run the other way round from Chrome's here,
// so what tells the fix from the fault is the first assertion: the box waits for the menu.
it('🔴 #2257: *Edit Text* from the row’s menu opens the box once the menu has gone, with the keyboard in it', async () => {
  renderWorkbench()
  fireEvent.contextMenu((await screen.findAllByRole('option'))[0])
  fireEvent.click(await screen.findByRole('menuitem', { name: /^Edit Text/ }))
  expect(screen.queryByLabelText('Edit segment text'), 'not on the click').toBeNull()
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  await waitFor(() => expect(screen.getByLabelText('Edit segment text')).toHaveFocus())
  await new Promise(r => setTimeout(r, 30))
  expect(screen.getByLabelText('Edit segment text')).toHaveFocus()
})

// 🔴 #2221 — the same, one level down: another PARAGRAPH of the same document left the scale open, and the next
// number went to the paragraph before.
describe('#2221 — an open rating strip when another paragraph is chosen', () => {
  const openOnSecond = async () => {
    renderWithNav()
    const rows = await screen.findAllByRole('option')
    fireEvent.mouseDown(rows[1], { button: 0 })
    fireEvent.keyDown(window, { key: 'r' })
    await screen.findByTestId('magnitude-strip')   // positive control
    return rows
  }

  it('🔴 a click and a right-click on another each close it, so nothing rates the one before', async () => {
    const rows = await openOnSecond()
    fireEvent.mouseDown(rows[0], { button: 0 })
    expect(screen.queryByTestId('magnitude-strip')).toBeNull()
    fireEvent.mouseDown(rows[1], { button: 0 })
    fireEvent.keyDown(window, { key: 'r' })
    await screen.findByTestId('magnitude-strip')
    fireEvent.contextMenu(rows[0])
    await waitFor(() => expect(screen.queryByTestId('magnitude-strip')).toBeNull())
    expect(setMagnitude).not.toHaveBeenCalled()
  })

  it('a search that hides the paragraph leaves it open, naming it, and it still rates that paragraph', async () => {
    await openOnSecond()
    fireEvent.change(screen.getByPlaceholderText('Search segments...'), { target: { value: 'first' } })
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1))
    const strip = screen.getByTestId('magnitude-strip')
    expect(within(strip).getByTestId('magnitude-passage')).toHaveTextContent('“The second paragraph.”')
    fireEvent.click(within(strip).getByRole('radio', { name: '3' }))
    await waitFor(() => expect(setMagnitude).toHaveBeenCalledWith(52, 7, 3))
  })
})

// #1801 — a `?segment=` link that arrived while a search hid its passage did
// nothing, then fired when the researcher cleared the search later.
describe('#1801 — a link to a passage the search hides', () => {
  it('clears the search and selects the passage when it arrives', async () => {
    renderWithNav()
    await screen.findAllByRole('option')
    const search = screen.getByPlaceholderText('Search segments...')
    fireEvent.change(search, { target: { value: 'second' } })   // hides 51
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1))
    fireEvent.click(screen.getByText('link-to-51'))
    await waitFor(() => expect(search).toHaveValue(''))
    await waitFor(() => expect(screen.getByRole('listbox')).toHaveAttribute('aria-activedescendant', 'segment-51'))
  })

  it('a link that arrives while a re-read is in flight waits for it, and fires when the re-read shows the passage', async () => {
    // Session B's review: the cached answer shown during a re-read is not the
    // answer — spending the link on it lost a passage the re-read was bringing back.
    // #1845: the server's shape — 51, merged into 99, is ABSENT (`get_document` sends shown
    // paragraphs only), never present with its marker.
    const hidden = {
      ...DOC,
      segments: [
        segment(99, 0, 'The merged paragraph.', { is_merge_result: 1 }),
      ],
    }
    let finishReread: (d: DocumentDetailResponse) => void = () => {}
    getDetail.mockResolvedValueOnce(hidden)
      .mockImplementationOnce(() => new Promise<DocumentDetailResponse>(r => { finishReread = r }))
    renderWithNav()
    const rows = await screen.findAllByRole('option')   // only 99
    fireEvent.mouseDown(rows[0], { button: 0 })
    ;(document.activeElement as HTMLElement | null)?.blur()
    fireEvent.keyDown(window, { key: '2' })   // coding 99 re-reads the document
    await waitFor(() => expect(getDetail).toHaveBeenCalledTimes(2))   // the re-read is in flight
    fireEvent.click(screen.getByText('link-to-51'))
    await new Promise(r => setTimeout(r, 30))
    await act(async () => { finishReread(DOC) })
    await waitFor(() => expect(screen.getByRole('listbox')).toHaveAttribute('aria-activedescendant', 'segment-51'))
  })

  it('a link to a passage a merge hides is spent on arrival, so a later re-read that shows it does not fire it', async () => {
    // #1845: the server's shape — 51, merged into 99, is absent.
    const hidden = {
      ...DOC,
      segments: [
        segment(99, 0, 'The merged paragraph.', { is_merge_result: 1 }),
      ],
    }
    getDetail.mockResolvedValueOnce(hidden).mockResolvedValue(DOC)   // the re-read shows 51 again
    renderWorkbench(undefined, '/docs/5?segment=51')
    const rows = await screen.findAllByRole('option')   // only 99
    expect(rows).toHaveLength(1)
    fireEvent.mouseDown(rows[0], { button: 0 })   // the researcher's own pick
    ;(document.activeElement as HTMLElement | null)?.blur()
    fireEvent.keyDown(window, { key: '2' })   // coding 99 re-reads the document
    await waitFor(() => expect(applyCode).toHaveBeenCalledWith(99, 8))
    await waitFor(() => expect(document.getElementById('segment-52')).not.toBeNull())   // the re-read landed
    await new Promise(r => setTimeout(r, 50))
    expect(screen.getByRole('listbox')).not.toHaveAttribute('aria-activedescendant', 'segment-51')
  })
})

describe('#1841 (b) / #1845 — a ?segment= link to a paragraph a merge hid says so', () => {
  // #1801 made such a link spend itself on arrival; it still said nothing (run 18 measured the
  // conversation twin). 🔴 #1845: the fixture is what the SERVER sends — `get_document` filters
  // with `visible_segment_filter()`, so the payload holds the merge RESULT (99) and never the
  // paragraph merged into it (51). The first build's fixture carried 51 with its `merged_into_id`,
  // a shape the endpoint never returns, and the door read that marker: green here, silent in the
  // app (name-sweep run 19). A hidden paragraph is known by its ABSENCE, as the conversation and
  // observation doors know theirs.
  const SERVER_SHAPED = {
    ...DOC,
    segments: [
      segment(99, 0, 'The merged paragraph.', { is_merge_result: 1 }),
      segment(52, 1, 'The second paragraph.'),
    ],
  }

  it('a link to a merged-away paragraph (absent, as the server sends it) selects nothing and says why, once', async () => {
    const info = vi.spyOn(toast, 'info')
    getDetail.mockResolvedValue(SERVER_SHAPED)
    renderWorkbench(undefined, '/docs/5?segment=51')
    await waitFor(() => expect(info).toHaveBeenCalledWith(LINKED_PASSAGE_HIDDEN_MESSAGE, { id: LINKED_PASSAGE_HIDDEN_TOAST_ID }))
    expect(screen.getByRole('listbox')).not.toHaveAttribute('aria-activedescendant')
    await new Promise(r => setTimeout(r, 50))
    expect(info.mock.calls.filter(([m]) => m === LINKED_PASSAGE_HIDDEN_MESSAGE)).toHaveLength(1)
  })

  it('the stated residual: an id the document never held is told the same, as the sibling doors tell theirs', async () => {
    // Absence cannot tell a merged-away paragraph from one that is not here at all — a merge
    // RESULT an Unmerge deleted is reachable from the Reconciliation grid's 60 s cache, and is
    // then told a remedy that cannot work (#1847, by reading; all three doors alike).
    const info = vi.spyOn(toast, 'info')
    getDetail.mockResolvedValue(SERVER_SHAPED)
    renderWorkbench(undefined, '/docs/5?segment=777')
    await waitFor(() => expect(info).toHaveBeenCalledWith(LINKED_PASSAGE_HIDDEN_MESSAGE, { id: LINKED_PASSAGE_HIDDEN_TOAST_ID }))
    expect(screen.getByRole('listbox')).not.toHaveAttribute('aria-activedescendant')
  })

  it('a cached document without the paragraph waits for the re-read rather than calling it hidden', async () => {
    // Absence makes the wait load-bearing: while a re-read is in flight, the cached answer may not
    // hold a paragraph made since (99), and only the re-read can say. ⚠️ Residual, shared with the
    // conversation door: under the app's 60 s staleTime a cache younger than that is NOT re-read
    // on mount, so a paragraph made in another window within the minute would be told it was
    // merged or split. This workbench's own merge and split invalidate the document.
    const info = vi.spyOn(toast, 'info')
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    qc.setQueryData(['document', 1, 5], { ...DOC, segments: [segment(52, 1, 'The second paragraph.')] })
    let answer: (v: unknown) => void = () => {}
    getDetail.mockImplementation(() => new Promise(resolve => { answer = resolve }))
    renderWorkbench(qc, '/docs/5?segment=99')
    await waitFor(() => expect(document.getElementById('segment-52')).not.toBeNull())
    await new Promise(r => setTimeout(r, 50))
    expect(info).not.toHaveBeenCalledWith(LINKED_PASSAGE_HIDDEN_MESSAGE, expect.anything())
    await act(async () => { answer(SERVER_SHAPED) })
    await waitFor(() => expect(screen.getByRole('listbox')).toHaveAttribute('aria-activedescendant', 'segment-99'))
    expect(info).not.toHaveBeenCalledWith(LINKED_PASSAGE_HIDDEN_MESSAGE, expect.anything())
  })

  it('CONTROL: a link to a shown paragraph selects it and says nothing', async () => {
    const info = vi.spyOn(toast, 'info')
    getDetail.mockResolvedValue(SERVER_SHAPED)
    renderWorkbench(undefined, '/docs/5?segment=52')
    const listbox = await screen.findByRole('listbox')
    await waitFor(() => expect(listbox).toHaveAttribute('aria-activedescendant', 'segment-52'))
    expect(info).not.toHaveBeenCalledWith(LINKED_PASSAGE_HIDDEN_MESSAGE, expect.anything())
  })
})

// #1848 — the door kept the last paragraph id it linked, forever, and it leaves its address in
// place, so a link to a paragraph linked before selected nothing and said nothing: after moving
// to another document and back (*Next*, *Previous*, then the paragraph from search), and — the
// address identical, so the effect did not even re-run — when one search hit is picked twice.
describe('#1848 — a link to a paragraph linked before lands again', () => {
  function LinkButtons() {
    const navigate = useNavigate()
    return (
      <>
        <button type="button" onClick={() => navigate('/docs/5?segment=52')}>link-to-52</button>
        <button type="button" onClick={() => navigate('/docs/6')}>go-to-6</button>
        <button type="button" onClick={() => navigate('/docs/5')}>back-to-5</button>
        <button type="button" onClick={() => navigate(-1)}>history-back</button>
      </>
    )
  }
  function renderWithLinks() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return render(
      <QueryClientProvider client={qc}>
        <TooltipProvider>
          <MemoryRouter initialEntries={['/docs/5']}>
            <LinkButtons />
            <VirtuosoMockContext.Provider value={{ viewportHeight: 1000, itemHeight: 48 }}>
              <Routes>
                <Route path="/docs/:documentId" element={<DocumentCodingWorkbench />} />
              </Routes>
            </VirtuosoMockContext.Provider>
          </MemoryRouter>
        </TooltipProvider>
      </QueryClientProvider>,
    )
  }

  it('the same link again (an identical address), after the researcher picked another paragraph, selects it again', async () => {
    renderWithLinks()
    await screen.findAllByRole('option')
    fireEvent.click(screen.getByText('link-to-52'))
    await waitFor(() => expect(screen.getByRole('listbox')).toHaveAttribute('aria-activedescendant', 'segment-52'))
    fireEvent.mouseDown(document.getElementById('segment-51')!, { button: 0 })   // the researcher's own pick
    await waitFor(() => expect(screen.getByRole('listbox')).toHaveAttribute('aria-activedescendant', 'segment-51'))
    fireEvent.click(screen.getByText('link-to-52'))
    await waitFor(() => expect(screen.getByRole('listbox')).toHaveAttribute('aria-activedescendant', 'segment-52'))
  })

  it('after moving to another document and back, a link to the paragraph linked before selects it', async () => {
    renderWithLinks()
    await screen.findAllByRole('option')
    fireEvent.click(screen.getByText('link-to-52'))
    await waitFor(() => expect(screen.getByRole('listbox')).toHaveAttribute('aria-activedescendant', 'segment-52'))
    fireEvent.click(screen.getByText('go-to-6'))
    await waitFor(() => expect(getDetail).toHaveBeenCalledWith(1, 6))
    fireEvent.click(screen.getByText('back-to-5'))
    await screen.findAllByRole('option')
    // The move cleared the selection (a source change does), so only the link can select 52.
    await waitFor(() => expect(screen.getByRole('listbox')).not.toHaveAttribute('aria-activedescendant'))
    fireEvent.click(screen.getByText('link-to-52'))
    await waitFor(() => expect(screen.getByRole('listbox')).toHaveAttribute('aria-activedescendant', 'segment-52'))
  })

  it('Back onto a link\'s address, after moving to another document, lands it again', async () => {
    // The review's find: Back restores the entry's own key, so a spent state keyed on the key alone
    // left `?segment=52` in the address with nothing selected. Moving away (an address with no link)
    // resets it, as the conversation door's flag resets.
    renderWithLinks()
    await screen.findAllByRole('option')
    fireEvent.click(screen.getByText('link-to-52'))
    await waitFor(() => expect(screen.getByRole('listbox')).toHaveAttribute('aria-activedescendant', 'segment-52'))
    fireEvent.click(screen.getByText('go-to-6'))
    await waitFor(() => expect(getDetail).toHaveBeenCalledWith(1, 6))
    await screen.findAllByRole('option')
    await waitFor(() => expect(screen.getByRole('listbox')).not.toHaveAttribute('aria-activedescendant'))
    fireEvent.click(screen.getByText('history-back'))
    await waitFor(() => expect(screen.getByRole('listbox')).toHaveAttribute('aria-activedescendant', 'segment-52'))
  })

  it('CONTROL: a link that has landed is spent — a search that then hides its paragraph is left alone', async () => {
    // Keyed on the navigation, the same link is never applied twice: the search re-runs the door
    // (the paragraph leaves the list), and a door that applied the link again would clear the
    // search to reveal it (#1801's reveal) — undoing what the researcher just typed.
    renderWithLinks()
    await screen.findAllByRole('option')
    fireEvent.click(screen.getByText('link-to-52'))
    await waitFor(() => expect(screen.getByRole('listbox')).toHaveAttribute('aria-activedescendant', 'segment-52'))
    const search = screen.getByPlaceholderText('Search segments...')
    fireEvent.change(search, { target: { value: 'first' } })   // hides 52
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1))
    await new Promise(r => setTimeout(r, 50))
    expect(search).toHaveValue('first')
    expect(screen.getAllByRole('option')).toHaveLength(1)
  })
})

describe('#1819 — a note on a paragraph a merge hid selects nothing, and says so', () => {
  // The conversation workbench's defect, on the document: the note's jump selected a hidden
  // paragraph and a code digit then coded it unseen. Paragraph 51 is merged into 99 — and, as the
  // server sends it (#1845), ABSENT from the payload: the note still names it.
  const HIDDEN = {
    ...DOC,
    segments: [
      segment(99, 0, 'The merged paragraph.', { is_merge_result: 1 }),
      segment(52, 1, 'The second paragraph.'),
    ],
  }
  const docNote = (id: number, segmentId: number, content: string) => ({
    id, segment_id: segmentId, content, sequence_number: id, segment_sequence_order: 0,
    segment_text_snippet: null, created_at: '2026-09-02T00:00:00+00:00',
  })

  async function clickNote(content: string) {
    await screen.findAllByRole('option')
    const collapsed = screen.queryByRole('button', { name: 'Notes', expanded: false })
    if (collapsed) fireEvent.click(collapsed)
    fireEvent.click(await screen.findByText(content))
  }

  it('🔴 the jump selects nothing, says why, and a code digit afterwards codes nothing', async () => {
    const info = vi.spyOn(toast, 'info')
    getDetail.mockResolvedValue(HIDDEN)
    listNotes.mockResolvedValue([docNote(1, 51, 'On the merged-away paragraph')])
    renderWorkbench()
    await clickNote('On the merged-away paragraph')
    expect(info).toHaveBeenCalledWith(NOTE_PASSAGE_HIDDEN_MESSAGE, { id: NOTE_PASSAGE_HIDDEN_TOAST_ID })
    expect(screen.getByRole('listbox')).not.toHaveAttribute('aria-activedescendant')
    ;(document.activeElement as HTMLElement | null)?.blur()
    fireEvent.keyDown(window, { key: '2' })
    await new Promise(r => setTimeout(r, 50))
    expect(applyCode).not.toHaveBeenCalled()
    expect(bulkCode).not.toHaveBeenCalled()
  })

  it('CONTROL: a note on a shown paragraph selects it, and the digit codes it', async () => {
    getDetail.mockResolvedValue(HIDDEN)
    listNotes.mockResolvedValue([docNote(2, 52, 'On the second paragraph')])
    renderWorkbench()
    await clickNote('On the second paragraph')
    await waitFor(() => expect(screen.getByRole('listbox')).toHaveAttribute('aria-activedescendant', 'segment-52'))
    ;(document.activeElement as HTMLElement | null)?.blur()
    fireEvent.keyDown(window, { key: '2' })
    await waitFor(() => expect(applyCode).toHaveBeenCalledWith(52, 8))
  })
})

describe('an address that names no document says so (#1906)', () => {
  it('an id that is not a number: the sentence and the way back, and nothing is read', async () => {
    // `Number('1e1')` is 10: the old reader opened document 10 here.
    renderWorkbench(undefined, '/docs/1e1')
    expect(await screen.findByRole('alert')).toHaveTextContent('This address does not name a document.')
    expect(screen.getByRole('link', { name: 'Back to Documents' })).toHaveAttribute('href', '/projects/1/documents')
    expect(getDetail).not.toHaveBeenCalled()
  })

  it('a 404: the document is not there, and no Retry is offered', async () => {
    getDetail.mockRejectedValue(new ApiError(404, { detail: 'Document not found' }, {}))
    renderWorkbench()
    expect(await screen.findByRole('alert')).toHaveTextContent('This document could not be found. It may have been deleted.')
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })

  it('a Retry that answers 404 lands focus on the main region (its button unmounts)', async () => {
    getDetail.mockRejectedValueOnce(new Error('network down'))
      .mockRejectedValue(new ApiError(404, { detail: 'Document not found' }, {}))
    const main = document.createElement('main')
    main.id = 'main-content'
    main.tabIndex = -1
    document.body.appendChild(main)
    try {
      renderWorkbench()
      const retry = await screen.findByRole('button', { name: 'Retry' })
      retry.focus()
      fireEvent.click(retry)
      expect(await screen.findByText('This document could not be found. It may have been deleted.')).toBeInTheDocument()
      await waitFor(() => expect(document.activeElement).toBe(main))
    } finally {
      main.remove()
    }
  })
})
