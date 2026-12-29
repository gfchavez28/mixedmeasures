/**
 * ROADMAP row 64 — Search finds people, datasets and variables, and every kind it finds is drawn,
 * counted, opened by key and expandable.
 *
 * The window names each kind in nine places (two lists of rows, the keyboard's list, the sums). The
 * second block holds all of them to one derived set, so a kind left out of one place fails here
 * rather than reading as "nothing found".
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, useLocation } from 'react-router'
import type { SearchEntityType, SearchResponse } from '@/lib/api'
import { ALL_FILTERS, filtersToBackendTypes } from '@/lib/search-filters'

const api = vi.hoisted(() => ({ search: vi.fn(), full: vi.fn() }))
vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  return { ...actual, searchApi: { ...actual.searchApi, search: api.search, searchFullType: api.full } }
})
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 1, username: 'Ada' }, refreshAuth: vi.fn() }) }))

import SearchPopover from './SearchPopover'

beforeAll(() => { Element.prototype.scrollIntoView = vi.fn() })  // jsdom has none
afterEach(() => { cleanup(); api.search.mockReset(); api.full.mockReset() })

function Where() {
  const { pathname, search } = useLocation()
  return <output data-testid="where">{pathname + search}</output>
}
function ui(open: boolean, qc: QueryClient) {
  return (
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/start']}>
        <SearchPopover projectId={7} open={open} onClose={() => {}} />
        <Where />
      </MemoryRouter>
    </QueryClientProvider>
  )
}
function renderSearch() {
  // The app's own staleTime: an answer kept across a close would be served from it.
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } })
  const view = render(ui(true, qc))
  return { reopen: () => { view.rerender(ui(false, qc)); view.rerender(ui(true, qc)) } }
}
const type = (value: string) => fireEvent.change(screen.getByRole('combobox'), { target: { value } })
const askedFor = () => api.search.mock.calls[api.search.mock.calls.length - 1]

const PERSON = { id: 31, identifier: 'P-07', display_name: 'Amara Rodriguez', role: 'Principal' }
const DATASET = { id: 5, name: 'Teacher survey', row_count: 1, column_count: 24 }
const VARIABLE = {
  id: 88, dataset_id: 5, dataset_name: 'Teacher survey', column_name: 'Workload',
  column_text: 'I have too much work to do well', column_code: 'G01Q03',
}

describe('each of the three opens what it names', () => {
  const cases: [string, SearchResponse, string, string][] = [
    ['a person, by name', { query: '', participants: { count: 1, items: [PERSON] } }, 'amara',
      '/projects/7/participants?person=31'],
    ['a dataset', { query: '', datasets: { count: 1, items: [DATASET] } }, 'teacher', '/projects/7/datasets/5'],
    ['a variable', { query: '', variables: { count: 1, items: [VARIABLE] } }, 'workload',
      '/projects/7/datasets/5/variables?column=88'],
  ]
  it.each(cases)('%s, by click and by Enter', async (_, answer, term, path) => {
    api.search.mockResolvedValue(answer)
    renderSearch()
    type(term)
    fireEvent.click(await screen.findByRole('option'))
    expect(screen.getByTestId('where')).toHaveTextContent(path)
    cleanup()
    renderSearch()
    type(term)
    await screen.findByRole('option')
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' })
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' })
    expect(screen.getByTestId('where')).toHaveTextContent(path)
  })
})

describe('the line shows the name that matched', () => {
  const marked = () => [...document.querySelectorAll('mark')].map(m => m.textContent)

  it('a person found by ID or by role: both are under the name', async () => {
    api.search.mockResolvedValue({ participants: { count: 1, items: [PERSON] } })
    renderSearch()
    type('p-07')
    expect(await screen.findByRole('option')).toHaveTextContent('Amara RodriguezP-07 · Principal')
    expect(marked()).toEqual(['P-07'])
  })

  it('a person known by an ID alone is not given it twice', async () => {
    api.search.mockResolvedValue({ participants: { count: 1, items: [{ ...PERSON, display_name: 'P-07' }] } })
    renderSearch()
    type('p-07')
    expect((await screen.findByRole('option')).textContent).toBe('P-07Principal')
  })

  it('a variable: its question is under its name, and its dataset ends the line', async () => {
    api.search.mockResolvedValue({ variables: { count: 1, items: [VARIABLE] } })
    renderSearch()
    type('too much')
    expect((await screen.findByRole('option')).textContent)
      .toBe('WorkloadI have too much work to do well · Teacher survey')
    expect(marked()).toEqual(['too much'])
  })

  it('a variable’s code only when the code is what matched', async () => {
    api.search.mockResolvedValue({ variables: { count: 1, items: [VARIABLE] } })
    renderSearch()
    type('g01q')
    expect(await screen.findByRole('option')).toHaveTextContent('G01Q03')
    expect(marked()).toEqual(['G01Q'])
  })

  it('one record is not "1 records"', async () => {
    api.search.mockResolvedValue({ datasets: { count: 1, items: [DATASET] } })
    renderSearch()
    type('teacher')
    expect(await screen.findByRole('option')).toHaveTextContent('1 record · 24 variables')
  })
})

/** One hit of every kind, each with a second the first list does not show. */
const ONE_OF_EACH: { [K in SearchEntityType]: NonNullable<SearchResponse[K]> } = {
  codes: { count: 2, items: [{ id: 1, numeric_id: 1, name: 'zeta code', description: null, usage_count: 1, is_active: true }] },
  segments: { count: 2, items: [{
    id: 2, conversation_name: 'Interview', speaker_name: null, is_facilitator: false, start_time: null,
    text: 'zeta segment', sequence_order: 0, is_quoted: true, source_kind: 'conversation', source_id: 3,
  }] },
  conversations: { count: 2, items: [{ id: 3, name: 'zeta conversation', subject_id: null, conversation_date: null, status: 'imported', segment_count: 1 }] },
  documents: { count: 2, items: [{ id: 4, name: 'zeta document', segment_count: 1, source_format: 'txt' }] },
  observations: { count: 2, items: [{ id: 5, name: 'zeta observation', segment_count: 1, has_media: false }] },
  text: { count: 2, items: [{
    id: 6, value_text: 'zeta answer', column_name: 'Q', column_id: 1, row_identifier: null, is_quoted: true,
    applied_code_count: 0, dataset_id: 5, dataset_name: 'Survey', row_id: 1,
  }] },
  canvases: { count: 2, items: [{ id: 7, canvas_id: 1, canvas_name: 'C', match_type: 'theme', match_text: 'zeta theme', theme_id: 1, theme_name: 'T' }] },
  notes: { count: 2, items: [{
    id: 8, conversation_name: 'Interview', segment_id: null, shown_segment_id: null, segment_text_preview: null, content: 'zeta note',
    sequence_number: 1, source_kind: 'conversation', source_id: 3,
  }] },
  memos: { count: 2, items: [{ id: 9, numeric_id: 1, entity_type: 'project', entity_id: 7, entity_name: null, title: null, content: 'zeta memo' }] },
  participants: { count: 2, items: [{ id: 10, identifier: 'zeta person', display_name: null, role: null }] },
  datasets: { count: 2, items: [{ ...DATASET, id: 11, name: 'zeta dataset' }] },
  variables: { count: 2, items: [{ ...VARIABLE, id: 12, column_name: null, column_text: 'zeta variable' }] },
}
const KINDS = Object.keys(ONE_OF_EACH) as SearchEntityType[]

describe('every kind the search asks for is drawn, counted, reached and expandable', () => {
  it('the fixture holds every kind the filters ask for (the tests below can see)', () => {
    expect([...filtersToBackendTypes(ALL_FILTERS)].sort()).toEqual([...KINDS].sort())
  })

  it('one line each, summed in the footer, and the arrow keys walk them in the order drawn', async () => {
    api.search.mockResolvedValue({ query: 'zeta', ...ONE_OF_EACH })
    renderSearch()
    type('zeta')
    const options = await screen.findAllByRole('option')
    expect(options).toHaveLength(KINDS.length)
    expect(screen.getByText(`${KINDS.length * 2} results across ${KINDS.length} types`)).toBeInTheDocument()
    const box = screen.getByRole('combobox')
    const walked = options.map(() => {
      fireEvent.keyDown(box, { key: 'ArrowDown' })
      return box.getAttribute('aria-activedescendant')
    })
    expect(walked).toEqual(options.map(o => o.id))
  })

  it.each(KINDS)('*Show all* asks for %s alone and draws them', async (kind) => {
    api.search.mockResolvedValue({ query: 'zeta', [kind]: ONE_OF_EACH[kind] })
    api.full.mockResolvedValue({ query: 'zeta', [kind]: { ...ONE_OF_EACH[kind], count: 1 } })
    renderSearch()
    type('zeta')
    // #2268 (c) — a line says only what it is called, so its group says what it is, before *Show all* and after.
    const heading = kind === 'text' ? 'Text columns' : kind[0].toUpperCase() + kind.slice(1)
    const kindOf = () => screen.getByRole('option').closest('[role=group]')
    const showAll = await screen.findByRole('button', { name: `Show all 2 in ${heading}` })
    expect(kindOf()).toHaveAccessibleName(`${heading} (2)`)
    fireEvent.click(showAll)
    expect(await screen.findByText(`All ${kind} (1)`)).toBeInTheDocument()
    expect(kindOf()).toHaveAccessibleName(`All ${kind} (1)`)
    expect(api.full.mock.calls[0][2]).toBe(kind)
    expect(screen.getAllByRole('option')).toHaveLength(1)
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' })
    expect(screen.getByRole('combobox')).toHaveAttribute('aria-activedescendant', screen.getByRole('option').id)
  })

  it('*Quoted only* leaves out what cannot be quoted, a name among them', async () => {
    api.search.mockResolvedValue({
      query: 'zeta', segments: ONE_OF_EACH.segments, participants: ONE_OF_EACH.participants,
      datasets: ONE_OF_EACH.datasets, variables: ONE_OF_EACH.variables,
    })
    renderSearch()
    fireEvent.click(screen.getByRole('checkbox', { name: /Quoted only/ }))
    type('zeta')
    expect(await screen.findByRole('option')).toHaveTextContent('zeta segment')
  })
})

it('🔴 a list the server cut says so, and never calls itself all of them', async () => {
  const people = Array.from({ length: 3 }, (_, i) => ({ ...PERSON, id: i + 1, display_name: `Amara ${i}` }))
  api.search.mockResolvedValue({ participants: { count: 122382, items: people } })
  api.full.mockResolvedValue({ participants: { count: 122382, items: people } })
  renderSearch()
  type('amara')
  fireEvent.click(await screen.findByRole('button', { name: /^Show all/ }))
  expect(await screen.findByText('The first 3 of 122,382 participants')).toBeInTheDocument()
  expect(screen.queryByText(/^All participants/i)).toBeNull()
})

it('🔴 an answer does not outlive the window: reopened, the same words are asked again', async () => {
  // Between the two the person was deleted. A kept answer would offer them and lead to nobody.
  api.search.mockResolvedValueOnce({ participants: { count: 1, items: [PERSON] } })
  api.search.mockResolvedValue({ query: 'amara' })
  const { reopen } = renderSearch()
  type('amara')
  await screen.findByRole('option')
  reopen()
  type('amara')
  expect(await screen.findByText(/No results for/)).toBeInTheDocument()
  expect(api.search).toHaveBeenCalledTimes(2)
})

describe('the words an operator can name a kind by', () => {
  it.each([
    ['participant:zeta', ['participants']], ['datasets:zeta', ['datasets']], ['variable:zeta', ['variables']],
    // Completed by the box and read by nothing, before this.
    ['text:zeta', ['text']], ['canvas:zeta', ['canvases']],
  ])('%s', async (typed, kinds) => {
    api.search.mockResolvedValue({ query: 'zeta' })
    renderSearch()
    type(typed)
    await waitFor(() => expect(askedFor()?.[2]).toEqual(kinds))
    expect(askedFor()[1]).toBe('zeta')
  })

  it('🔴 two exclusions in a row both count (the second was dropped without a word)', async () => {
    api.search.mockResolvedValue({ query: 'zeta' })
    renderSearch()
    type('zeta -memos -notes -variables')
    await waitFor(() => expect(askedFor()?.[1]).toBe('zeta'))
    expect([...askedFor()[2]].sort())
      .toEqual(KINDS.filter(k => !['memos', 'notes', 'variables'].includes(k)).sort())
  })
})

it('the Datasets box is a dataset, its variables and its answers, and unticked takes all three away', async () => {
  api.search.mockResolvedValue({ query: 'zeta' })
  renderSearch()
  const sources = screen.getByRole('group', { name: 'Filter by source' })
  fireEvent.click(within(sources).getByRole('checkbox', { name: 'datasets' }))
  type('zeta')
  await waitFor(() => expect(askedFor()).toBeDefined())
  expect([...askedFor()[2]].sort())
    .toEqual(KINDS.filter(k => !['datasets', 'variables', 'text'].includes(k)).sort())
})

it('🔴 a row of boxes wraps: one that cannot draws the window wider than its frame', () => {
  // Technique only (jsdom has no layout). Driven: seven boxes on one line hid *Canvases* and *Show all*.
  renderSearch()
  for (const name of ['Filter by source', 'Filter by annotation']) {
    expect(screen.getByRole('group', { name })).toHaveClass('flex-wrap')
  }
})
