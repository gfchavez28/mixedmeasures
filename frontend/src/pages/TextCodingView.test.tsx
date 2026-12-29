/**
 * TextCodingView — the rating strip on the TEXT-CODING surface (#868 d), the
 * `r` verb, the row menu's Rate item, and the undo that carries a rating.
 *
 * Until 2026-09-03 this was the one coding surface with no rating door at all:
 * the only PATCH was segment-keyed, and its chips were handed neither the
 * rating nor the scale, so a rating that arrived by merge or import rendered
 * as nothing. These pin the same contract the document and observation
 * harnesses pin, against THIS page's cache — an INFINITE query (#844):
 *
 *   · applying a scaled code by digit opens the strip BELOW the grid and
 *     outside the virtualiser (#826); a digit typed into it rates through the
 *     text-coding `setMagnitude` WITHOUT applying a second code (#870 a);
 *   · `r` re-opens it for an application that already exists, seeded at the
 *     current value — a ZERO (the falsy-zero fixture rule);
 *   · the row menu names each ratable code and offers nothing otherwise;
 *   · the chips render the rating the payload carries;
 *   · removing a rated code then Ctrl+Z re-applies WITH the rating.
 *
 * Harness mirrors `DocumentCodingWorkbench.test.tsx`: the API namespace is
 * mocked at `@/lib/api`, the layout and auth contexts are stubbed, Virtuoso
 * renders every row under `VirtuosoMockContext`. This page reads `projectId`
 * from the ROUTE, so the router carries it.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent, within, act } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'
import { VirtuosoMockContext } from 'react-virtuoso'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Code, TextCodingListResponse, TextCodingResponse } from '@/lib/api'
import { ApiError } from '@/lib/api/client'

const columns = vi.fn()
const getConfig = vi.fn()
const list = vi.fn()
const progress = vi.fn()
const listNotes = vi.fn()
const applyCode = vi.fn()
const removeCode = vi.fn()
const bulkCode = vi.fn()
const bulkRemoveCode = vi.fn()
const setMagnitude = vi.fn()
const updateConfig = vi.fn()
const listCodes = vi.fn()
const listCategories = vi.fn()
const listCoders = vi.fn()
const coderCoverage = vi.fn()
const listMemos = vi.fn()
const recordContext = vi.fn()
const listDatasetColumns = vi.fn()

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  return {
    ...actual,
    textCodingApi: {
      ...actual.textCodingApi,
      columns: (...a: unknown[]) => columns(...a),
      getConfig: (...a: unknown[]) => getConfig(...a),
      list: (...a: unknown[]) => list(...a),
      progress: (...a: unknown[]) => progress(...a),
      listNotes: (...a: unknown[]) => listNotes(...a),
      applyCode: (...a: unknown[]) => applyCode(...a),
      removeCode: (...a: unknown[]) => removeCode(...a),
      bulkCode: (...a: unknown[]) => bulkCode(...a),
      bulkRemoveCode: (...a: unknown[]) => bulkRemoveCode(...a),
      setMagnitude: (...a: unknown[]) => setMagnitude(...a),
      updateConfig: (...a: unknown[]) => updateConfig(...a),
      recordContext: (...a: unknown[]) => recordContext(...a),
    },
    codesApi: { ...actual.codesApi, list: (...a: unknown[]) => listCodes(...a) },
    categoriesApi: { ...actual.categoriesApi, list: (...a: unknown[]) => listCategories(...a) },
    authApi: { ...actual.authApi, listCoders: (...a: unknown[]) => listCoders(...a) },
    codeAnalysisApi: { ...actual.codeAnalysisApi, coderCoverage: (...a: unknown[]) => coderCoverage(...a) },
    codingMarksApi: { ...actual.codingMarksApi, list: async () => ({ marks: [], others: null }) },
    memosApi: { ...actual.memosApi, list: (...a: unknown[]) => listMemos(...a) },
    datasetsApi: { ...actual.datasetsApi, listColumns: (...a: unknown[]) => listDatasetColumns(...a) },
  }
})

// #1892 — the Cross-Analysis view is reached here only to test the tab that opens it;
// its panel fetches through five text-analysis endpoints this harness does not serve.
vi.mock('@/components/CrossAnalysisPanel', () => ({
  default: () => <div>Cross-analysis panel</div>,
}))

vi.mock('@/layouts/ProjectLayout', () => ({
  useProjectLayout: () => ({ projectId: 1, openCodebook: vi.fn(), setBreadcrumbLabel: vi.fn() }),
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
import TextCodingView from './TextCodingView'

const text = (
  id: number, valueText: string, extra: Partial<TextCodingResponse> = {},
): TextCodingResponse => ({
  dataset_value_id: id, dataset_id: 1, dataset_name: 'Survey', dataset_row_id: id,
  row_identifier: `R${id}`, participant_id: null, participant_name: null,
  column_id: 10, column_name: 'Q7', column_text: 'Anything else?', column_sequence_order: 0,
  value_text: valueText, word_count: valueText.split(' ').length, is_quoted: false, excerpt_id: null,
  applied_code_ids: [], applied_code_details: [], note_count: 0,
  ...extra,
})

const PAGE: TextCodingListResponse = {
  texts: [
    text(101, 'The first response.'),
    // 🔴 Rated ZERO by this coder: the falsy-zero fixture rule. An undo that
    // re-applied bare and one that read `previous || null` both lose it.
    text(102, 'The second response.', {
      applied_code_ids: [7],
      applied_code_details: [{ code_id: 7, user_id: 1, attribution: null, is_universal: false,
                               magnitude: 0, magnitude_conflict: null }],
    }),
  ],
  total_texts: 2, non_empty_texts: 2, coded_texts: 1, total_rows: 2, coded_rows: 1, has_more: false,
}

const makeCode = (id: number, numericId: number, name: string, extra: Partial<Code> = {}): Code => ({
  id, project_id: 1, numeric_id: numericId, name, description: null, color: null,
  is_universal: false, is_active: true,
  created_at: '2026-09-03T00:00:00+00:00', updated_at: '2026-09-03T00:00:00+00:00',
  usage_count: 0, category_id: null, category_name: null, category_color: null, category_order: null,
  ...extra,
})
// Uncategorised → a plain digit resolves by numeric_id, no chord.
const CODES = [
  makeCode(7, 1, 'Engagement', { magnitude_scale: { min: 0, max: 10, step: 1, anchors: [] } }),
  makeCode(8, 2, 'Disruption'),
]

/** `retry` mirrors `main.tsx`'s client default when a test is about the retry
 * policy; `retryDelay: 0` so the automatic second ask, if any, happens at once. */
function renderView({ clientRetry = false as boolean | number } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: clientRetry, retryDelay: 0 } } })
  return render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <MemoryRouter initialEntries={['/projects/1/datasets/text-coding']}>
          <VirtuosoMockContext.Provider value={{ viewportHeight: 1000, itemHeight: 48 }}>
            <Routes>
              <Route path="/projects/:projectId/datasets/text-coding" element={<TextCodingView />} />
            </Routes>
          </VirtuosoMockContext.Provider>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  )
}

/**
 * ⚠️ Keydowns are dispatched on `document.body`, not `window`, unlike the two
 * workbench harnesses. `ByTextTable` and `ByRecordPanel` keep a private window
 * listener beside the shared hook, and it reads `e.target.closest(...)` — a
 * window-targeted synthetic event has no `closest` and throws as an uncaught
 * error that vitest counts even while every assertion passes. A real keydown
 * always targets an element (the focused one, else `<body>`), so body is the
 * honest target; it bubbles to the window listeners all the same.
 */

/** The grid row for one response — rows carry `id="text-<dvid>"` (#484). */
async function findRow(dvId: number): Promise<HTMLElement> {
  return waitFor(() => {
    const el = document.getElementById(`text-${dvId}`)
    if (!el) throw new Error(`row text-${dvId} not rendered yet`)
    return el
  })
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
  columns.mockResolvedValue({ columns: [{
    column_id: 10, dataset_id: 1, dataset_name: 'Survey', column_name: 'Q7', column_text: 'Anything else?',
    column_type: 'open_text', sequence_order: 0, total_rows: 2, non_empty_rows: 2, coded_rows: 1,
  }] })
  getConfig.mockResolvedValue({
    view_mode: 'by_text', focal_column_ids: [10], dataset_filter_ids: null, random_seed: null,
    context_visibility: {}, hide_empty: true, starred_value_ids: [],
    treat_as_empty: [], treat_as_empty_is_default: true,
  })
  list.mockResolvedValue(PAGE)
  progress.mockResolvedValue({ by_column: [], overall_texts: { coded: 1, total: 2 }, overall_records: { coded: 1, total: 2 } })
  listNotes.mockResolvedValue([])
  updateConfig.mockResolvedValue({})
  listCodes.mockResolvedValue({ codes: CODES, total: CODES.length })
  listCategories.mockResolvedValue({ categories: [] })
  listCoders.mockResolvedValue([{ id: 1, username: 'Alice', display_color: null, archived: false }])
  coderCoverage.mockResolvedValue({ coders: [], count: 0 })
  listMemos.mockResolvedValue({ memos: [], total: 0 })
  applyCode.mockResolvedValue({ dataset_value_id: 101, code_id: 7, applied: true })
  removeCode.mockResolvedValue({ status: 'ok' })
  bulkCode.mockResolvedValue({ results: [], success_count: 0, error_count: 0, failed_dataset_value_ids: [] })
  bulkRemoveCode.mockResolvedValue({ deleted_count: 0, code_id: 7 })
  setMagnitude.mockResolvedValue({ dataset_value_id: 101, code_id: 7, applied: true, magnitude: 7 })
  recordContext.mockResolvedValue(context(0))
  // #1760 CW-16 — the coded column's dataset holds a demographic variable.
  listDatasetColumns.mockResolvedValue([{ column_type: 'open_text' }, { column_type: 'demographic' }])
})

afterEach(cleanup)

/** A record's context, as `GET …/record-context/{row}` answers it. */
function context(withheld: number) {
  return {
    row_identifier: 'R1', participant_id: null, dataset_id: 1, dataset_name: 'Survey',
    linked_conversations: [], demographics: [{ column_id: 30, column_name: 'Age', value: '40' }],
    texts: [], other_columns: [], column_positions: [], withheld_rating_columns: withheld,
  }
}

describe('#1692 (D378) — the code panel marks the ACTIVE coder\'s coding only', () => {
  // R0103 carries Engagement applied by a COLLEAGUE (Bob, user 2) and nothing of Alice's.
  const COLLEAGUE_ONLY = text(103, 'A colleague coded this.', {
    applied_code_ids: [7],
    applied_code_details: [{ code_id: 7, user_id: 2, attribution: null, is_universal: false,
                             magnitude: null, magnitude_conflict: null }],
  })

  beforeEach(() => {
    list.mockResolvedValue({ ...PAGE, texts: [...PAGE.texts, COLLEAGUE_ONLY], total_texts: 3, non_empty_texts: 3 })
    listCoders.mockResolvedValue([
      { id: 1, username: 'Alice', display_color: null, archived: false },
      { id: 2, username: 'Bob', display_color: null, archived: false },
    ])
  })

  it('a code only a colleague applied is NOT marked applied, and pressing it applies the viewer\'s', async () => {
    renderView()
    fireEvent.click(await findRow(103))
    const option = await screen.findByRole('option', { name: /^Engagement/ })
    expect(option).toHaveAttribute('aria-selected', 'false')
    expect(option).not.toHaveAccessibleName(/, applied$/)

    fireEvent.click(option)
    await waitFor(() => expect(applyCode).toHaveBeenCalledWith(1, { dataset_value_id: 103, code_id: 7 }))
    expect(removeCode).not.toHaveBeenCalled()
  })

  it('POSITIVE CONTROL: the viewer\'s own application is marked', async () => {
    renderView()
    fireEvent.click(await findRow(102))  // Engagement applied by Alice (user 1)
    const option = await screen.findByRole('option', { name: /^Engagement/ })
    expect(option).toHaveAttribute('aria-selected', 'true')
    expect(option).toHaveAccessibleName(/, applied$/)
  })
})

describe('#1701 (D381) — the By Text table says what its context columns leave out', () => {
  beforeEach(() => {
    getConfig.mockResolvedValue({
      view_mode: 'by_text', focal_column_ids: [10], dataset_filter_ids: null, random_seed: null,
      context_visibility: { demographics: true }, hide_empty: true, starred_value_ids: [],
      treat_as_empty: [], treat_as_empty_is_default: true,
    })
  })

  it('a blind reader\'s withheld rating columns are said above the table', async () => {
    recordContext.mockResolvedValue(context(2))
    renderView()
    const notice = await screen.findByTestId('by-text-withheld')
    expect(notice).toHaveTextContent(/^2 columns worked out from coding are hidden while blind\. /)
    // Outside the grid: a conditional child inside a virtualised table risks the remount (#826).
    expect(screen.getByRole('grid').contains(notice)).toBe(false)
  })

  it('POSITIVE CONTROL: nothing withheld, nothing said — after the contexts have answered', async () => {
    renderView()
    await waitFor(() => expect(recordContext).toHaveBeenCalled())
    await screen.findAllByText('40')  // the demographics cell drew, so the contexts are in
    expect(screen.queryByTestId('by-text-withheld')).not.toBeInTheDocument()
  })
})

describe('the rating strip on the text-coding surface (#868 d)', () => {
  it('applying a scaled code by digit opens the strip below the grid, and a digit in it rates without coding', async () => {
    renderView()
    fireEvent.click(await findRow(101))  // uncoded
    fireEvent.keyDown(document.body, { key: '1' })  // numeric_id 1 → Engagement, which declares a scale

    await waitFor(() => expect(applyCode).toHaveBeenCalledWith(1, { dataset_value_id: 101, code_id: 7 }))
    const strip = await screen.findByTestId('magnitude-strip')

    // Outside the grid and after it: a conditional child inside a virtualised
    // row risks the remount that drops focus to <body> (#826).
    const grid = screen.getByRole('grid')
    expect(grid.contains(strip)).toBe(false)
    expect(strip.compareDocumentPosition(grid) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()

    // It took focus — that is what stands the chord layer down.
    const group = screen.getByRole('radiogroup')
    expect(document.activeElement).toBe(group)

    // A digit typed INTO the strip is the rating, not a second code (#870 a),
    // and it goes to the TEXT-CODING endpoint with the cell as its target.
    fireEvent.keyDown(group, { key: '7' })
    await waitFor(() => expect(setMagnitude).toHaveBeenCalledWith(1, { dataset_value_id: 101, code_id: 7, magnitude: 7 }))
    expect(applyCode).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('magnitude-strip')).not.toBeInTheDocument()
  })

  it('`r` re-opens the strip for an application that already exists, seeded at its current rating — a ZERO', async () => {
    renderView()
    fireEvent.click(await findRow(102))  // Engagement rated 0 by this coder
    fireEvent.keyDown(document.body, { key: 'r' })

    await screen.findByTestId('magnitude-strip')
    expect(screen.getByRole('radio', { checked: true })).toHaveAccessibleName('0')
    expect(applyCode).not.toHaveBeenCalled()
    expect(removeCode).not.toHaveBeenCalled()
  })

  it('`r` falls through where there is nothing to rate, and a multi-response apply opens no strip', async () => {
    renderView()
    const first = await findRow(101)
    fireEvent.click(first)
    fireEvent.keyDown(document.body, { key: 'r' })
    expect(screen.queryByTestId('magnitude-strip')).not.toBeInTheDocument()

    fireEvent.click(await findRow(102), { shiftKey: true })  // range 101, 102
    fireEvent.keyDown(document.body, { key: '2' })  // Disruption on both → ONE bulk call
    await waitFor(() => expect(bulkCode).toHaveBeenCalledWith(1, { dataset_value_ids: [101, 102], code_id: 8 }))
    expect(screen.queryByTestId('magnitude-strip')).not.toBeInTheDocument()
  })

  it('the row menu names each ratable code, and offers nothing on a response with none', async () => {
    renderView()
    fireEvent.contextMenu(await findRow(102))
    const menu = await screen.findByRole('menu')
    expect(within(menu).getByText('Rate “Engagement”…')).toBeInTheDocument()
    fireEvent.keyDown(menu, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())

    fireEvent.contextMenu(await findRow(101))
    const menu2 = await screen.findByRole('menu')
    expect(within(menu2).queryByText(/^Rate /)).not.toBeInTheDocument()
  })

  it('the chip renders the rating the payload carries — a ZERO, never "not rated"', async () => {
    renderView()
    const row = await findRow(102)
    // The fact travels as sr-only TEXT beside the name (#753's split); the
    // meter is decorative. A chip handed no scale renders neither.
    await waitFor(() => expect(within(row).getByText(/0 out of 10/)).toBeInTheDocument())
    expect(within(row).queryByText(/not rated/)).not.toBeInTheDocument()
  })
})

/**
 * #956 — the header's multi-coder controls do not depend on the progress count.
 *
 * Measured on a 965,917-value survey: selecting nine open-text columns makes
 * `coding-progress` 500 (SQLite's variable ceiling). The gauges, the blind
 * toggle AND the coder badge all rendered inside `progressData &&`, so the
 * whole group vanished — including the page's only statement that colleagues
 * were hidden. The three sibling workbenches never gated either control on data.
 */
describe('#956 — the header survives a progress count that fails or is still loading', () => {
  const TWO_CODERS = [
    { id: 1, username: 'Alice', display_color: null, archived: false },
    { id: 2, username: 'Bob', display_color: null, archived: false },
  ]

  it('a failed count says progress is unavailable, and the blind toggle stays', async () => {
    listCoders.mockResolvedValue(TWO_CODERS)
    progress.mockRejectedValue(new ApiError(500, { detail: 'Internal Server Error' }, {}))
    renderView()

    expect(await screen.findByText('Progress unavailable')).toBeInTheDocument()
    // Blind is the default with two coders; the toggle is its only statement.
    expect(await screen.findByRole('button', { name: /Colleagues hidden/ })).toBeInTheDocument()
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
    expect(screen.queryByText(/texts coded/)).not.toBeInTheDocument()
    // #1629 — a mark does not rest on the count, so its button stays, and says no number.
    expect(screen.getByRole('button', { name: 'Fully coded?' })).toBeInTheDocument()
  })

  it('a count that has not answered yet does not hide the toggle either', async () => {
    // The discriminating case: gating on the count having SETTLED (data or an
    // error) passes the test above and still unmounts the toggle on every key
    // change — including the Reveal press itself, because blind is part of the
    // count's query key.
    listCoders.mockResolvedValue(TWO_CODERS)
    progress.mockReturnValue(new Promise(() => {}))
    renderView()

    expect(await screen.findByRole('button', { name: /Colleagues hidden/ })).toBeInTheDocument()
    expect(screen.queryByText('Progress unavailable')).not.toBeInTheDocument()
  })

  it('a count that never got an answer is asked once more on its own', async () => {
    // Pins the query's `retry` wiring — this harness's client default is
    // `retry: false`, so only the page's own option can produce the second call.
    // One coder, so the key does not move under the test.
    progress
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({ by_column: [], overall_texts: { coded: 1, total: 2 }, overall_records: { coded: 1, total: 2 } })
    renderView()
    // React Query waits 1 s before its first retry.
    expect(await screen.findByRole('button', { name: /^1\/2 texts coded/ }, { timeout: 4000 })).toBeInTheDocument()
  })

  it('a successful count still renders both gauges beside the toggle', async () => {
    listCoders.mockResolvedValue(TWO_CODERS)
    renderView()

    expect(await screen.findByRole('button', { name: '1/2 texts coded, 1 of 2 answers has a code (colleagues hidden)' })).toBeInTheDocument()
    expect(screen.getByRole('progressbar', { name: 'Records coded: 50%' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Colleagues hidden/ })).toBeInTheDocument()
    expect(screen.queryByText('Progress unavailable')).not.toBeInTheDocument()
  })
})

/**
 * #964 — blind mode read an unanswered coder roster as a one-person roster, so a
 * colleague's chips rendered and the server gauge was fetched all-coder.
 */
describe('#964 — while the roster has not answered, colleagues stay hidden', () => {
  const TWO_CODERS = [
    { id: 1, username: 'Alice', display_color: null, archived: false },
    { id: 2, username: 'Bob', display_color: null, archived: false },
  ]
  // Response 101 carries ONLY a colleague's code; 102 carries mine.
  const WITH_COLLEAGUE: TextCodingListResponse = {
    ...PAGE,
    texts: [
      text(101, 'The first response.', {
        applied_code_ids: [8],
        applied_code_details: [{ code_id: 8, user_id: 2, attribution: null, is_universal: false,
                                 magnitude: null, magnitude_conflict: null }],
      }),
      PAGE.texts[1],
    ],
  }

  it.each([
    ['loading', () => listCoders.mockReturnValue(new Promise(() => {}))],
    ['failed', () => listCoders.mockRejectedValue(new Error('network'))],
  ] as const)('roster %s: my chip renders, the colleague\'s does not, and no gauge is fetched', async (_s, arrange) => {
    arrange()
    list.mockResolvedValue(WITH_COLLEAGUE)
    renderView()

    const mine = await findRow(102)
    await waitFor(() => expect(within(mine).getByText('Engagement')).toBeInTheDocument())
    expect(within(await findRow(101)).queryByText('Disruption')).not.toBeInTheDocument()
    // The server-counted gauge waits for a settled scope rather than guessing one.
    expect(progress).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: /Colleagues/ })).not.toBeInTheDocument()
  })

  it.each([
    ['two coders', TWO_CODERS, 1],
    ['one coder', TWO_CODERS.slice(0, 1), undefined],
  ] as const)('a roster that answers late (%s) fetches the gauge ONCE, under the right scope', async (_s, roster, coderId) => {
    let answer!: (v: unknown) => void
    listCoders.mockReturnValue(new Promise(r => { answer = r }))
    renderView()
    await findRow(102)
    expect(progress).not.toHaveBeenCalled()

    answer(roster)
    await waitFor(() => expect(progress).toHaveBeenCalled())
    expect(progress).toHaveBeenCalledTimes(1)
    expect((progress.mock.calls[0][1] as { coder_id?: number }).coder_id).toBe(coderId)
  })

  // Found by #964's review: "View all — N archived" outlived re-blinding.
  it('re-blinding hides an archived colleague\'s chips even after "View all" was switched on', async () => {
    listCoders.mockResolvedValue(TWO_CODERS)
    coderCoverage.mockResolvedValue({
      coders: [{ user_id: 3, username: 'Carla', display_color: null, archived: true, coding_count: 1 }],
      count: 1,
    })
    list.mockResolvedValue({
      ...PAGE,
      texts: [
        text(101, 'The first response.', {
          applied_code_ids: [8],
          applied_code_details: [{ code_id: 8, user_id: 3, attribution: null, is_universal: false,
                                   magnitude: null, magnitude_conflict: null }],
        }),
        PAGE.texts[1],
      ],
    })
    store['mm-blind-revealed-1-1'] = '1'
    renderView()

    fireEvent.click(await screen.findByRole('button', { name: 'Filter codes by coder' }))
    fireEvent.click(await screen.findByRole('button', { name: /View all — 1 archived/ }))
    expect(await screen.findByText(/coded by Carla/)).toBeInTheDocument() // positive control

    fireEvent.click(screen.getByRole('button', { name: /Colleagues shown/ }))
    expect(await screen.findByRole('button', { name: /Colleagues hidden/ })).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText(/coded by Carla/)).not.toBeInTheDocument())
  })
})

/**
 * #961 — nothing on this page claims a list is empty before the list answers.
 *
 * Measured on a large survey (production build): the page opened on "No text
 * columns found in this project." for ~3.4 s, and made the same claim for good
 * when the column list failed. Each case below forces one list to be slow or to
 * fail and asserts the page says THAT, never the empty claim; the "answered and
 * empty" cases are the positive controls that keep the true claims alive.
 */
describe('#961 — no "nothing here" before the lists answer', () => {
  const NO_SELECTION = {
    view_mode: 'by_text', focal_column_ids: [], dataset_filter_ids: null, random_seed: null,
    context_visibility: {}, hide_empty: true, starred_value_ids: [],
    treat_as_empty: [], treat_as_empty_is_default: true,
  }
  const SERVER_ERROR = () => new ApiError(500, { detail: 'Internal Server Error' }, {})

  it('a column list still loading says so — never "No text columns found"', async () => {
    getConfig.mockResolvedValue(NO_SELECTION)
    columns.mockReturnValue(new Promise(() => {}))
    renderView()
    expect(await screen.findByText('Loading text columns…')).toBeInTheDocument()
    expect(screen.queryByText('No text columns found in this project.')).not.toBeInTheDocument()
  })

  it('a FAILED column list says the load failed; Retry asks again and lands focus in the workspace', async () => {
    getConfig.mockResolvedValue(NO_SELECTION)
    columns.mockRejectedValueOnce(SERVER_ERROR())
    // The app's own client default (`retry: 1`), so the page's `retryUnanswered`
    // is what decides — a server that ANSWERED is not asked again on its own.
    renderView({ clientRetry: 1 })

    expect(await screen.findByText('The text columns could not be loaded.')).toBeInTheDocument()
    expect(screen.queryByText('No text columns found in this project.')).not.toBeInTheDocument()
    expect(columns).toHaveBeenCalledTimes(1)

    const retry = screen.getByRole('button', { name: 'Retry' })
    retry.focus()
    fireEvent.click(retry)
    expect(await screen.findByText('Select one or more text columns to begin coding.')).toBeInTheDocument()
    expect(columns).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Coding' })))
  })

  it('an ANSWERED empty column list still says so (positive control)', async () => {
    getConfig.mockResolvedValue(NO_SELECTION)
    columns.mockResolvedValue({ columns: [] })
    renderView()
    expect(await screen.findByText('No text columns found in this project.')).toBeInTheDocument()
  })

  it('a saved selection not restored yet is not "select a column"', async () => {
    getConfig.mockReturnValue(new Promise(() => {}))
    renderView()
    expect(await screen.findByText('Loading your column selection…')).toBeInTheDocument()
    expect(screen.queryByText('Select one or more text columns to begin coding.')).not.toBeInTheDocument()
  })

  it('the responded count waits for the column list rather than reading 0/0', async () => {
    let answer!: (v: unknown) => void
    columns.mockReturnValue(new Promise(r => { answer = r }))
    renderView()
    await findRow(101)  // the saved selection restored; the texts loaded in parallel
    expect(screen.queryByText(/responded/)).not.toBeInTheDocument()

    answer({ columns: [{
      column_id: 10, dataset_id: 1, dataset_name: 'Survey', column_name: 'Q7', column_text: 'Anything else?',
      column_type: 'open_text', sequence_order: 0, total_rows: 2, non_empty_rows: 2, coded_rows: 1,
    }] })
    expect(await screen.findByText('2/2 responded')).toBeInTheDocument()
  })

  it('a FAILED page of texts says the load failed — not "No texts found. Try adjusting your filters."', async () => {
    list.mockRejectedValue(SERVER_ERROR())
    renderView()
    expect(await screen.findByText('The texts could not be loaded.')).toBeInTheDocument()
    expect(screen.queryByText(/No texts found/)).not.toBeInTheDocument()
  })

  it('the code panel says codes are loading — not "No codes yet"', async () => {
    listCodes.mockReturnValue(new Promise(() => {}))
    renderView()
    await findRow(101)
    const panel = screen.getByRole('region', { name: 'Code panel' })
    expect(within(panel).getByText('Loading codes…')).toBeInTheDocument()
    expect(within(panel).queryByText('No codes yet')).not.toBeInTheDocument()
  })
})

describe('undo carries the rating (#868 f) — the text-coding surface', () => {
  it('removing a rated code then Ctrl+Z re-applies WITH the previous rating — a ZERO', async () => {
    renderView()
    fireEvent.click(await findRow(102))
    fireEvent.keyDown(document.body, { key: '1' })  // toggle → remove
    await waitFor(() => expect(removeCode).toHaveBeenCalledWith(1, { dataset_value_id: 102, code_id: 7 }))
    // The undo affordance enables only once the entry is registered (tests/the internal design notes).
    await waitFor(() => expect(screen.getByRole('button', { name: 'Undo' })).toBeEnabled())

    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })

    // `magnitude: 0` in the body: the captured rating. Its absence is the old bug.
    await waitFor(() => expect(applyCode).toHaveBeenCalledWith(1, { dataset_value_id: 102, code_id: 7, magnitude: 0 }))
  })
})

/** #1028 — the server swaps a code-set value and says what it replaced; undo puts it back. */
describe('an apply that REPLACED a value, and its undo (#1028) — the text-coding surface', () => {
  it('Ctrl+Z re-applies the replaced value WITH its rating — a ZERO — and removes nothing', async () => {
    applyCode.mockImplementation(async (_pid: number, body: { code_id: number }) =>
      ({ dataset_value_id: 102, code_id: body.code_id, applied: true,
         replaced_code_ids: body.code_id === 8 ? [7] : body.code_id === 7 ? [8] : [] }))
    renderView()
    fireEvent.click(await findRow(102))  // holds Engagement, rated 0
    fireEvent.keyDown(document.body, { key: '2' })  // Disruption
    await waitFor(() => expect(applyCode).toHaveBeenCalledWith(1, { dataset_value_id: 102, code_id: 8 }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Undo' })).toBeEnabled())

    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(applyCode).toHaveBeenLastCalledWith(1, { dataset_value_id: 102, code_id: 7 }))
    await waitFor(() => expect(setMagnitude).toHaveBeenCalledWith(1, { dataset_value_id: 102, code_id: 7, magnitude: 0 }))
    expect(removeCode).not.toHaveBeenCalled()
  })
})

describe('#1038 (i) — a filter change keeps the old rows, but never as if current', () => {
  it('while the new filter loads: the table is busy, no count is stated, and the line says it is updating', async () => {
    let release!: (v: typeof PAGE) => void
    renderView()
    await findRow(101)
    expect(screen.getByText('All 2 responses loaded')).toBeInTheDocument()
    list.mockReturnValueOnce(new Promise(r => { release = r }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Search responses' }), { target: { value: 'second' } })
    // The debounced search fires the new query; the previous rows are HELD.
    expect(await screen.findByText('Updating for the new filter…')).toBeInTheDocument()
    expect(document.getElementById('text-101')).not.toBeNull()
    expect(document.getElementById('text-101')!.closest('[aria-busy="true"]')).not.toBeNull()
    expect(screen.queryByText('All 2 responses loaded')).toBeNull()
    await act(async () => {
      release({ ...PAGE, texts: [PAGE.texts[1]], total_texts: 1, non_empty_texts: 1 })
    })
    expect(await screen.findByText('All 1 response loaded')).toBeInTheDocument()
    expect(document.getElementById('text-102')!.closest('[aria-busy="true"]')).toBeNull()
  })
})

// ── #1747 / #1755 — past one page, and across columns and records ──────────

const Q2 = {
  column_id: 11, dataset_id: 1, dataset_name: 'Survey', column_name: 'Q8', column_text: 'And another?',
  column_type: 'open_text', sequence_order: 1, total_rows: 2, non_empty_rows: 2, coded_rows: 0,
}
const coded = (id: number, extra: Partial<TextCodingResponse> = {}) => text(id, `Answer ${id}.`, {
  applied_code_ids: [8],
  applied_code_details: [{ code_id: 8, user_id: 1, attribution: null, is_universal: false,
                           magnitude: null, magnitude_conflict: null }],
  ...extra,
})
const page = (texts: TextCodingResponse[], over: Partial<TextCodingListResponse> = {}): TextCodingListResponse => ({
  texts, total_texts: texts.length, non_empty_texts: texts.length, coded_texts: 0,
  total_rows: new Set(texts.map(t => t.dataset_row_id)).size, coded_rows: 0, has_more: false, ...over,
})
async function pressJ() {
  await act(async () => { fireEvent.keyDown(document.body, { key: 'j' }) })
}
function twoColumns(viewMode: 'by_text' | 'by_record' = 'by_text') {
  columns.mockResolvedValue({ columns: [{
    column_id: 10, dataset_id: 1, dataset_name: 'Survey', column_name: 'Q7', column_text: 'Anything else?',
    column_type: 'open_text', sequence_order: 0, total_rows: 2, non_empty_rows: 2, coded_rows: 1,
  }, Q2] })
  getConfig.mockResolvedValue({
    view_mode: viewMode, focal_column_ids: [10, 11], dataset_filter_ids: null, random_seed: null,
    context_visibility: {}, hide_empty: true, starred_value_ids: [],
    treat_as_empty: [], treat_as_empty_is_default: true,
  })
}

describe('#1629 — the "fully coded" button on Text Coding', () => {
  const openPanel = async () => {
    fireEvent.click(await screen.findByRole('button', { name: /texts coded/ }))
    return screen.findByRole('dialog')
  }

  it('every question on screen is listed, each with its own count', async () => {
    twoColumns()
    progress.mockResolvedValue({
      by_column: [{ column_id: 10, coded: 1, total: 2 }, { column_id: 11, coded: 0, total: 3 }],
      overall_texts: { coded: 1, total: 5 }, overall_records: { coded: 1, total: 3 },
    })
    renderView()
    const panel = await openPanel()
    expect((await within(panel).findAllByRole('listitem')).map(li => li.querySelector('div')!.textContent)).toEqual([
      'Q71 of 2 answers coded', 'Q80 of 3 answers coded'])
  })

  it('its jump is offered where there is a list to jump in, and not on Cross-Analysis', async () => {
    progress.mockResolvedValue({
      by_column: [{ column_id: 10, coded: 1, total: 2 }],
      overall_texts: { coded: 1, total: 2 }, overall_records: { coded: 1, total: 2 },
    })
    renderView()
    await findRow(101)
    const jump = { name: 'Show the answer without one' }
    expect(await within(await openPanel()).findByRole('button', jump)).toBeInTheDocument()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', jump))
    await waitFor(async () => expect(await findRow(101)).toHaveAttribute('aria-selected', 'true'))
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Coding' }), { key: 'ArrowRight' })
    expect(await screen.findByText('Cross-analysis panel')).toBeInTheDocument()
    const panel = await openPanel()
    expect(await within(panel).findByRole('button', { name: 'Mark as fully coded' })).toBeInTheDocument()
    expect(within(panel).queryByRole('button', jump)).not.toBeInTheDocument()
  })
})

describe('#1747 — Text Coding\'s `j` never claims more than it walked', () => {
  it('🔴 with only the first page loaded and coded, it says what was walked — never "all coded"', async () => {
    // The second page never answers: the table's end-reached handler asks for it.
    list.mockImplementation((_pid: number, params: { offset?: number }) => (params.offset ?? 0) === 0
      ? Promise.resolve(page([coded(101), coded(102)], { total_texts: 4, has_more: true }))
      : new Promise(() => {}))
    renderView()
    await findRow(101)
    vi.mocked(toast).mockClear()
    await pressJ()
    expect(toast).toHaveBeenCalledWith('No uncoded texts among the 2 of 4 loaded so far.')
    expect(toast).not.toHaveBeenCalledWith(expect.stringMatching(/are coded/))
  })

  it('🔴 with no column chosen, it says to choose one', async () => {
    getConfig.mockResolvedValue({
      view_mode: 'by_text', focal_column_ids: [], dataset_filter_ids: null, random_seed: null,
      context_visibility: {}, hide_empty: true, starred_value_ids: [],
      treat_as_empty: [], treat_as_empty_is_default: true,
    })
    renderView()
    expect(await screen.findByText('Select one or more text columns to begin coding.')).toBeInTheDocument()
    vi.mocked(toast).mockClear()
    await pressJ()
    expect(toast).toHaveBeenCalledWith('Select a text column first.')
  })

  it('POSITIVE CONTROL: everything loaded and coded, one column — the whole-source sentence', async () => {
    list.mockResolvedValue(page([coded(101), coded(102)]))
    renderView()
    await findRow(101)
    vi.mocked(toast).mockClear()
    await pressJ()
    expect(toast).toHaveBeenCalledWith('All texts are coded.')
  })
})

describe('#1755 — By Text pages the column on screen', () => {
  it('🔴 asks for ONE column, and *Next column* asks for the next — its texts on screen, not "No texts found"', async () => {
    twoColumns()
    list.mockImplementation((_pid: number, params: { column_ids: string }) => Promise.resolve(
      params.column_ids === '11'
        ? page([text(201, 'A Q8 answer.', { column_id: 11, column_name: 'Q8' })])
        : page([text(101, 'A Q7 answer.')]),
    ))
    renderView()
    await findRow(101)
    expect(list.mock.calls.map(c => (c[1] as { column_ids: string }).column_ids)).not.toContain('10,11')
    expect(list).toHaveBeenCalledWith(1, expect.objectContaining({ column_ids: '10' }))

    fireEvent.click(screen.getByRole('button', { name: 'Next column' }))
    await findRow(201)
    expect(list).toHaveBeenCalledWith(1, expect.objectContaining({ column_ids: '11' }))
    expect(screen.queryByText(/No texts found/)).toBeNull()
    expect(screen.getByText('All 1 response loaded')).toBeInTheDocument()
  })

  it('🔴 an empty column with no filter set does not blame the filters', async () => {
    list.mockResolvedValue(page([]))
    renderView()
    expect(await screen.findByText('No texts in this column.')).toBeInTheDocument()
    expect(screen.queryByText(/filters/)).toBeNull()
  })

  it('…and with a search set, it says the filters match nothing', async () => {
    renderView()
    await findRow(101)
    list.mockResolvedValue(page([]))
    fireEvent.change(screen.getByRole('textbox', { name: 'Search responses' }), { target: { value: 'zzz' } })
    expect(await screen.findByText('No texts match the filters.')).toBeInTheDocument()
  })
})

// 🔴 #1965 — driven 2026-12-13 (the pre-cut `/ux-audit`, P1, on the example): a strip opened on
// R0002 stayed open on R0004's page and a click there rated R0002. A move to another column or
// record closes it; each case opens the strip first (the positive control).
describe('#1965 — an open rating strip closes when the text it rates leaves the screen', () => {
  const rated = (id: number, extra: Partial<TextCodingResponse> = {}) => text(id, `Answer ${id}.`, {
    applied_code_ids: [7],
    applied_code_details: [{ code_id: 7, user_id: 1, attribution: null, is_universal: false,
                             magnitude: 0, magnitude_conflict: null }],
    ...extra,
  })

  it('By Text: *Next column* closes it, so a digit there rates nothing', async () => {
    twoColumns()
    list.mockImplementation((_pid: number, params: { column_ids: string }) => Promise.resolve(
      params.column_ids === '11'
        ? page([text(201, 'A Q8 answer.', { column_id: 11, column_name: 'Q8' })])
        : page([rated(102)]),
    ))
    renderView()
    fireEvent.click(await findRow(102))
    fireEvent.keyDown(document.body, { key: 'r' })
    await screen.findByTestId('magnitude-strip')
    fireEvent.click(screen.getByRole('button', { name: 'Next column' }))
    await findRow(201)
    expect(screen.queryByTestId('magnitude-strip')).toBeNull()
    fireEvent.keyDown(document.body, { key: '3' })
    await new Promise(r => setTimeout(r, 50))
    expect(setMagnitude).not.toHaveBeenCalled()
  })

  it('By Record: *Next record* closes it', async () => {
    twoColumns('by_record')
    list.mockResolvedValue(page([
      rated(102, { dataset_row_id: 1, row_identifier: 'R1' }),
      text(103, 'Record 1, Q8.', { dataset_row_id: 1, row_identifier: 'R1', column_id: 11, column_name: 'Q8' }),
      text(104, 'Record 2, Q7.', { dataset_row_id: 2, row_identifier: 'R2' }),
      text(105, 'Record 2, Q8.', { dataset_row_id: 2, row_identifier: 'R2', column_id: 11, column_name: 'Q8' }),
    ], { total_texts: 4, total_rows: 2, has_more: false }))
    // ByRecordPanel scrolls the selected card into view; jsdom has no such method.
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
    renderView()
    expect(await screen.findByText('1 of 2')).toBeInTheDocument()
    const card = (await screen.findAllByRole('option')).find(o => o.textContent?.includes('Answer 102.'))
    expect(card, 'record 1’s rated answer is on screen').toBeTruthy()
    fireEvent.click(card!)
    fireEvent.keyDown(document.body, { key: 'r' })
    await screen.findByTestId('magnitude-strip')
    fireEvent.click(screen.getByRole('button', { name: 'Next record' }))
    expect(await screen.findByText('2 of 2')).toBeInTheDocument()
    expect(screen.queryByTestId('magnitude-strip')).toBeNull()
  })

  // 🔴 #2221 — another ANSWER in the same list left it open, and the next number went to the answer before,
  // which here can be off the screen.
  it('🔴 #2221, By Text: another answer chosen closes it, by click and by arrow', async () => {
    renderView()
    const [first, second] = [await findRow(101), await findRow(102)]
    for (const act of [() => fireEvent.click(first), () => fireEvent.keyDown(document.body, { key: 'ArrowUp' })]) {
      fireEvent.click(second)
      fireEvent.keyDown(document.body, { key: 'r' })
      await screen.findByTestId('magnitude-strip')   // positive control
      ;(document.activeElement as HTMLElement | null)?.blur()
      act()
      expect(screen.queryByTestId('magnitude-strip')).toBeNull()
    }
    expect(setMagnitude).not.toHaveBeenCalled()
  })

  it('🔴 #2221, By Record: another answer on the same card closes it', async () => {
    twoColumns('by_record')
    list.mockResolvedValue(page([
      rated(102, { dataset_row_id: 1, row_identifier: 'R1' }),
      text(103, 'Record 1, Q8.', { dataset_row_id: 1, row_identifier: 'R1', column_id: 11, column_name: 'Q8' }),
    ], { total_texts: 2, total_rows: 1, has_more: false }))
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
    renderView()
    expect(await screen.findByText('1 of 1')).toBeInTheDocument()
    const cards = async (words: string) => (await screen.findAllByRole('option')).find(o => o.textContent?.includes(words))!
    fireEvent.click(await cards('Answer 102.'))
    fireEvent.keyDown(document.body, { key: 'r' })
    await screen.findByTestId('magnitude-strip')
    fireEvent.click(await cards('Record 1, Q8.'))
    expect(screen.queryByTestId('magnitude-strip')).toBeNull()
  })

  it('#2221: a search that takes the answer out of the list leaves its scale open; it names it, and rates it', async () => {
    renderView()
    fireEvent.click(await findRow(102))
    fireEvent.keyDown(document.body, { key: 'r' })
    await screen.findByTestId('magnitude-strip')
    list.mockResolvedValue(page([text(101, 'The first response.')]))
    fireEvent.change(screen.getByRole('textbox', { name: 'Search responses' }), { target: { value: 'first' } })
    await waitFor(() => expect(document.getElementById('text-102')).toBeNull())
    const strip = screen.getByTestId('magnitude-strip')
    expect(await within(strip).findByTestId('magnitude-passage')).toHaveTextContent('R102: “The second response.”')
    fireEvent.click(within(strip).getByRole('radio', { name: '3' }))
    await waitFor(() => expect(setMagnitude).toHaveBeenCalledWith(1, expect.objectContaining({ dataset_value_id: 102, code_id: 7, magnitude: 3 })))
  })
})

describe('#1755 — By Record pages by record', () => {
  // Three records, two questions each. Page 1 ends INSIDE record 2.
  const r = (id: number, row: number, column: 10 | 11, extra: Partial<TextCodingResponse> = {}) =>
    text(id, `Record ${row}, ${column === 10 ? 'Q7' : 'Q8'}.`, {
      dataset_row_id: row, row_identifier: `R${row}`, column_id: column,
      column_name: column === 10 ? 'Q7' : 'Q8', ...extra,
    })
  const PAGE1 = page([r(1, 1, 10), r(2, 1, 11), r(3, 2, 10)], { total_texts: 6, total_rows: 3, has_more: true })
  const PAGE2 = page([r(4, 2, 11), r(5, 3, 10), r(6, 3, 11)], { total_texts: 6, total_rows: 3, has_more: false })

  function serve(first = PAGE1, second = PAGE2) {
    list.mockImplementation((_pid: number, params: { offset?: number }) =>
      Promise.resolve((params.offset ?? 0) === 0 ? first : second))
  }

  it('🔴 asks for whole records, counts the selection\'s records, and never shows a cut record', async () => {
    twoColumns('by_record')
    serve()
    renderView()
    expect(await screen.findByText('1 of 3')).toBeInTheDocument()
    expect(list).toHaveBeenCalledWith(1, expect.objectContaining({ column_ids: '10,11', group_by_record: true }))
    // Loading ahead: the last loaded record was cut, so the next page is fetched…
    await waitFor(() => expect(list).toHaveBeenCalledWith(1, expect.objectContaining({ offset: 3 })))
    // …and record 2, now whole, shows BOTH of its answers.
    fireEvent.click(screen.getByRole('button', { name: 'Next record' }))
    expect(await screen.findByText('Record 2, Q8.')).toBeInTheDocument()
    expect(screen.getByText('Record 2, Q7.')).toBeInTheDocument()
    expect(screen.getByText('2 of 3')).toBeInTheDocument()
  })

  it('🔴 `j` opens the record its uncoded text is in', async () => {
    // ByRecordPanel scrolls the selected card into view; jsdom has no such method.
    const scrollIntoView = vi.fn()
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView })
    twoColumns('by_record')
    serve(
      page([coded(1, { dataset_row_id: 1, row_identifier: 'R1' }), coded(2, { dataset_row_id: 1, row_identifier: 'R1', column_id: 11 }),
            r(3, 2, 10), r(4, 2, 11)], { total_texts: 4, total_rows: 2, has_more: false }),
    )
    renderView()
    expect(await screen.findByText('1 of 2')).toBeInTheDocument()
    await pressJ()
    expect(await screen.findByText('2 of 2')).toBeInTheDocument()
    expect(screen.getByText('Record 2, Q7.')).toBeInTheDocument()
  })
})

describe('#1755 review — By Record\'s loading never overrides the researcher', () => {
  const r = (id: number, row: number, column: 10 | 11, extra: Partial<TextCodingResponse> = {}) =>
    text(id, `Record ${row}, ${column === 10 ? 'Q7' : 'Q8'}.`, {
      dataset_row_id: row, row_identifier: `R${row}`, column_id: column,
      column_name: column === 10 ? 'Q7' : 'Q8', ...extra,
    })
  const both = (row: number, extra: Partial<TextCodingResponse> = {}) =>
    [r(row * 10, row, 10, extra), r(row * 10 + 1, row, 11)]
  function deferred<T>() {
    let resolve!: (v: T) => void
    const promise = new Promise<T>(res => { resolve = res })
    return { promise, resolve }
  }
  const offsetOf = (c: unknown[]) => (c[1] as { offset?: number }).offset ?? 0
  // ByRecordPanel scrolls the selected card into view; jsdom has no such method.
  beforeEach(() => {
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
  })

  it('🔴 an apply\'s re-read is never cancelled for a next page — the chip lands, then the page loads', async () => {
    twoColumns('by_record')
    // Ten whole records on the first page, the tenth hidden while more can
    // load, so records 1–9 show and the load-ahead window opens at record 7.
    const recs = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].flatMap(n => both(n))
    const first = page(recs, { total_texts: 24, total_rows: 12, has_more: true })
    const reRead = deferred<TextCodingListResponse>()
    let firstPageCalls = 0
    list.mockImplementation((_pid: number, params: { offset?: number }) => {
      if ((params.offset ?? 0) > 0) return Promise.resolve(page([...both(11), ...both(12)], { total_texts: 24, total_rows: 12 }))
      firstPageCalls += 1
      return firstPageCalls === 1 ? Promise.resolve(first) : reRead.promise
    })
    applyCode.mockResolvedValue({ dataset_value_id: 60, code_id: 8, applied: true })
    renderView()
    expect(await screen.findByText('1 of 12')).toBeInTheDocument()
    for (let i = 0; i < 5; i++) fireEvent.click(screen.getByRole('button', { name: 'Next record' }))
    expect(await screen.findByText('6 of 12')).toBeInTheDocument()     // outside the window
    expect(list.mock.calls.some(c => offsetOf(c) > 0)).toBe(false)
    fireEvent.click(await screen.findByText('Record 6, Q7.'))
    await act(async () => { fireEvent.keyDown(document.body, { key: '2' }) })
    await waitFor(() => expect(applyCode).toHaveBeenCalled())
    await waitFor(() => expect(firstPageCalls).toBe(2))            // the re-read is out
    fireEvent.click(screen.getByRole('button', { name: 'Next record' }))   // into the load-ahead window
    await act(async () => { await new Promise(res => setTimeout(res, 30)) })
    expect(list.mock.calls.some(c => offsetOf(c) > 0)).toBe(false)  // held while the list is read

    const coded = recs.map(t => t.dataset_value_id === 60
      ? { ...t, applied_code_ids: [8], applied_code_details: [{ code_id: 8, user_id: 1, attribution: null,
          is_universal: false, magnitude: null, magnitude_conflict: null }] }
      : t)
    await act(async () => { reRead.resolve(page(coded, { total_texts: 24, total_rows: 12, has_more: true })) })
    await waitFor(() => expect(list.mock.calls.some(c => offsetOf(c) > 0)).toBe(true))  // then the page
    fireEvent.click(screen.getByRole('button', { name: 'Previous record' }))
    expect(await screen.findByText('6 of 12')).toBeInTheDocument()
    const card = screen.getByText('Record 6, Q7.').closest('[role="option"]') as HTMLElement
    expect(within(card).getByText('Disruption')).toBeInTheDocument()
  })

  it('🔴 Previous while a Next waits for its page stays put when the page lands', async () => {
    twoColumns('by_record')
    const second = deferred<TextCodingListResponse>()
    list.mockImplementation((_pid: number, params: { offset?: number }) => (params.offset ?? 0) === 0
      ? Promise.resolve(page([...both(1), ...both(2), r(30, 3, 10)], { total_texts: 6, total_rows: 3, has_more: true }))
      : second.promise)
    renderView()
    expect(await screen.findByText('1 of 3')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Next record' }))
    expect(await screen.findByText('2 of 3')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Next record' }))       // waits for the page
    fireEvent.click(screen.getByRole('button', { name: 'Previous record' }))   // …and changes their mind
    expect(await screen.findByText('1 of 3')).toBeInTheDocument()
    await act(async () => { second.resolve(page([r(31, 3, 11)], { total_texts: 6, total_rows: 3 })) })
    await act(async () => { await new Promise(res => setTimeout(res, 30)) })
    expect(screen.getByText('1 of 3')).toBeInTheDocument()
  })

  it('🔴 a search starts the new list at its first record — it neither pages looking for the old one nor jumps to it when it arrives', async () => {
    twoColumns('by_record')
    list.mockImplementation((_pid: number, params: { offset?: number; search?: string }) => Promise.resolve(
      !params.search
        ? page([...both(1), ...both(2), ...both(3), ...both(9)], { total_texts: 8, total_rows: 4 })
        // The searched list: two whole records, then (loaded ahead) the rest — R9 among them.
        : (params.offset ?? 0) === 0
          ? page([...both(1), ...both(2), r(30, 3, 10)], { total_texts: 12, total_rows: 6, has_more: true })
          : page([r(31, 3, 11), ...both(4), ...both(5), ...both(9)], { total_texts: 12, total_rows: 6 }),
    ))
    renderView()
    expect(await screen.findByText('1 of 4')).toBeInTheDocument()
    for (let i = 0; i < 3; i++) fireEvent.click(screen.getByRole('button', { name: 'Next record' }))
    expect(await screen.findByText('4 of 4')).toBeInTheDocument()            // on R9
    fireEvent.change(screen.getByRole('textbox', { name: 'Search responses' }), { target: { value: 'Record' } })
    expect(await screen.findByText('1 of 6')).toBeInTheDocument()
    // The load-ahead brings R9 in — the view must stay on the first record.
    await waitFor(() => expect(list.mock.calls.filter(c => (c[1] as { search?: string }).search).map(offsetOf)).toEqual([0, 5]))
    await act(async () => { await new Promise(res => setTimeout(res, 30)) })
    expect(screen.getByText('1 of 6')).toBeInTheDocument()
  })

  it('the By Record switch finds the selected text\'s record and keeps the text selected', async () => {
    twoColumns()
    list.mockImplementation((_pid: number, params: { column_ids: string; offset?: number; group_by_record?: boolean }) => {
      if (!params.group_by_record) {
        return Promise.resolve(page([r(10, 1, 10), r(20, 2, 10), r(40, 4, 10)]))
      }
      return Promise.resolve((params.offset ?? 0) === 0
        ? page([...both(1), ...both(2), r(30, 3, 10)], { total_texts: 8, total_rows: 4, has_more: true })
        : page([r(31, 3, 11), ...both(4)], { total_texts: 8, total_rows: 4 }))
    })
    const scrollIntoView = vi.fn()
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView })
    renderView()
    fireEvent.click(await findRow(40))                                   // R4, on page 2 of By Record
    fireEvent.click(screen.getByRole('tab', { name: 'By Record' }))
    expect(await screen.findByText('4 of 4')).toBeInTheDocument()
    expect(screen.getByText('Record 4, Q8.')).toBeInTheDocument()
  })

  it('🔴 `]` from the grid lands back on the grid once the next column answers', async () => {
    twoColumns()
    const q8 = deferred<TextCodingListResponse>()
    list.mockImplementation((_pid: number, params: { column_ids: string }) =>
      params.column_ids === '11' ? q8.promise : Promise.resolve(page([text(101, 'A Q7 answer.')])))
    renderView()
    const row = await findRow(101)
    const grid = row.closest('[role="grid"]') as HTMLElement
    grid.focus()
    await act(async () => { fireEvent.keyDown(grid, { key: ']' }) })
    expect(document.activeElement).toBe(document.body)                    // the grid is a loading line now
    await act(async () => { q8.resolve(page([text(201, 'A Q8 answer.', { column_id: 11 })])) })
    await findRow(201)
    await waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('grid'))
  })

  it('`j` before the saved column selection answers says it is loading — not "select a column"', async () => {
    getConfig.mockReturnValue(new Promise(() => {}))
    renderView()
    expect(await screen.findByText('Loading your column selection…')).toBeInTheDocument()
    vi.mocked(toast).mockClear()
    await pressJ()
    expect(toast).toHaveBeenCalledWith('Your column selection is still loading.')
  })
})

describe('#1760 — Text Coding\'s controls act where they are offered', () => {
  it('CW-9: the row menu’s ✓ code removes it from THAT row, not the whole multi-selection', async () => {
    renderView()
    fireEvent.click(await findRow(101))
    fireEvent.click(await findRow(102), { shiftKey: true })   // 101 + 102 selected
    fireEvent.contextMenu(await findRow(102))                 // 102 holds Engagement (✓)
    fireEvent.keyDown(await screen.findByText('Apply Code'), { key: 'ArrowRight' })
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Engagement/ }))
    await waitFor(() => expect(removeCode).toHaveBeenCalledWith(1, { dataset_value_id: 102, code_id: 7 }))
    // It used to read the old two-text selection: "apply to both", never a removal.
    expect(bulkCode).not.toHaveBeenCalled()
    expect(applyCode).not.toHaveBeenCalled()
  })

  it('CW-16: with no demographic variable and no other text question, both toggles say why and add no column', async () => {
    listDatasetColumns.mockResolvedValue([{ column_type: 'open_text' }])
    renderView()
    await findRow(101)
    const demo = await screen.findByRole('button', { name: 'Demographics — this dataset has no demographic variables — set one in its Variables view' })
    const other = screen.getByRole('button', { name: 'Other texts — this dataset has no other text question' })
    expect(demo).toHaveAttribute('aria-disabled', 'true')
    expect(other).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(demo)
    fireEvent.click(other)
    expect(screen.queryByRole('columnheader', { name: 'Context: Demographics' })).toBeNull()
    expect(screen.queryByRole('columnheader', { name: 'Context: Other texts' })).toBeNull()
  })

  it('CW-16 positive control: a dataset with a demographic variable still adds the column', async () => {
    renderView()
    await findRow(101)
    const demo = await screen.findByRole('button', { name: 'Demographics' })
    expect(demo).not.toHaveAttribute('aria-disabled')
    fireEvent.click(demo)
    expect(await screen.findByRole('columnheader', { name: 'Context: Demographics' })).toBeInTheDocument()
  })
})

// #1766 — a filter change kept the selection, so a chord applied to a text the
// new list did not show (and its undo, reading no details for it, stripped
// coding it already had).
describe('#1766 — a selection holds only the texts the new list shows', () => {
  it('keeps it while the held list still shows it, then drops the text the new list hid and says so — the chord codes only the shown one', async () => {
    const info = vi.spyOn(toast, 'info')
    let release!: (v: typeof PAGE) => void
    renderView()
    fireEvent.click(await findRow(101))
    list.mockReturnValueOnce(new Promise(r => { release = r }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Search responses' }), { target: { value: 'second' } })
    expect(await screen.findByText('Updating for the new filter…')).toBeInTheDocument()
    // The held previous answer still shows the text, so nothing is dropped yet.
    expect(document.getElementById('text-101')).toHaveAttribute('aria-selected', 'true')
    expect(info).not.toHaveBeenCalledWith(expect.stringMatching(/^Deselected/), expect.anything())

    await act(async () => {
      release({ ...PAGE, texts: [PAGE.texts[1]], total_texts: 1, non_empty_texts: 1 })
    })
    await waitFor(() => expect(info).toHaveBeenCalledWith('Deselected 1 hidden text.', expect.objectContaining({ id: HIDDEN_SELECTION_TOAST_ID })))

    fireEvent.click(await findRow(102), { ctrlKey: true })
    ;(document.activeElement as HTMLElement | null)?.blur()
    fireEvent.keyDown(document.body, { key: '2' })   // numeric_id 2 → Disruption
    await waitFor(() => expect(applyCode).toHaveBeenCalledWith(1, { dataset_value_id: 102, code_id: 8 }))
    expect(bulkCode).not.toHaveBeenCalled()
  })

  it('positive control: a text the new list still shows stays selected, and nothing is said', async () => {
    const info = vi.spyOn(toast, 'info')
    renderView()
    fireEvent.click(await findRow(102))
    list.mockResolvedValueOnce({ ...PAGE, texts: [PAGE.texts[1]], total_texts: 1, non_empty_texts: 1 })
    fireEvent.change(screen.getByRole('textbox', { name: 'Search responses' }), { target: { value: 'second' } })
    expect(await screen.findByText('All 1 response loaded')).toBeInTheDocument()
    expect(document.getElementById('text-102')).toHaveAttribute('aria-selected', 'true')
    expect(info).not.toHaveBeenCalledWith(expect.stringMatching(/^Deselected/), expect.anything())
  })
})

/**
 * #1921 — Code Text had no way back to the Data view it was opened from: the Data
 * view's *Code Text* is one click in, and this page offered no link, tab or "back
 * to". The header now links to the Data view of the dataset whose column is on
 * screen, named for it, and follows *Next column* across datasets.
 */
describe('#1921 — the way back to the data', () => {
  function renderWithDataRoute() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return render(
      <QueryClientProvider client={qc}>
        <TooltipProvider>
          <MemoryRouter initialEntries={['/projects/1/datasets/text-coding']}>
            <VirtuosoMockContext.Provider value={{ viewportHeight: 1000, itemHeight: 48 }}>
              <Routes>
                <Route path="/projects/:projectId/datasets/text-coding" element={<TextCodingView />} />
                <Route path="/projects/:projectId/datasets/:datasetId" element={<p>Data view of dataset {'{id}'}</p>} />
              </Routes>
            </VirtuosoMockContext.Provider>
          </MemoryRouter>
        </TooltipProvider>
      </QueryClientProvider>,
    )
  }

  it('🔴 names the dataset and opens its Data view', async () => {
    renderWithDataRoute()
    const back = await screen.findByRole('link', { name: 'Back to Survey data' })
    expect(back).toHaveAttribute('href', '/projects/1/datasets/1')
    expect(back).toHaveTextContent('Survey data')
    fireEvent.click(back)
    expect(await screen.findByText('Data view of dataset {id}')).toBeInTheDocument()
  })

  it('🔴 follows the column on screen into another dataset', async () => {
    columns.mockResolvedValue({ columns: [
      { column_id: 10, dataset_id: 1, dataset_name: 'Survey', column_name: 'Q7', column_text: 'Anything else?',
        column_type: 'open_text', sequence_order: 0, total_rows: 2, non_empty_rows: 2, coded_rows: 1 },
      { column_id: 20, dataset_id: 2, dataset_name: 'Follow-up wave', column_name: 'F2', column_text: 'Since then?',
        column_type: 'open_text', sequence_order: 0, total_rows: 2, non_empty_rows: 2, coded_rows: 0 },
    ] })
    getConfig.mockResolvedValue({
      view_mode: 'by_text', focal_column_ids: [10, 20], dataset_filter_ids: null, random_seed: null,
      context_visibility: {}, hide_empty: true, starred_value_ids: [],
      treat_as_empty: [], treat_as_empty_is_default: true,
    })
    renderWithDataRoute()
    expect(await screen.findByRole('link', { name: 'Back to Survey data' })).toHaveAttribute('href', '/projects/1/datasets/1')
    fireEvent.click(screen.getByRole('button', { name: 'Next column' }))
    const back = await screen.findByRole('link', { name: 'Back to Follow-up wave data' })
    expect(back).toHaveAttribute('href', '/projects/1/datasets/2')
  })

  it('says nothing before the column list answers', async () => {
    let answer: (v: unknown) => void = () => {}
    columns.mockReturnValue(new Promise(r => { answer = r }))
    renderWithDataRoute()
    await screen.findByRole('tab', { name: 'Coding' })
    expect(screen.queryByRole('link', { name: /^Back to/ })).toBeNull()
    answer({ columns: [{
      column_id: 10, dataset_id: 1, dataset_name: 'Survey', column_name: 'Q7', column_text: 'Anything else?',
      column_type: 'open_text', sequence_order: 0, total_rows: 2, non_empty_rows: 2, coded_rows: 1,
    }] })
    expect(await screen.findByRole('link', { name: 'Back to Survey data' })).toBeInTheDocument()
  })
})

/**
 * #1892 — the toolbar's *Main view* and *View mode* tablists ignored the arrow keys and made
 * every tab its own Tab stop (the 12-06e `/ux-audit`, CONFIRMED live; name-sweep run 20 read
 * no `tabindex` on any of the four tabs). Both are the house `SegmentedControl` now.
 *
 * Keys are pressed ON the focused tab — where a real keydown lands — so they also bubble to the
 * page's window listeners, which must not act on them too.
 */
describe('#1892 — Text Coding\'s two tablists follow the arrow keys', () => {
  const tab = (name: string) => screen.getByRole('tab', { name })
  const r = (id: number, row: number, column: 10 | 11) =>
    text(id, `Record ${row}, ${column === 10 ? 'Q7' : 'Q8'}.`, {
      dataset_row_id: row, row_identifier: `R${row}`, column_id: column,
      column_name: column === 10 ? 'Q7' : 'Q8',
    })
  const both = (row: number) => [r(row * 10, row, 10), r(row * 10 + 1, row, 11)]
  beforeEach(() => {
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
  })

  it('each list is ONE Tab stop, on its selected tab', async () => {
    renderView()
    await findRow(101)
    expect(screen.getByRole('tablist', { name: 'Main view' })).toBeInTheDocument()
    expect(screen.getByRole('tablist', { name: 'View mode' })).toBeInTheDocument()
    expect(tab('Coding')).toHaveAttribute('tabindex', '0')
    expect(tab('Cross-Analysis')).toHaveAttribute('tabindex', '-1')
    expect(tab('By Text')).toHaveAttribute('tabindex', '0')
    expect(tab('By Record')).toHaveAttribute('tabindex', '-1')
  })

  it('both lists size their tabs to their labels — at equal width the toolbar wraps a line more at 640 px (#880)', async () => {
    // Technique only: jsdom computes no layout. The measurement is in `tabWidth`'s docblock.
    renderView()
    await findRow(101)
    for (const name of ['Main view', 'View mode']) {
      expect(screen.getByRole('tablist', { name }).style.gridTemplateColumns, name).toBe('repeat(2, auto)')
    }
  })

  it('Main view: ArrowRight opens Cross-Analysis with focus on its tab, and the tab names the panel shown', async () => {
    renderView()
    await findRow(101)
    expect(tab('Coding')).toHaveAttribute('aria-controls', 'cv-panel-coding')
    expect(screen.getByRole('tabpanel', { name: 'Coding' })).toHaveAttribute('id', 'cv-panel-coding')

    act(() => tab('Coding').focus())
    fireEvent.keyDown(tab('Coding'), { key: 'ArrowRight' })
    await waitFor(() => expect(document.activeElement).toBe(tab('Cross-Analysis')))
    expect(tab('Cross-Analysis')).toHaveAttribute('aria-selected', 'true')
    expect(await screen.findByText('Cross-analysis panel')).toBeInTheDocument()
    // The tab → panel relation points only at what is mounted (#1892's dangling id).
    expect(tab('Cross-Analysis')).toHaveAttribute('aria-controls', 'cv-panel-analysis')
    expect(tab('Coding')).not.toHaveAttribute('aria-controls')
    expect(screen.getByRole('tabpanel', { name: 'Cross-Analysis' })).toHaveAttribute('id', 'cv-panel-analysis')
    // View mode belongs to the Coding view, and goes with it.
    expect(screen.queryByRole('tablist', { name: 'View mode' })).toBeNull()

    fireEvent.keyDown(tab('Cross-Analysis'), { key: 'Home' })
    await waitFor(() => expect(document.activeElement).toBe(tab('Coding')))
    expect(await screen.findByRole('tabpanel', { name: 'Coding' })).toBeInTheDocument()
  })

  it('View mode: ArrowRight to By Record finds the selected text\'s record, as a click does', async () => {
    twoColumns()
    list.mockImplementation((_pid: number, params: { offset?: number; group_by_record?: boolean }) => {
      if (!params.group_by_record) {
        return Promise.resolve(page([r(10, 1, 10), r(20, 2, 10), r(40, 4, 10)]))
      }
      return Promise.resolve((params.offset ?? 0) === 0
        ? page([...both(1), ...both(2), r(30, 3, 10)], { total_texts: 8, total_rows: 4, has_more: true })
        : page([r(31, 3, 11), ...both(4)], { total_texts: 8, total_rows: 4 }))
    })
    renderView()
    fireEvent.click(await findRow(40))                                   // R4, on page 2 of By Record
    act(() => tab('By Text').focus())
    fireEvent.keyDown(tab('By Text'), { key: 'ArrowRight' })
    await waitFor(() => expect(document.activeElement).toBe(tab('By Record')))
    expect(tab('By Record')).toHaveAttribute('aria-selected', 'true')
    expect(await screen.findByText('4 of 4')).toBeInTheDocument()
    expect(screen.getByText('Record 4, Q8.')).toBeInTheDocument()

    // ArrowLeft goes back to By Text, focus with it.
    fireEvent.keyDown(tab('By Record'), { key: 'ArrowLeft' })
    await waitFor(() => expect(document.activeElement).toBe(tab('By Text')))
    expect(tab('By Text')).toHaveAttribute('aria-selected', 'true')
  })

  it('a click still switches each list (positive control)', async () => {
    renderView()
    await findRow(101)
    fireEvent.click(tab('Cross-Analysis'))
    expect(await screen.findByText('Cross-analysis panel')).toBeInTheDocument()
    fireEvent.click(tab('Coding'))
    fireEvent.click(await screen.findByRole('tab', { name: 'By Record' }))
    expect(tab('By Record')).toHaveAttribute('aria-selected', 'true')
  })
})

/**
 * #1945 — By Text's and By Record's arrow keys stand down for a key aimed at ANOTHER control.
 *
 * Both views keep a private `window` listener beside the shared hook, and neither asked where
 * focus was: measured on a scratch install (2026-12-12c), ArrowDown on the focused *By Text* tab,
 * on the Codebook slide-out's Close button and on the coder menu's button each moved the
 * selection, so the next chord coded an answer the researcher had not picked; By Record's
 * listener cancelled an ArrowDown aimed at its tab. Both now take the hook's vertical gates
 * (#784, #789): `defaultPrevented`, then `focusIsOnAnotherControl`. The positive controls are
 * the two entries #789 measured — focus on `<body>` and on the list itself — which must still
 * move the selection, or the guard passes by breaking the feature.
 *
 * `fireEvent` returns false when the event was cancelled: a key stood down for is not.
 */
describe('#1945 — the views\' arrow keys leave a key aimed at another control alone', () => {
  const tab = (name: string) => screen.getByRole('tab', { name })
  const selectedRows = () => [...document.querySelectorAll('[aria-selected="true"]')]
    .map(el => el.id)
    .filter(id => id.startsWith('text-'))
  beforeEach(() => {
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
  })

  describe('By Text', () => {
    it('ArrowDown on the focused View mode tab selects nothing and is not cancelled', async () => {
      renderView()
      await findRow(101)
      act(() => tab('By Text').focus())
      expect(fireEvent.keyDown(tab('By Text'), { key: 'ArrowDown' })).toBe(true)
      expect(selectedRows()).toEqual([])
    })

    it('ArrowDown on a toolbar button selects nothing', async () => {
      renderView()
      await findRow(101)
      const button = screen.getByRole('button', { name: 'Codebook' })
      act(() => button.focus())
      expect(fireEvent.keyDown(button, { key: 'ArrowDown' })).toBe(true)
      expect(selectedRows()).toEqual([])
    })

    it('a key something else already claimed is left alone', async () => {
      renderView()
      await findRow(101)
      // `<body>` is not a control, so only the `defaultPrevented` gate can stand this down.
      const claim = (e: KeyboardEvent) => e.preventDefault()
      document.body.addEventListener('keydown', claim)
      try {
        fireEvent.keyDown(document.body, { key: 'ArrowDown' })
        expect(selectedRows()).toEqual([])
      } finally {
        document.body.removeEventListener('keydown', claim)
      }
    })

    it('positive control: with nothing focused, ArrowDown selects the first answer (first arrival)', async () => {
      renderView()
      await findRow(101)
      expect(fireEvent.keyDown(document.body, { key: 'ArrowDown' })).toBe(false)
      await waitFor(() => expect(selectedRows()).toEqual(['text-101']))
    })

    it('positive control: from the focused grid, ArrowDown moves to the next answer', async () => {
      renderView()
      fireEvent.click(await findRow(101))
      await waitFor(() => expect(selectedRows()).toEqual(['text-101']))
      const grid = screen.getByRole('grid')
      act(() => grid.focus())
      expect(fireEvent.keyDown(grid, { key: 'ArrowDown' })).toBe(false)
      await waitFor(() => expect(selectedRows()).toEqual(['text-102']))
    })
  })

  describe('By Record', () => {
    const r = (id: number, row: number, column: 10 | 11) =>
      text(id, `Record ${row}, ${column === 10 ? 'Q7' : 'Q8'}.`, {
        dataset_row_id: row, row_identifier: `R${row}`, column_id: column,
        column_name: column === 10 ? 'Q7' : 'Q8',
      })
    const selectedCards = () => screen.queryAllByRole('option', { selected: true }).map(o => o.textContent)
    beforeEach(() => {
      twoColumns('by_record')
      list.mockResolvedValue(page([r(10, 1, 10), r(11, 1, 11), r(20, 2, 10), r(21, 2, 11)]))
    })

    async function firstCardSelected() {
      renderView()
      await screen.findByText('Record 1, Q8.')
      // With nothing focused, ArrowDown picks the record's first answer (the positive control).
      fireEvent.keyDown(document.body, { key: 'ArrowDown' })
      await waitFor(() => expect(selectedCards()).toEqual([expect.stringContaining('Record 1, Q7.')]))
    }

    it('ArrowDown on the focused View mode tab leaves the selection where it was, uncancelled', async () => {
      await firstCardSelected()
      act(() => tab('By Record').focus())
      expect(fireEvent.keyDown(tab('By Record'), { key: 'ArrowDown' })).toBe(true)
      expect(selectedCards()).toEqual([expect.stringContaining('Record 1, Q7.')])
    })

    it('a key something else already claimed is left alone', async () => {
      await firstCardSelected()
      const claim = (e: KeyboardEvent) => e.preventDefault()
      document.body.addEventListener('keydown', claim)
      try {
        fireEvent.keyDown(document.body, { key: 'ArrowDown' })
        expect(selectedCards()).toEqual([expect.stringContaining('Record 1, Q7.')])
      } finally {
        document.body.removeEventListener('keydown', claim)
      }
    })

    it('positive control: with nothing focused, ArrowDown moves to the record\'s next answer', async () => {
      await firstCardSelected()
      fireEvent.keyDown(document.body, { key: 'ArrowDown' })
      await waitFor(() => expect(selectedCards()).toEqual([expect.stringContaining('Record 1, Q8.')]))
    })
  })
})
