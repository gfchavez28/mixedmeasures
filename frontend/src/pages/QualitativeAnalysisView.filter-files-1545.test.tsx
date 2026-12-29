/**
 * #1545 (1.6.0) — every file the analysis page writes under the participant filter says so: the
 * client's files (Frequencies, Quote Board) on their scope line, the server's (Co-occurrence,
 * Source Data, Comparison) by handing the route the panel's description of the
 * values as `participant_filter_label` beside the ids. Run through the REAL hook, panel and page
 * wiring; the fixture and harness are `QualitativeAnalysisView.filter-state-1537.test.tsx`'s.
 * The comparison view's own door: `RelationshipsPanel.filter-label-1545.test.tsx`. The server's
 * half of each file: `backend/tests/test_participant_filter_files_1545.py`.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { TooltipProvider } from '@/components/ui/tooltip'
import { PARTICIPANT_FILTER_RULE } from '@/lib/participant-filter'
import { COMPARISON_NEEDS_COMPARE_BY } from '@/lib/qual-comparison'
import { resetTriedCacheForTests, triedStorageKey } from '@/lib/groupings-tried'

const frequencies = vi.fn()
const demographicFilters = vi.fn()
const codedSegments = vi.fn((..._a: unknown[]) => Promise.resolve())
const codeCooccurrence = vi.fn()
const sourceFrequenciesCsv = vi.fn()
const demographicComparisonCsv = vi.fn()
const exportCodeFrequenciesCsv = vi.fn((..._a: unknown[]) => Promise.resolve())
const createMaterial = vi.fn()
const listCoders = vi.fn()
// The page's other reads that carry the filter; they never answer — only whether they are ASKED matters.
const sourceFrequencies = vi.fn((..._a: unknown[]) => new Promise(() => {}))
const demographicComparison = vi.fn((..._a: unknown[]) => new Promise(() => {}))
const listQuoted = vi.fn((..._a: unknown[]) => new Promise(() => {}))

const CODE = {
  id: 601, project_id: 1, numeric_id: 2, name: 'A', description: null, color: null,
  is_universal: false, is_active: true, created_at: '', updated_at: '',
  usage_count: 0, category_id: null, category_name: null, category_color: null, category_order: null,
}
/** #1758: a second ticked code — with ONE the Co-occurrence CSV waits for another (no 1×1 file). */
const CODE_B = { ...CODE, id: 602, numeric_id: 3, name: 'B' }
const OPTIONS = [
  { subtype: 'group', label: 'Group', values: [
    { value: 'X', participant_ids: [501], count: 1 }, { value: 'Y', participant_ids: [502], count: 1 },
  ] },
  { subtype: 'site', label: 'Site', values: [
    { value: 'North', participant_ids: [501], count: 1 }, { value: 'South', participant_ids: [502], count: 1 },
  ] },
]
const material = (id: number, name: string, participantIds: number[]) => ({
  id, collection_id: 7, material_type: 'qualitative_descriptives', auto_name: name, custom_name: null,
  display_order: id, source_tab: 'descriptives', created_at: '', has_missing_refs: false, missing_refs: [],
  config: { tab: 'descriptives', source: 'all', participant_ids: participantIds },
})

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  const never = () => new Promise(() => {})
  return {
    ...actual,
    codesApi: { ...actual.codesApi, list: () => Promise.resolve({ codes: [CODE, CODE_B], total: 2 }) },
    categoriesApi: { ...actual.categoriesApi, list: () => Promise.resolve({ categories: [] }) },
    conversationsApi: { ...actual.conversationsApi, list: () => Promise.resolve({ conversations: [], total: 0 }) },
    documentsApi: { ...actual.documentsApi, list: () => Promise.resolve([]) },
    observationsApi: { ...actual.observationsApi, list: () => Promise.resolve([]) },
    materialsApi: {
      ...actual.materialsApi,
      list: () => Promise.resolve({ collections: [{ id: 7, project_id: 1, name: 'Materials', display_order: 0, created_at: '', material_count: 2 }] }),
      get: () => Promise.resolve({
        id: 7, project_id: 1, name: 'Materials', display_order: 0, created_at: '',
        materials: [material(1, 'Saved under Group Y', [502]), material(2, 'Saved unfiltered', [])],
      }),
      createMaterial: (...a: unknown[]) => createMaterial(...a),
    },
    authApi: { ...actual.authApi, listCoders: (...a: unknown[]) => listCoders(...a) },
    excerptsApi: { ...actual.excerptsApi, listQuoted: (...a: unknown[]) => listQuoted(...a) },
    exportApi: {
      ...actual.exportApi,
      codedSegments: (...a: unknown[]) => codedSegments(...a),
      codeCooccurrence: (...a: unknown[]) => codeCooccurrence(...a),
      sourceFrequenciesCsv: (...a: unknown[]) => sourceFrequenciesCsv(...a),
      demographicComparisonCsv: (...a: unknown[]) => demographicComparisonCsv(...a),
    },
    codeAnalysisApi: {
      ...actual.codeAnalysisApi,
      frequencies: (...a: unknown[]) => frequencies(...a),
      textColumnsWithCoding: () => Promise.resolve([]),
      demographicFilters: (...a: unknown[]) => demographicFilters(...a),
      consensusStatus: () => Promise.resolve({ exists: false, stale_count: 0 }),
      coderCoverage: () => Promise.resolve({ coders: [], count: 0 }),
      machineAgreement: never,
      sourceFrequencies: (...a: unknown[]) => sourceFrequencies(...a),
      demographicComparison: (...a: unknown[]) => demographicComparison(...a),
      saturation: never,
    },
  }
})
vi.mock('@/lib/code-frequencies-export', async () => {
  const actual = await vi.importActual<typeof import('@/lib/code-frequencies-export')>('@/lib/code-frequencies-export')
  return { ...actual, exportCodeFrequenciesCsv: (...a: unknown[]) => exportCodeFrequenciesCsv(...a) }
})
const quoteBoardScopes: (string | null)[] = []
vi.mock('@/components/qualitative-analysis/QuoteBoardView', () => ({
  default: (props: { fileScope: string | null }) => {
    quoteBoardScopes.push(props.fileScope)
    return <div data-testid="quote-board-stub" />
  },
}))
vi.mock('@/layouts/ProjectLayout', () => ({
  useProjectLayout: () => ({ projectId: 1, openCodebook: vi.fn(), setBreadcrumbLabel: vi.fn() }),
}))
vi.mock('@/lib/auth-context', () => ({
  useAuth: () => ({ user: { id: 1, username: 'Alice' }, refreshAuth: vi.fn() }),
}))

import QualitativeAnalysisView from './QualitativeAnalysisView'

const ALICE = { id: 1, username: 'Alice', display_color: null, archived: false }

function LocationProbe() {
  const location = useLocation()
  return <output data-testid="location">{location.search}</output>
}

let queryClient: QueryClient
function renderPage(query = '') {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        {/* A query naming its own tab must not follow a default one: `get('tab')` reads the first. */}
        <MemoryRouter initialEntries={[`/projects/1/analysis/qualitative?${query.includes('tab=') ? '' : 'tab=descriptives&'}codes=601,602${query}`]}>
          <Routes>
            <Route
              path="/projects/:projectId/analysis/qualitative"
              element={<><QualitativeAnalysisView /><LocationProbe /></>}
            />
          </Routes>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  )
}

/** The applied filter: the URL's `pids`. */
const pids = () => new URLSearchParams(screen.getByTestId('location').textContent ?? '').get('pids')

async function toggleFilters() {
  fireEvent.click(await screen.findByRole('button', { name: /^Filters/ }))
}
async function choose(variable: string, value: string) {
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${variable}(, \\d+ chosen)?$`) }))
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${value} \\(`) }))
  fireEvent.mouseDown(document.body)  // close the list, as a click outside does
}

class NoopResizeObserver { observe() {} unobserve() {} disconnect() {} }

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', NoopResizeObserver)
  const store: Record<string, string> = {}
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => (k in store ? store[k] : null),
      setItem: (k: string, v: string) => { store[k] = String(v) },
      removeItem: (k: string) => { delete store[k] },
      clear: () => {},
    },
  })
  vi.clearAllMocks()
  quoteBoardScopes.length = 0
  listCoders.mockResolvedValue([ALICE])
  // Code A counts 5 unfiltered and 1 under any filter — so a whole-project count is visible.
  frequencies.mockImplementation((_pid: unknown, params?: { participant_ids?: string }) => Promise.resolve({
    frequencies: [{ code_id: 601, segment_count: params?.participant_ids ? 1 : 5, text_count: 0 }],
    total_coded_segments: 1, total_coded_texts: 0,
  }))
  demographicFilters.mockResolvedValue({ filters: OPTIONS, conversations: [] })
})

afterEach(cleanup)


const FILTERED = `Scope: participant filter: Group: Y (1 participant). ${PARTICIPANT_FILTER_RULE}`
const scopeOf = (call: unknown[] | undefined) => (call?.[1] as { scope?: string | null } | undefined)?.scope

async function openExports() {
  fireEvent.click(await screen.findByRole('button', { name: 'Exports' }))
}

/** #1758 (AL-16): the header's button and the Exports list's are both *Frequencies CSV* now —
 *  two doors to one file — so each test names which it presses. */
const exportsList = () => within(screen.getByRole('button', { name: 'Exports' }).parentElement!)
const headerFrequencies = () => {
  const list = exportsList().getByRole('button', { name: 'Frequencies CSV' })
  const others = screen.getAllByRole('button', { name: 'Frequencies CSV' }).filter(b => b !== list)
  expect(others).toHaveLength(1)
  return others[0]
}

describe('#1545 — every file written under the filter says so', () => {
  it('chosen values: each of the five Exports doors names them', async () => {
    renderPage('&docs=201&groupBy=group')
    await toggleFilters()
    await choose('Group', 'Y')
    await waitFor(() => expect(pids()).toBe('502'))
    await openExports()

    fireEvent.click(exportsList().getByRole('button', { name: 'Frequencies CSV' }))
    await waitFor(() => expect(exportCodeFrequenciesCsv).toHaveBeenCalledTimes(1))
    expect(scopeOf(exportCodeFrequenciesCsv.mock.calls[0])).toBe(FILTERED)

    fireEvent.click(screen.getByRole('button', { name: 'Co-occurrence CSV' }))
    expect(codeCooccurrence).toHaveBeenCalledTimes(1)
    expect((codeCooccurrence.mock.calls[0][1] as { participant_ids?: string }).participant_ids).toBe('502')
    expect(codeCooccurrence.mock.calls[0][2]).toBe('Group: Y')

    fireEvent.click(screen.getByRole('button', { name: 'Source Data CSV' }))
    expect(sourceFrequenciesCsv).toHaveBeenCalledTimes(1)
    expect(sourceFrequenciesCsv.mock.calls[0][1]).toMatchObject({ participant_ids: '502', participant_filter_label: 'Group: Y' })

    fireEvent.click(screen.getByRole('button', { name: 'Comparison CSV' }))
    expect(demographicComparisonCsv).toHaveBeenCalledTimes(1)
    expect(demographicComparisonCsv.mock.calls[0][1]).toMatchObject({ participant_ids: '502', participant_filter_label: 'Group: Y' })
  })

  it('the header’s Frequencies CSV writes the same line', async () => {
    renderPage('&docs=201')
    await toggleFilters()
    await choose('Group', 'Y')
    await waitFor(() => expect(pids()).toBe('502'))
    await openExports()
    fireEvent.click(headerFrequencies())
    await waitFor(() => expect(exportCodeFrequenciesCsv).toHaveBeenCalledTimes(1))
    expect(scopeOf(exportCodeFrequenciesCsv.mock.calls[0])).toBe(FILTERED)
  })

  it('the Quote Board is handed the line for its file', async () => {
    renderPage('&tab=quoteboard')
    await toggleFilters()
    await choose('Group', 'Y')
    await waitFor(() => expect(pids()).toBe('502'))
    await waitFor(() => expect(quoteBoardScopes[quoteBoardScopes.length - 1]).toBe(FILTERED))
  })

  it('a list from a link (no values, D124): the count alone, and no label is sent', async () => {
    renderPage('&docs=201&groupBy=group&pids=502')
    await waitFor(() => expect(pids()).toBe('502'))
    await openExports()
    fireEvent.click(exportsList().getByRole('button', { name: 'Frequencies CSV' }))
    await waitFor(() => expect(exportCodeFrequenciesCsv).toHaveBeenCalledTimes(1))
    expect(scopeOf(exportCodeFrequenciesCsv.mock.calls[0]))
      .toBe(`Scope: participant filter: 1 participant. ${PARTICIPANT_FILTER_RULE}`)
    fireEvent.click(screen.getByRole('button', { name: 'Source Data CSV' }))
    expect(sourceFrequenciesCsv.mock.calls[0][1]).toMatchObject({ participant_ids: '502' })
    expect((sourceFrequenciesCsv.mock.calls[0][1] as Record<string, string>).participant_filter_label).toBeUndefined()
  })

  it('POSITIVE CONTROL: no filter, no line and no label', async () => {
    renderPage('&docs=201&groupBy=group')
    await openExports()
    fireEvent.click(exportsList().getByRole('button', { name: 'Frequencies CSV' }))
    await waitFor(() => expect(exportCodeFrequenciesCsv).toHaveBeenCalledTimes(1))
    expect(scopeOf(exportCodeFrequenciesCsv.mock.calls[0])).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Co-occurrence CSV' }))
    expect(codeCooccurrence.mock.calls[0][2]).toBeUndefined()
    fireEvent.click(screen.getByRole('button', { name: 'Source Data CSV' }))
    expect(sourceFrequenciesCsv.mock.calls[0][1]).not.toHaveProperty('participant_filter_label')
  })
})

// #1842 (a) — name-sweep run 18 (2026-11-27l): with no *Compare By*, *Comparison CSV* was
// `button "Comparison CSV" disableable disabled` with no description and no tab stop, beside
// *Co-occurrence CSV*, which says why it waits. Now the sibling's shape (#754).
describe('#1842 (a) — Comparison CSV says why it waits for a Compare By', () => {
  it('no Compare By: focusable, aria-disabled, described by the reason, and its press asks for nothing', async () => {
    renderPage('&docs=201')
    await openExports()
    const door = exportsList().getByRole('button', { name: 'Comparison CSV' })
    expect(door).not.toBeDisabled()
    expect(door).toHaveAttribute('aria-disabled', 'true')
    expect(door).toHaveAccessibleDescription(COMPARISON_NEEDS_COMPARE_BY)
    fireEvent.click(door)
    expect(demographicComparisonCsv).not.toHaveBeenCalled()
  })

  it('POSITIVE CONTROL: with a Compare By it is live, says nothing, and writes the file', async () => {
    renderPage('&docs=201&groupBy=group')
    await openExports()
    const door = exportsList().getByRole('button', { name: 'Comparison CSV' })
    expect(door).not.toHaveAttribute('aria-disabled')
    expect(door).toHaveAccessibleDescription('')
    expect(screen.queryByText(COMPARISON_NEEDS_COMPARE_BY)).toBeNull()
    fireEvent.click(door)
    expect(demographicComparisonCsv).toHaveBeenCalledTimes(1)
  })

  it('#1607 E-2: the menu\'s door sends the visit as it stands at the click, this grouping marked', async () => {
    resetTriedCacheForTests()
    sessionStorage.setItem(triedStorageKey(1, 1, 'qualitative-comparison'), JSON.stringify({
      groupings: [{ token: 'a:role', name: 'Role' }, { token: 'a:group', name: 'Group' }], variables: [] }))
    try {
      renderPage('&docs=201&groupBy=group')
      await openExports()
      fireEvent.click(exportsList().getByRole('button', { name: 'Comparison CSV' }))
      const sent = (demographicComparisonCsv.mock.calls[0][1] as Record<string, string>).groupings_tried
      expect(JSON.parse(sent)).toEqual({ groupings: ['Role', 'Group'], current: 'Group', variables: null })
    } finally {
      sessionStorage.clear()
      resetTriedCacheForTests()
    }
  })
})

// #1357 LIVE-07 — a column chosen as the groups reaches every read and file the page makes, by id.
describe('#1357 LIVE-07 — the page groups by a column', () => {
  const body = (call: unknown[] | undefined) => (call?.[1] ?? {}) as Record<string, unknown>
  const last = (fn: { mock: { calls: unknown[][] } }) => fn.mock.calls[fn.mock.calls.length - 1]

  it('the comparison asks by `group_by_column_id`, and the page’s Comparison CSV writes it', async () => {
    renderPage('&tab=relationships&relView=comparisons&docs=201&groupCol=91')
    await waitFor(() => expect(demographicComparison).toHaveBeenCalled())
    expect(body(last(demographicComparison))).toMatchObject({ group_by_column_id: 91 })
    expect('group_by_subtype' in body(last(demographicComparison))).toBe(false)
    await openExports()
    fireEvent.click(exportsList().getByRole('button', { name: 'Comparison CSV' }))
    expect(demographicComparisonCsv).toHaveBeenCalledTimes(1)
    expect(demographicComparisonCsv.mock.calls[0][1]).toMatchObject({ group_by_column_id: '91' })
    expect('group_by_subtype' in (demographicComparisonCsv.mock.calls[0][1] as object)).toBe(false)
  })

  it('the bar chart asks by it too — and no other Descriptives chart does', async () => {
    renderPage('&chart=bar&docs=201&groupCol=91')
    await waitFor(() => expect(sourceFrequencies).toHaveBeenCalled())
    expect(body(last(sourceFrequencies))).toMatchObject({ group_by_column_id: 91 })
    cleanup()
    sourceFrequencies.mockClear()
    renderPage('&chart=heatmap&docs=201&groupCol=91')
    await waitFor(() => expect(sourceFrequencies).toHaveBeenCalled())
    expect('group_by_column_id' in body(last(sourceFrequencies))).toBe(false)
  })
})
