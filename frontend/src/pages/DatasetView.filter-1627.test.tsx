/**
 * #1627, session 2 (D439, D441, D443–D445) — the Data grid's filter, on the page.
 *
 * 🔴 The fake server is STATEFUL and reads the filter as the real one does (`record_list.read_filters`), so
 * a choice sent in another spelling narrows nothing here either. It counts each answer from the records
 * as they are when it is asked.
 */
import { useLayoutEffect } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation, useNavigate, type NavigateFunction } from 'react-router'
import { ApiError } from '@/lib/api/client'
import type { DatasetColumn, DatasetDataRow } from '@/lib/api'

const api = vi.hoisted(() => ({
  getData: vi.fn(), recordList: vi.fn(), recordFilter: vi.fn(), getDomainScores: vi.fn(), updateValue: vi.fn(),
}))
const bulkTypeUpdate = vi.hoisted(() => vi.fn())
const scope = vi.hoisted(() => ({ coderScope: undefined as string | undefined, scopeReady: true }))
const toasts = vi.hoisted(() => ({ info: vi.fn(), success: vi.fn(), error: vi.fn() }))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    datasetsApi: { ...actual.datasetsApi, ...api },
    recodeApi: { ...actual.recodeApi, bulkTypeUpdate },
    domainsApi: { ...actual.domainsApi, list: vi.fn(async () => ({ domains: [] })) },
  }
})
vi.mock('@/layouts/ProjectLayout', () => ({ useProjectLayout: () => ({ projectId: 1, setBreadcrumbLabel: () => {} }) }))
vi.mock('@/hooks/useBlindScope', () => ({ useBlindScope: () => scope }))
vi.mock('@/lib/theme-context', () => ({ useTheme: () => ({ isDark: false }) }))
vi.mock('sonner', () => ({ toast: toasts }))

import { LONGEST_QUESTION } from '@/lib/record-view'
import DatasetView from './DatasetView'

// A whole page is drawn for each case: beside other work, one second (the default) is not always enough.
configure({ asyncUtilTimeout: 4000 })
vi.setConfig({ testTimeout: 20_000 })

// ── The server ───────────────────────────────────────────────────────────────

const SCHOOL = 7001, SCORE = 7002, GONE = 999
interface Held { id: number; identifier: string; school: string; score: string; linked?: boolean }
let records: Held[]
let columns: DatasetColumn[]
/** Which answers the filter's request leaves off its list, as past the first 200. */
let unlisted: string[]
const column = (id: number, name: string, column_type: string, source: string) => ({
  id, column_code: name, column_name: name, column_text: name, column_type, source, display_order: id, sequence_order: id,
  stale: false, recode_definitions: [], scale_labels: null, scale_values: null,
}) as unknown as DatasetColumn
const cell = (r: Held, of: string) => (of === String(SCHOOL) ? r.school : r.score)

function passes(r: Held, filters: string[]) {
  const by = new Map<string, string[]>()
  for (const part of filters) { const dot = part.indexOf('.'); by.set(part.slice(0, dot), [...by.get(part.slice(0, dot)) ?? [], part.slice(dot + 1)]) }
  return [...by].every(([of, choices]) => {
    if (of === 'participant') return choices.includes(r.linked ? 'linked' : 'unlinked')
    const text = cell(r, of), end = (kind: string) => choices.find(c => c.startsWith(`${kind}.`))?.slice(kind.length + 1)
    const from = end('from'), to = end('to')
    return choices.includes(`is.${text}`) || (text === '' && choices.includes('blank'))
      || (text !== '' && (from !== undefined || to !== undefined) && Number(text) >= Number(from ?? -Infinity) && Number(text) <= Number(to ?? Infinity))
  })
}

function serve() {
  api.recordList.mockImplementation(async (_p: number, _d: number, view: { sort: number | null; find: string; filters: string[] }) => {
    const used = [view.sort, ...view.filters.map(f => Number(f.split('.')[0]))].filter(id => id !== null && !Number.isNaN(id)) as number[]
    const gone = used.filter(id => !columns.some(c => c.id === id))
    if (gone.length > 0) throw new ApiError(404, { detail: { message: 'That variable is not in this dataset.', variables: gone } }, {})
    return records.filter(r => passes(r, view.filters) && (!view.find || r.school.toLowerCase().includes(view.find))).map(r => r.id)
  })
  api.recordFilter.mockImplementation(async (_p: number, _d: number, variable: number | null, find: string) => {
    const none = { answers: [], different: 0, missing: [], missing_different: 0, blank: 0, not_a_number: 0, lowest: null, highest: null, linked: 0, not_linked: 0 }
    if (variable === null) { const linked = records.filter(r => r.linked).length; return { ...none, offers: 'participant', linked, not_linked: records.length - linked } }
    const texts = records.map(r => cell(r, String(variable))), blank = texts.filter(t => t === '').length
    if (variable === SCORE) return { ...none, offers: 'range', blank, lowest: 1, highest: 40 }
    const all = [...new Set(texts)].filter(t => t !== '' && t.toLowerCase().includes(find)).sort()
    const answers = all.filter(t => !unlisted.includes(t)).map(text => ({ text, count: texts.filter(t => t === text).length }))
    return { ...none, offers: 'answers', answers, different: all.length, blank }
  })
  api.getData.mockImplementation(async (_p: number, _d: number, page: { offset: number; rowIds: string | null }) => ({
    dataset: { id: 1, name: 'Set 1', source: null }, columns, total_rows: records.length, offset: page.offset, limit: 200,
    linked_participants: {}, withheld_rating_columns: 0,
    rows: (page.rowIds === null ? records : page.rowIds.split(',').flatMap(id => records.filter(r => r.id === Number(id)))).map((r): DatasetDataRow => ({
      id: r.id, participant_id: null, participant_display_name: null, row_identifier: r.identifier, record_number: null, submitted_at: null,
      values: { [SCHOOL]: { id: r.id * 10, value_text: r.school, value_numeric: null }, [SCORE]: { id: r.id * 10 + 1, value_text: r.score, value_numeric: null } },
      found: null,
    })),
  }))
  api.getDomainScores.mockResolvedValue({ domain_scores: [], withheld_rating_variables: 0 })
  api.updateValue.mockImplementation(async (_p: number, _d: number, id: number, body: { value_text: string | null }) => {
    records.find(r => r.id * 10 === id)!.school = body.value_text ?? ''
    return {}
  })
  bulkTypeUpdate.mockImplementation(async (_p: number, _d: number, ids: number[], type: string) => {
    columns = columns.map(c => (ids.includes(c.id) ? { ...c, column_type: type } : c))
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
const inAddress = () => new URLSearchParams(at.split('?')[1]).getAll('filter')
const HERE = '/projects/1/datasets/1'
async function open(path = HERE) {
  client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, retry: 1, retryDelay: 0 } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Address />
        <Routes><Route path="/projects/:projectId/datasets/:datasetId" element={<DatasetView />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await screen.findByRole('columnheader', { name: 'School' })
}
const labels = () => [...document.querySelectorAll('tr[data-row-id] th')].map(th => th.textContent)
const shows = (want: string) => waitFor(() => expect(labels().join('')).toBe(want))
const count = () => screen.getAllByRole('status')[0]
const heading = (name: string) => screen.getByRole('columnheader', { name })
const arrow = (name: string) => within(heading(name)).getByRole('button', { name: `Sort or edit ${name}` })
const panel = () => screen.findByRole('dialog', { name: 'Find and filter' })
const tick = async (name: RegExp | string) => within(await panel()).findByRole('checkbox', { name })
async function filterBy(name: string) {
  fireEvent.keyDown(arrow(name), { key: 'Enter' })
  fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Filter…' }))
  const opened = await panel()
  await within(opened).findAllByRole('checkbox')
  return opened
}
const openByButton = async () => { fireEvent.click(screen.getByRole('button', { name: /Filter/ })); return panel() }
const type = (box: HTMLElement, value: string) => fireEvent.change(box, { target: { value } })

beforeEach(() => {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
  Element.prototype.scrollIntoView = vi.fn()
  let store: Record<string, string> = {}
  Object.defineProperty(window, 'localStorage', { configurable: true, value: {
    getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = String(v) },
    removeItem: (k: string) => { delete store[k] }, clear: () => { store = {} },
  } })
  scope.coderScope = undefined
  unlisted = []
  columns = [column(SCHOOL, 'School', 'nominal', 'manual'), column(SCORE, 'Score', 'numeric', 'imported')]
  records = [
    { id: 10, identifier: 'A', school: 'Franklin', score: '1', linked: true }, { id: 11, identifier: 'B', school: 'Frankin', score: '15' },
    { id: 12, identifier: 'C', school: 'Garfield', score: '40' }, { id: 13, identifier: 'D', school: 'Garfield', score: '' },
  ]
  vi.clearAllMocks()
  serve()
})
afterEach(cleanup)

describe('ticking answers', () => {
  it('shows the records with any of them, counts them, marks that heading alone, and keeps them in the address', async () => {
    await open()
    await filterBy('School')
    fireEvent.click(await tick('Frankin, 1 record'))
    await shows('B')
    expect(count()).toHaveTextContent('1 of 4 records')
    expect(within(heading('School')).getByText('Filtered')).toBeInTheDocument()
    expect(within(heading('Score')).queryByText('Filtered')).toBeNull()
    fireEvent.click(await tick('Franklin, 1 record'))
    await shows('AB')
    expect(inAddress()).toEqual([`${SCHOOL}.as.nominal`, `${SCHOOL}.is.Frankin`, `${SCHOOL}.is.Franklin`])
    expect(api.recordList).toHaveBeenLastCalledWith(
      1, 1, expect.objectContaining({ filters: [`${SCHOOL}.is.Frankin`, `${SCHOOL}.is.Franklin`] }), undefined, expect.anything())
    fireEvent.click(await tick(/^Franklin/))
    fireEvent.click(await tick(/^Frankin/))
    await shows('ABCD')
    expect(at).toBe(HERE)
    expect(screen.queryByText('Filtered')).toBeNull()
  })

  it('two ticks made before the page has caught up both count', async () => {
    await open()
    await filterBy('School')
    const [first, second] = [await tick(/^Frankin,/), await tick(/^Garfield/)]
    act(() => { first.click(); second.click() })
    await shows('BCD')
  })

  it('every filter counts, and Clear all takes them off and keeps the keyboard', async () => {
    await open(`${HERE}?filter=${SCHOOL}.is.Garfield&filter=${SCORE}.blank`)
    await shows('D')
    const opened = await openByButton()
    expect(within(opened).getByRole('button', { name: /^School/ })).toHaveTextContent('Garfield')
    fireEvent.click(within(opened).getByRole('button', { name: 'Clear all' }))
    await shows('ABCD')
    expect(within(opened).getByRole('button', { name: 'Filter by a variable' })).toHaveFocus()
  })

  it('says that nothing else changes', async () => {
    await open()
    expect(await openByButton()).toHaveTextContent('Changes what you see here, not your analyses or exports.')
  })

  it('one Tab stop, and the arrows move among the answers', async () => {
    await open()
    const opened = await filterBy('School')
    const all = within(opened).getAllByRole('checkbox')
    expect(all.map(x => x.tabIndex)).toEqual([0, -1, -1, -1])
    act(() => all[0].focus())
    fireEvent.keyDown(all[0], { key: 'ArrowDown' })
    expect(all[1]).toHaveFocus()
    expect(all.map(x => x.tabIndex)).toEqual([-1, 0, -1, -1])
    fireEvent.keyDown(all[1], { key: 'End' })
    expect(all[3]).toHaveFocus()
    expect(all[3]).toHaveAccessibleName('Blank, 0 records')
    fireEvent.keyDown(all[3], { key: 'ArrowDown' })
    expect(all[3]).toHaveFocus()
  })

  it('the Participant column: linked, or not', async () => {
    await open()
    const opened = await openByButton()
    fireEvent.keyDown(within(opened).getByRole('button', { name: 'Filter by a variable' }), { key: 'Enter' })
    const menu = await screen.findByRole('menu')
    // 🔴 D445: what is offered is this grid's own columns; one a blind viewer may not see is not among them.
    expect(within(menu).getAllByRole('menuitem').map(i => i.textContent)).toEqual(['Participant', 'School', 'Score'])
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Participant' }))
    await waitFor(() => expect(within(opened).getByRole('button', { name: 'Participant' })).toHaveFocus())
    fireEvent.click(await tick('Not linked, 3 records'))
    await shows('BCD')
    expect(heading('Participant Filtered')).toBeInTheDocument()
  })
})

describe('a number', () => {
  it('from and to, each asked after a pause; what is not a number is said and never asked', async () => {
    await open()
    const opened = await filterBy('Score')
    const [from, to] = [within(opened).getByRole('textbox', { name: 'From, Score' }), within(opened).getByRole('textbox', { name: 'to, Score' })]
    expect([from, to].map(b => b.getAttribute('placeholder'))).toEqual(['1', '40'])
    type(from, '10')
    await shows('BC')
    type(to, '20')
    await shows('B')
    expect(inAddress()).toEqual([`${SCORE}.as.numeric`, `${SCORE}.from.10`, `${SCORE}.to.20`])
    const asked = api.recordList.mock.calls.length
    type(to, '20x')
    expect(await within(opened).findByText(/Type a number/)).toBeInTheDocument()
    expect(to).toHaveAttribute('aria-invalid', 'true')
    await act(() => new Promise(resolve => setTimeout(resolve, 400)))
    expect(api.recordList).toHaveBeenCalledTimes(asked)
    type(to, '')
    await shows('BC')
  })

  it('Escape closes the panel and keeps what was typed a moment before', async () => {
    await open()
    const opened = await filterBy('Score')
    const from = within(opened).getByRole('textbox', { name: 'From, Score' })
    type(from, '40')
    fireEvent.keyDown(from, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Find and filter' })).toBeNull())
    await shows('C')
  })
})

describe('the panel and the keyboard', () => {
  it('🔴 Filter… opens it on that variable once the menu has gone, and Esc gives the keyboard back to the arrow', async () => {
    await open()
    const opened = await filterBy('Score')
    expect(screen.queryByRole('menu')).toBeNull()
    await waitFor(() => expect(within(opened).getByRole('button', { name: 'Score' })).toHaveFocus())
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await waitFor(() => expect(arrow('Score')).toHaveFocus())
    // From its own button, back to that button: the heading it was opened from before is forgotten.
    const button = screen.getByRole('button', { name: /Filter/ })
    await openByButton()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await waitFor(() => expect(button).toHaveFocus())
  })

  it('a removed section leaves the keyboard on what adds the next', async () => {
    await open(`${HERE}?filter=${SCHOOL}.is.Garfield`)
    const opened = await openByButton()
    fireEvent.click(await within(opened).findByRole('button', { name: 'Remove the filter: School' }))
    await shows('ABCD')
    expect(within(opened).getByRole('button', { name: 'Filter by a variable' })).toHaveFocus()
  })

  it('counts again each time a section is opened', async () => {
    await open(`${HERE}?filter=${SCHOOL}.is.Garfield`)
    await openByButton()
    await tick('Garfield, 2 records')
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Find and filter' })).toBeNull())
    records[2].school = 'Lincoln'
    await openByButton()
    expect(await tick('Garfield, 1 record')).toBeInTheDocument()
  })

  it('counts that could not be made say so, with a way to ask again', async () => {
    await open()
    api.recordFilter.mockRejectedValue(new ApiError(500, {}, {}))
    fireEvent.keyDown(arrow('School'), { key: 'Enter' })
    fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Filter…' }))
    const opened = await panel()
    expect(await within(opened).findByRole('alert')).toHaveTextContent('The values could not be counted.')
    serve()
    fireEvent.click(within(opened).getByRole('button', { name: /Retry|Try again/ }))
    expect(await tick(/^Frankin,/)).toBeInTheDocument()
  })

  it('a long list has a box to search it; what is typed is asked of the server', async () => {
    records = Array.from({ length: 13 }, (_, i) => ({ id: 100 + i, identifier: `r${i} `, school: `Site ${i + 10}`, score: '1' }))
    await open()
    const opened = await filterBy('School')
    type(within(opened).getByRole('textbox', { name: 'Find a value of School' }), 'site 22')
    await waitFor(() => expect(within(opened).getAllByRole('checkbox').map(x => x.getAttribute('aria-label'))).toEqual(['Site 22, 1 record', 'Blank, 0 records']))
    expect(api.recordFilter).toHaveBeenLastCalledWith(1, 1, SCHOOL, 'site 22', undefined, expect.anything())
    type(within(opened).getByRole('textbox', { name: 'Find a value of School' }), 'zzz')
    expect(await within(opened).findByText('No value holds these words.')).toBeInTheDocument()
  })

  it('🔴 a choice in use is drawn though the list leaves it out, and stays drawn once it is taken off', async () => {
    unlisted = ['Garfield']
    await open(`${HERE}?filter=${SCHOOL}.is.Garfield`)
    await shows('CD')
    const opened = await openByButton()
    expect(await within(opened).findByText('The first 2 of 3 values. Type to find another.')).toBeInTheDocument()
    const used = await tick('Garfield')
    expect(used).toBeChecked()
    act(() => used.focus())
    fireEvent.click(used)
    await shows('ABCD')
    expect(await tick('Garfield')).toHaveFocus()
  })
})

describe('what happens to the list', () => {
  it('🔴 a record that no longer passes stays where it is, until Update', async () => {
    await open(`${HERE}?filter=${SCHOOL}.is.Garfield`)
    await shows('CD')
    // Fewer than the dataset holds is what a filter is for, not a list out of step.
    expect(screen.queryByRole('button', { name: 'Update' })).toBeNull()
    const first = document.querySelectorAll<HTMLTableRowElement>('tr[data-row-id]')[0].cells[2]
    fireEvent.click(first)
    const input = await within(first).findByRole('textbox')
    type(input, 'Lincoln')
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(first).toHaveTextContent('Lincoln'))
    await waitFor(() => expect(client.isFetching()).toBe(0))
    expect(labels()).toEqual(['C', 'D'])
    expect(api.recordList).toHaveBeenCalledTimes(1)
    fireEvent.click(await screen.findByRole('button', { name: 'Update' }))
    await shows('D')
  })

  it('🔴 a filter leaves when its variable’s type changes, wherever that was done; a sort by it stays', async () => {
    await open(`${HERE}?sort=${SCHOOL}&filter=${SCHOOL}.as.nominal&filter=${SCHOOL}.is.Garfield&filter=${SCORE}.as.numeric&filter=${SCORE}.from.1`)
    await shows('C')
    columns = columns.map(c => (c.id === SCHOOL ? { ...c, column_type: 'open_text' } : c))
    await act(() => client.invalidateQueries({ queryKey: ['dataset-data', 1, 1] }))
    await shows('ABC')
    expect(inAddress()).toEqual([`${SCORE}.as.numeric`, `${SCORE}.from.1`])
    expect(at).toContain(`sort=${SCHOOL}`)
    expect(toasts.info).toHaveBeenCalledTimes(1)
    expect(toasts.info.mock.calls[0][0]).toBe('The type of “School” changed, so its filter was removed.')
  })

  it('a saved link that names a variable that is not there keeps the rest, and says so in one sentence', async () => {
    await open(`${HERE}?filter=${GONE}.as.nominal&filter=${GONE}.is.x&filter=${SCHOOL}.is.Garfield`)
    await shows('CD')
    expect(inAddress()).toEqual([`${SCHOOL}.is.Garfield`])
    expect(toasts.info.mock.calls.map(c => c[0])).toEqual(['A variable these records were filtered by is not in this dataset. That filter was removed.'])
  })

  it('sorted and filtered by variables that are not there: both leave, both are said', async () => {
    await open(`${HERE}?sort=${GONE}&filter=${GONE}.is.x`)
    await shows('ABCD')
    expect(at).toBe(HERE)
    expect(toasts.info.mock.calls.map(c => c[0])).toEqual([expect.stringMatching(/sorted by/), expect.stringMatching(/filtered by/)])
  })

  it('a variable deleted while it is used takes its filter with it', async () => {
    await open(`${HERE}?filter=${SCHOOL}.is.Garfield`)
    await shows('CD')
    columns = columns.filter(c => c.id !== SCHOOL)
    await act(() => client.invalidateQueries({ queryKey: ['dataset-data', 1, 1] }))
    await shows('ABCD')
    expect(at).toBe(HERE)
  })

  it('none that pass is said of the filter, never as an empty dataset', async () => {
    await open(`${HERE}?filter=${SCHOOL}.is.Nowhere`)
    expect(await screen.findByText(/No records pass the filter\./)).toBeInTheDocument()
    expect(screen.queryByText(/No records yet/)).toBeNull()
    expect(count()).toHaveTextContent('0 of 4 records')
    fireEvent.click(screen.getByRole('button', { name: 'Clear the filter' }))
    await shows('ABCD')
  })

  it('…and of both, when a search is on too', async () => {
    await open(`${HERE}?filter=${SCHOOL}.is.Garfield&find=frank`)
    expect(await screen.findByText(/No records pass the filter and match “frank”\./)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Clear both' }))
    await shows('ABCD')
    expect(at).toBe(HERE)
  })

  it('🔴 a question too long for an address is not asked: it is said, and the grid stays', async () => {
    const long = `filter=${SCHOOL}.as.nominal&filter=${SCHOOL}.is.${'x'.repeat(LONGEST_QUESTION - 80)}`
    await open(`${HERE}?${long}`)
    const opened = await openByButton()
    const asked = api.recordList.mock.calls.length
    fireEvent.click(await tick(/^Garfield/))
    fireEvent.click(await tick(/^Franklin/))
    fireEvent.click(await tick(/^Frankin,/))
    await waitFor(() => expect(toasts.error).toHaveBeenCalled())
    expect(toasts.error.mock.calls[0][0]).toMatch(/more than the grid can filter by at once/)
    expect(at.split('?')[1].length).toBeLessThanOrEqual(LONGEST_QUESTION)
    expect(api.recordList.mock.calls.length).toBeLessThanOrEqual(asked + 2)
    // What only makes it shorter goes through.
    fireEvent.click(within(opened).getByRole('button', { name: 'Remove the filter: School' }))
    await shows('ABCD')
  })

  it('one that came too long, by a link, can still be made shorter bit by bit', async () => {
    await open(`${HERE}?filter=${SCHOOL}.is.Garfield&filter=${SCHOOL}.is.${'x'.repeat(LONGEST_QUESTION)}`)
    await shows('CD')
    await openByButton()
    fireEvent.click(await tick(/^Garfield/))
    await waitFor(() => expect(count()).toHaveTextContent('0 of 4 records'))
    expect(toasts.error).not.toHaveBeenCalled()
  })

  it('says what is being done while a list takes its time', async () => {
    await open()
    await filterBy('School')
    let answer: (ids: number[]) => void = () => {}
    api.recordList.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
    fireEvent.click(await tick(/^Frankin,/))
    await waitFor(() => expect(screen.getAllByRole('status')[1]).toHaveTextContent('Filtering…'), { timeout: 2000 })
    expect(labels().join('')).toBe('ABCD')
    // The mark is of the records on screen, which are not filtered yet.
    expect(screen.queryByText('Filtered')).toBeNull()
    act(() => answer([11]))
    await shows('B')
  })

  it('while blind the list and the counts are both asked under the viewer’s scope', async () => {
    scope.coderScope = '5'
    await open(`${HERE}?filter=${SCHOOL}.is.Garfield`)
    await openByButton()
    await tick(/^Garfield/)
    expect(api.recordList.mock.calls.map(c => c[3])).toEqual(['5'])
    expect(api.recordFilter.mock.calls.map(c => c[4])).toEqual(['5'])
  })

  it('Back brings a filter back', async () => {
    await open(`${HERE}?filter=${SCHOOL}.is.Garfield`)
    await shows('CD')
    act(() => { void go(HERE) })
    await shows('ABCD')
    act(() => { void go(-1) })
    await shows('CD')
  })
})
