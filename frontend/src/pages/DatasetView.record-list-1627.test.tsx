/**
 * #1627 (D436–D445) — the Data grid sorted and searched; #2114 and #2115 — one page per dataset.
 *
 * 🔴 The fake server is STATEFUL and never sorts by itself: it answers a list from the records as they
 * are when it is asked, so a refetch that made the list again would move a record on screen. Its order
 * of "Flat" before "Low" is alphabetical on purpose where the page's is not (`ORDER` below): the page
 * must draw what the server said.
 */
import { useLayoutEffect } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation, useNavigate, type NavigateFunction } from 'react-router'
import { ApiError } from '@/lib/api/client'
import type { DatasetColumn, DatasetDataRow } from '@/lib/api'

const api = vi.hoisted(() => ({
  getData: vi.fn(), recordList: vi.fn(), getDomainScores: vi.fn(), updateValue: vi.fn(), createRow: vi.fn(), rowPosition: vi.fn(),
}))
const scope = vi.hoisted(() => ({ coderScope: undefined as string | undefined, scopeReady: true }))
const toasts = vi.hoisted(() => ({ info: vi.fn(), success: vi.fn(), error: vi.fn() }))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    DATASET_PAGE_SIZE: 5,  // 200 in the app: a page is drawn whole, and jsdom takes seconds over one
    datasetsApi: { ...actual.datasetsApi, ...api },
    domainsApi: { ...actual.domainsApi, list: vi.fn(async () => ({ domains: [] })) },
  }
})
vi.mock('@/layouts/ProjectLayout', () => ({ useProjectLayout: () => ({ projectId: 1, setBreadcrumbLabel: () => {} }) }))
vi.mock('@/hooks/useBlindScope', () => ({ useBlindScope: () => scope }))
vi.mock('@/lib/theme-context', () => ({ useTheme: () => ({ isDark: false }) }))
vi.mock('sonner', () => ({ toast: toasts }))

import DatasetView from './DatasetView'

// ── The server ───────────────────────────────────────────────────────────────

const LEVEL = 7001, SCORE = 7002
const ORDER = ['Low', 'Flat', 'High']
interface Held { id: number; level: string; identifier: string | null }
let sets: Record<number, Held[]>
const column = (id: number, name: string, source: string) => ({
  id, column_code: name, column_name: name, column_text: name, column_type: 'nominal', source,
  display_order: id, sequence_order: id, stale: false, recode_definitions: [], scale_labels: null, scale_values: null,
}) as unknown as DatasetColumn
let columns: DatasetColumn[]

function serve() {
  api.recordList.mockImplementation(async (_p: number, did: number, view: { sort: number | null; descending: boolean; find: string }) => {
    if (view.sort !== null && !columns.some(c => c.id === view.sort)) {
      throw new ApiError(404, { detail: { message: 'That variable is not in this dataset.', variables: [view.sort] } }, {})
    }
    const rows = sets[did].filter(r => !view.find || r.level.toLowerCase().includes(view.find.toLowerCase()))
    if (view.sort !== null) rows.sort((a, b) => (ORDER.indexOf(a.level) - ORDER.indexOf(b.level)) * (view.descending ? -1 : 1))
    return rows.map(r => r.id)
  })
  api.getData.mockImplementation(async (_p: number, did: number, page: { offset: number; rowIds: string | null; find: string }) => {
    const all = sets[did]
    const asked = page.rowIds === null ? all.slice(page.offset, page.offset + 5)
      : page.rowIds.split(',').flatMap(id => all.filter(r => r.id === Number(id)))
    return {
      dataset: { id: did, name: `Set ${did}`, source: null }, columns, total_rows: all.length, offset: page.offset, limit: 5,
      linked_participants: {}, withheld_rating_columns: 0,
      rows: asked.map((r): DatasetDataRow => ({
        id: r.id, participant_id: null, participant_display_name: null, row_identifier: r.identifier,
        record_number: r.identifier ? null : all.indexOf(r) + 1, submitted_at: null,
        values: { [LEVEL]: { id: r.id * 10, value_text: r.level, value_numeric: null }, [SCORE]: { id: r.id * 10 + 1, value_text: '1', value_numeric: 1 } },
        found: page.find && r.level.toLowerCase().includes(page.find.toLowerCase()) ? { column_ids: [LEVEL], record: false, participant: false } : null,
      })),
    }
  })
  api.getDomainScores.mockResolvedValue({ domain_scores: [], withheld_rating_variables: 0 })
  api.updateValue.mockImplementation(async (_p: number, did: number, cell: number, body: { value_text: string | null }) => {
    sets[did].find(r => r.id * 10 === cell)!.level = body.value_text ?? ''
    return {}
  })
}

// ── The page ─────────────────────────────────────────────────────────────────

let client: QueryClient, go: NavigateFunction, at: string
function Address() {
  const l = useLocation(), navigate = useNavigate()
  useLayoutEffect(() => { at = l.pathname + l.search; go = navigate })
  return null
}
function open(path: string) {
  client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, retry: 1, retryDelay: 0 } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Address />
        <Routes>
          <Route path="/projects/:projectId/datasets/:datasetId" element={<DatasetView />} />
          <Route path="*" element={<p>elsewhere</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}
const labels = () => [...document.querySelectorAll('tr[data-row-id] th')].map(th => th.textContent)
const levels = () => [...document.querySelectorAll<HTMLTableRowElement>('tr[data-row-id]')].map(r => r.cells[2].textContent)
const shows = (want: (string | null)[]) => waitFor(() => expect(labels()).toEqual(want))
const heading = (name: string) => screen.getByRole('columnheader', { name })
const box = () => screen.getByRole('textbox', { name: 'Find in these records' })
const settled = () => waitFor(() => expect(client.isFetching()).toBe(0))
async function menu(name: string) {
  fireEvent.keyDown(within(heading(name)).getByRole('button', { name: `Sort or edit ${name}` }), { key: 'Enter' })
  return screen.findByRole('menu')
}
async function pick(name: string, item: string | RegExp) {
  fireEvent.click(within(await menu(name)).getByRole(typeof item === 'string' ? 'menuitemradio' : 'menuitem', { name: item }))
}
async function edit(row: number, value: string) {
  const cell = document.querySelectorAll<HTMLTableRowElement>('tr[data-row-id]')[row].cells[2]
  fireEvent.click(cell)
  const input = await within(cell).findByRole('textbox')
  fireEvent.change(input, { target: { value } })
  fireEvent.keyDown(input, { key: 'Enter' })
}

let store: Record<string, string>
beforeEach(() => {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
  Element.prototype.scrollIntoView = vi.fn()
  store = {}
  Object.defineProperty(window, 'localStorage', { configurable: true, value: {
    getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = String(v) },
    removeItem: (k: string) => { delete store[k] }, clear: () => { store = {} },
  } })
  scope.coderScope = undefined
  columns = [column(LEVEL, 'Level', 'manual'), column(SCORE, 'Score', 'imported')]
  sets = {
    1: [['A', 'High'], ['B', 'Flat'], ['C', 'Low'], ['D', 'Flat']].map(([identifier, level], i) => ({ id: 10 + i, identifier, level })),
    2: Array.from({ length: 12 }, (_, i) => ({ id: 1000 + i, identifier: `L${i + 1}`, level: 'Low' })),
  }
  vi.clearAllMocks()
  serve()
})
afterEach(cleanup)

describe('another dataset is another page', () => {
  it('#2114: a later page of a long dataset, then a short one: its records are shown', async () => {
    open('/projects/1/datasets/2')
    await waitFor(() => expect(labels()[0]).toBe('L1'))
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(labels()[0]).toBe('L6'))
    act(() => { void go('/projects/1/datasets/1') })
    await shows(['A', 'B', 'C', 'D'])
    expect(screen.queryByText(/No records yet/)).toBeNull()
  })

  it('#2115: each dataset keeps its own column widths', async () => {
    store['dataset-col-widths-1'] = JSON.stringify({ [LEVEL]: 240 })
    store['dataset-col-widths-2'] = JSON.stringify({ [LEVEL]: 90 })
    open('/projects/1/datasets/2')
    await waitFor(() => expect(labels()[0]).toBe('L1'))
    act(() => { void go('/projects/1/datasets/1') })
    await shows(['A', 'B', 'C', 'D'])
    expect(document.querySelector(`col[data-col-id="${LEVEL}"]`)).toHaveStyle({ width: '240px' })
    expect(JSON.parse(store['dataset-col-widths-1'])).toEqual({ [LEVEL]: 240 })
  })
})

describe('the list', () => {
  it('a heading sorts, says so, and its arrow turns the order round', async () => {
    open('/projects/1/datasets/1')
    await shows(['A', 'B', 'C', 'D'])
    expect(document.querySelector('[aria-sort]')).toBeNull()
    await pick('Level', 'Sort ascending')
    await shows(['C', 'B', 'D', 'A'])
    expect(heading('Level')).toHaveAttribute('aria-sort', 'ascending')
    expect(document.querySelectorAll('[aria-sort]')).toHaveLength(1)
    expect(at).toBe(`/projects/1/datasets/1?sort=${LEVEL}`)
    fireEvent.click(screen.getByRole('button', { name: 'Turn the order round: Level' }))
    await shows(['A', 'B', 'D', 'C'])
    expect(at).toBe(`/projects/1/datasets/1?sort=${LEVEL}&desc=1`)
    await pick('Score', 'Original order')
    await shows(['A', 'B', 'C', 'D'])
    expect(at).toBe('/projects/1/datasets/1')
  })

  it('🔴 a record that is changed stays in its place through every refetch, until Update', async () => {
    open(`/projects/1/datasets/1?sort=${LEVEL}`)
    await shows(['C', 'B', 'D', 'A'])
    expect(screen.queryByRole('button', { name: 'Update' })).toBeNull()
    await edit(0, 'High')
    await waitFor(() => expect(levels()[0]).toBe('High'))
    await settled()
    // The two broad refreshes: the grid's own key, and the one a participant link sends (every `dataset…` key).
    await act(() => client.invalidateQueries({ queryKey: ['dataset-data', 1, 1] }))
    await act(() => client.invalidateQueries({ predicate: q => String(q.queryKey[0]).startsWith('dataset') }))
    await settled()
    expect(labels()).toEqual(['C', 'B', 'D', 'A'])
    expect(api.recordList).toHaveBeenCalledTimes(1)
    expect(screen.getByText(/1 changed/)).toHaveTextContent('1 changed since this list was made')
    fireEvent.click(screen.getByRole('button', { name: 'Update' }))
    await shows(['B', 'D', 'A', 'C'])
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Update' })).toBeNull())
  })

  it('a cell opened and left as it was is no change', async () => {
    open(`/projects/1/datasets/1?sort=${LEVEL}`)
    await shows(['C', 'B', 'D', 'A'])
    await edit(0, 'Low')
    await waitFor(() => expect(within(document.querySelectorAll<HTMLTableRowElement>('tr[data-row-id]')[1].cells[2]).getByRole('textbox')).toBeInTheDocument())
    await settled()
    expect(api.updateValue).not.toHaveBeenCalled()  // nor is it sent (#2225)
    expect(screen.queryByRole('button', { name: 'Update' })).toBeNull()
  })

  it('a record deleted by somebody else leaves the list; one added by somebody else is offered', async () => {
    open(`/projects/1/datasets/1?sort=${LEVEL}`)
    await shows(['C', 'B', 'D', 'A'])
    sets[1] = sets[1].filter(r => r.identifier !== 'B')
    await act(() => client.invalidateQueries({ queryKey: ['dataset-data', 1, 1] }))
    await shows(['C', 'D', 'A'])
    expect(screen.getAllByRole('status')[0]).toHaveTextContent('3 records')
    sets[1].push({ id: 99, identifier: 'E', level: 'Low' })
    await act(() => client.invalidateQueries({ queryKey: ['dataset-data', 1, 1] }))
    await waitFor(() => expect(screen.getAllByRole('status')[0]).toHaveTextContent('3 of 4 records'))
    fireEvent.click(screen.getByRole('button', { name: 'Update' }))
    await shows(['C', 'E', 'D', 'A'])
  })

  it('a new record goes at the end of a sorted list', async () => {
    api.createRow.mockImplementation(async () => {
      sets[1].push({ id: 99, identifier: 'E', level: 'Low' })
      return { row_id: 99, row_identifier: 'E', index: 4, offset: 0, limit: 5, total_rows: 5 }
    })
    open(`/projects/1/datasets/1?sort=${LEVEL}`)
    await shows(['C', 'B', 'D', 'A'])
    fireEvent.keyDown(screen.getByRole('button', { name: 'Add' }), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Add record' }))
    await shows(['C', 'B', 'D', 'A', 'E'])
    expect(api.recordList).toHaveBeenCalledTimes(1)
  })

  it('another question opens at its beginning; Go to # counts along the list', async () => {
    open(`/projects/1/datasets/2?sort=${LEVEL}`)
    await waitFor(() => expect(labels()).toHaveLength(5))
    fireEvent.change(screen.getByRole('textbox', { name: 'Go to record number' }), { target: { value: '12' } })
    fireEvent.click(screen.getByRole('button', { name: 'Go' }))
    await waitFor(() => expect(labels()).toHaveLength(2))
    fireEvent.click(screen.getByRole('button', { name: 'Turn the order round: Level' }))
    await waitFor(() => expect(screen.getByRole('navigation', { name: 'Record pages' })).toHaveTextContent('Records 1–5 of 12'))
  })

  it('a record opened by a link is shown in the dataset’s own order, unsearched', async () => {
    api.rowPosition.mockResolvedValue({ row_id: 12, index: 2, offset: 0, limit: 5, total_rows: 4 })
    open(`/projects/1/datasets/1?sort=${LEVEL}&find=flat`)
    await shows(['B', 'D'])
    act(() => { void go(`/projects/1/datasets/1?row=12&sort=${LEVEL}`) })
    await shows(['A', 'B', 'C', 'D'])
    await waitFor(() => expect(document.querySelector('.dataset-found-flash')).toHaveTextContent('C'))
    expect(at).toBe('/projects/1/datasets/1')
    expect(box()).toHaveValue('')
  })

  it('a sort by a variable that is not there is dropped, and the page says so; the search stays', async () => {
    open('/projects/1/datasets/1?sort=999&find=flat')
    await shows(['B', 'D'])
    expect(at).toBe('/projects/1/datasets/1?find=flat')
    expect(toasts.info.mock.calls[0][0]).toMatch(/is not in this dataset/)
  })

  it('while blind the list is asked under the viewer’s scope, and another scope’s is never shown meanwhile', async () => {
    const page = open(`/projects/1/datasets/1?sort=${LEVEL}`)
    await shows(['C', 'B', 'D', 'A'])
    scope.coderScope = '5'
    let answer: (ids: number[]) => void = () => {}
    api.recordList.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
    act(() => { void go(`/projects/1/datasets/1?sort=${LEVEL}&desc=1`) })
    await waitFor(() => expect(api.recordList).toHaveBeenLastCalledWith(1, 1, expect.objectContaining({ sort: LEVEL }), '5', expect.anything()))
    expect(document.querySelector('[aria-sort]')).toBeNull()
    act(() => answer([13, 12]))
    await shows(['D', 'C'])
    page.unmount()
  })

  it('a list that could not be made says so, with a way to every record', async () => {
    api.recordList.mockRejectedValue(new ApiError(500, {}, {}))
    open(`/projects/1/datasets/1?sort=${LEVEL}`)
    expect(await screen.findByRole('alert')).toHaveTextContent('The records could not be sorted, searched or filtered.')
    fireEvent.click(screen.getByRole('button', { name: 'Show every record' }))
    await shows(['A', 'B', 'C', 'D'])
  })

  it('#2237: a search that failed leaves no count of the search before it, while Retry runs either', async () => {
    open('/projects/1/datasets/1?find=flat')
    await shows(['B', 'D'])
    const count = () => screen.getAllByRole('status')[0]
    expect(count()).toHaveTextContent('2 of 4 records')
    api.recordList.mockRejectedValue(new ApiError(500, {}, {}))
    fireEvent.change(box(), { target: { value: 'low' } })
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be sorted, searched or filtered')
    expect(count()).toHaveTextContent(/^4 records$/)
    let answer!: (ids: number[]) => void
    api.recordList.mockImplementation(() => new Promise(resolve => { answer = resolve }))
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(answer).toBeDefined())
    expect(count()).toHaveTextContent(/^4 records$/)
    act(() => answer([12]))
    await shows(['C'])
    expect(count()).toHaveTextContent('1 of 4 records')
  })
})

describe('find', () => {
  it('shows the records that hold the words, marks the cells and counts them', async () => {
    open('/projects/1/datasets/1')
    await shows(['A', 'B', 'C', 'D'])
    fireEvent.change(box(), { target: { value: 'flat' } })
    await shows(['B', 'D'])
    expect(screen.getAllByRole('status')[0]).toHaveTextContent('2 of 4 records')
    const cells = document.querySelectorAll<HTMLTableRowElement>('tr[data-row-id]')[0].cells
    expect(cells[2].className).toMatch(/bg-amber-200!/)
    expect(cells[3].className).not.toMatch(/bg-amber-200!/)
  })

  it('a sort chosen before the pause is over keeps the words', async () => {
    open('/projects/1/datasets/1')
    await shows(['A', 'B', 'C', 'D'])
    fireEvent.change(box(), { target: { value: 'l' } })
    fireEvent.blur(box())
    await pick('Level', 'Sort descending')
    await waitFor(() => expect(Object.fromEntries(new URLSearchParams(at.split('?')[1])))
      .toEqual({ sort: String(LEVEL), desc: '1', find: 'l' }))
    await shows(['B', 'D', 'C'])
  })

  it('nothing found is said of the search, never as an empty dataset, and the way out keeps the keyboard', async () => {
    open('/projects/1/datasets/1?find=zzz')
    expect(await screen.findByText(/No records match/)).toHaveTextContent('No records match “zzz”.')
    expect(screen.queryByText(/No records yet/)).toBeNull()
    box().getClientRects = () => [{}] as unknown as DOMRectList  // jsdom lays nothing out
    fireEvent.click(screen.getAllByRole('button', { name: 'Clear the search' }).slice(-1)[0])
    await shows(['A', 'B', 'C', 'D'])
    expect(box()).toHaveFocus()
    expect(box()).toHaveValue('')
  })

  it.each([['Enter', box], ['F2', box], ['Enter', () => screen.getByRole('textbox', { name: 'Go to record number' })]] as const)(
    '🔴 %s typed in a field never opens the selected cell’s editor', async (key, field) => {
      open('/projects/1/datasets/2')
      await waitFor(() => expect(labels()[0]).toBe('L1'))
      const cell = document.querySelectorAll<HTMLTableRowElement>('tr[data-row-id]')[0].cells[2]
      fireEvent.focus(cell)
      act(() => field().focus())
      fireEvent.keyDown(field(), { key })
      expect(within(cell).queryByRole('textbox')).toBeNull()
      // Positive control: from the cell itself the same press edits.
      act(() => cell.focus())
      fireEvent.keyDown(cell, { key })
      expect(await within(cell).findByRole('textbox')).toBeInTheDocument()
    })
})

describe('the heading', () => {
  it('a record with no ID keeps its number wherever a sort puts it', async () => {
    sets[1][2].identifier = null
    open(`/projects/1/datasets/1?sort=${LEVEL}`)
    await shows(['R3', 'B', 'D', 'A'])
  })

  it('both doors offer the same items', async () => {
    open('/projects/1/datasets/1')
    await shows(['A', 'B', 'C', 'D'])
    const all = (m: HTMLElement) => [...m.querySelectorAll('[role^="menuitem"]')].map(i => i.textContent)
    const arrow = all(await menu('Level'))
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    fireEvent.contextMenu(heading('Level'))
    expect(all(await screen.findByRole('menu'))).toEqual(arrow)
    expect(arrow).toEqual(['Sort ascending', 'Sort descending', 'Original order', 'Filter…', 'Edit name, label and type…',
      'Edit in the Variables view', 'Show in participant profile', 'Delete variable…'])
  })

  it('🔴 Edit name… opens the editor once the menu has gone, and Esc gives the keyboard back to the arrow', async () => {
    open('/projects/1/datasets/1')
    await shows(['A', 'B', 'C', 'D'])
    await pick('Level', /Edit name/)
    const editor = await screen.findByRole('dialog', { name: /Column editor: Level/ })
    await waitFor(() => expect(within(editor).getByRole('textbox', { name: 'Edit column name' })).toHaveFocus())
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    fireEvent.keyDown(editor, { key: 'Escape' })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sort or edit Level' })).toHaveFocus())
  })

  // React hands a click in the menu up to the heading's clickable area, which opened the column editor
  // for a moment: the editor took the keyboard, and gave it to the arrow, under the dialog.
  it.each([
    ['Sort ascending', 'menuitemradio'], ['Show in participant profile', 'menuitem'], ['Delete variable…', 'menuitem'],
  ])('🔴 #2230: %s in the arrow’s menu is no click on the heading', async (name, role) => {
    open('/projects/1/datasets/1')
    await shows(['A', 'B', 'C', 'D'])
    const item = within(await menu('Level')).getByRole(role, { name })
    let editor = false
    const watch = new MutationObserver(() => { editor ||= document.querySelector('[aria-label^="Column editor"]') !== null })
    watch.observe(document.body, { childList: true, subtree: true })
    fireEvent.click(item)
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    await act(() => new Promise<void>(resolve => { setTimeout(resolve, 200) }))
    watch.disconnect()
    expect(editor).toBe(false)
  })

  it('a click on the heading itself still opens the editor (control)', async () => {
    open('/projects/1/datasets/1')
    await shows(['A', 'B', 'C', 'D'])
    fireEvent.click(within(heading('Level')).getAllByText('Level')[0])
    expect(await screen.findByRole('dialog', { name: /Column editor: Level/ })).toBeInTheDocument()
  })

  it('🔴 #2230: the dialog of Delete variable… has the keyboard, and Esc gives it back to the arrow', async () => {
    open('/projects/1/datasets/1')
    await shows(['A', 'B', 'C', 'D'])
    await pick('Level', /^Delete variable/)
    const dialog = await screen.findByRole('alertdialog')
    const hasIt = () => expect(dialog).toContainElement(document.activeElement as HTMLElement)
    await waitFor(hasIt)
    await act(() => new Promise<void>(resolve => { setTimeout(resolve, 200) }))
    hasIt()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sort or edit Level' })).toHaveFocus())
  })
})
