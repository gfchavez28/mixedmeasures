/**
 * #1764 — three Search controls that could not act, or acted out of sight (the
 * 2026-11-22 controls round, D3 drove each).
 *
 * - OT-7: *Quoted only* narrows passages and survey answers only. With only Codes /
 *   Notes / Memos ticked it changed nothing; it is now off and says why.
 * - OT-8: while an operator is typed (`segments:term`) the filter row is hidden, yet
 *   *Quoted only* and an unticked source still narrowed the search — the banner read
 *   "Searching segments only" over an empty list. The operator alone decides now.
 * - OT-9: the last ticked box could not be unticked and said nothing. It says so.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { ALL_FILTERS, LAST_FILTER_HINT, QUOTED_ONLY_IDLE_HINT } from '@/lib/search-filters'

const api = vi.hoisted(() => ({ search: vi.fn() }))
vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  return { ...actual, searchApi: { ...actual.searchApi, search: api.search, searchFullType: api.search } }
})
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 1, username: 'Ada' }, refreshAuth: vi.fn() }) }))

import SearchPopover from './SearchPopover'

afterEach(() => { cleanup(); api.search.mockReset() })

function renderSearch() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter><SearchPopover projectId={1} open onClose={() => {}} /></MemoryRouter>
    </QueryClientProvider>,
  )
}
const box = (name: string) => screen.getByRole('checkbox', { name: new RegExp(`^${name}$`, 'i') })
const untickAllBut = (keep: string[]) => {
  for (const name of ALL_FILTERS) {
    if (!keep.includes(name)) fireEvent.click(box(name))
  }
}
/** The newest search request's arguments (no `.at()`: the TS target predates it). */
const lastCall = () => api.search.mock.calls[api.search.mock.calls.length - 1]
/** The `quoted` argument of the newest search request. */
const lastQuoted = () => lastCall()?.[4]

describe('#1764 OT-7 — Quoted only acts only on kinds that can be quoted', () => {
  it('🔴 with only codes, notes and memos ticked it is off, unchecked and says why', () => {
    renderSearch()
    fireEvent.click(screen.getByRole('checkbox', { name: /Quoted only/ }))
    untickAllBut(['codes', 'notes', 'memos'])
    const quoted = screen.getByRole('checkbox', { name: /Quoted only/ })
    expect(quoted).toBeDisabled()
    expect(quoted).toHaveAttribute('aria-checked', 'false')
    expect(quoted).toHaveAccessibleDescription(QUOTED_ONLY_IDLE_HINT)
  })

  it('positive control: with a passage kind ticked it is offered and is sent', async () => {
    api.search.mockResolvedValue({})
    renderSearch()
    const quoted = screen.getByRole('checkbox', { name: /Quoted only/ })
    expect(quoted).toBeEnabled()
    fireEvent.click(quoted)
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'belonging' } })
    await waitFor(() => expect(lastQuoted()).toBe(true))
    expect(screen.queryByText(QUOTED_ONLY_IDLE_HINT)).toBeNull()
  })
})

describe('#1764 OT-8 — an operator is not narrowed by filters it hides', () => {
  it('🔴 under `segments:` a ticked Quoted only is not sent, and an unticked source still shows', async () => {
    api.search.mockResolvedValue({
      segments: {
        count: 1,
        items: [{
          segment_id: 9, conversation_id: 3, conversation_name: 'Interview', source_kind: 'conversation',
          source_id: 3, source_name: 'Interview',
          text: 'a turn about belonging', speaker_name: 'P1', start_time: null, end_time: null,
          is_quoted: false, snippet: 'a turn about belonging',
        }],
      },
    })
    renderSearch()
    fireEvent.click(screen.getByRole('checkbox', { name: /Quoted only/ }))
    fireEvent.click(box('conversations'))  // unticked, then hidden by the operator
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'segments:belonging' } })
    expect(await screen.findByText(/Searching segments only/)).toBeInTheDocument()
    await waitFor(() => expect(api.search).toHaveBeenCalled())
    expect(lastQuoted()).toBeUndefined()
    expect(lastCall()?.[2]).toEqual(['segments'])
    // the conversation hit is shown although Conversations was unticked out of sight —
    // matched on words NOT in the typed query (the input's ghost text echoes the query, so
    // a match on the search term alone passed with no result on screen; caught 11-22e)
    expect(await screen.findByText(/a turn about/)).toBeInTheDocument()
  })

  it('🔴 an exclusion (`-codes`) takes away from every kind, not from the hidden ticks', async () => {
    api.search.mockResolvedValue({})
    renderSearch()
    fireEvent.click(box('documents'))      // hidden once the operator is typed
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'belonging -codes' } })
    await waitFor(() => expect(api.search).toHaveBeenCalled())
    const types = lastCall()?.[2] as string[]
    expect(types).toContain('documents')
    expect(types).not.toContain('codes')
  })

  it('🔴 `-documents` takes document passages away too (segments stay requested for the others)', async () => {
    const hit = (id: number, kind: string, name: string) => ({
      segment_id: id, source_id: kind === 'conversation' ? 3 : 4, source_name: name,
      conversation_id: kind === 'conversation' ? 3 : null, document_id: kind === 'document' ? 4 : null,
      conversation_name: kind === 'conversation' ? name : null, document_name: kind === 'document' ? name : null,
      source_kind: kind, text: `${name} passage about belonging`, speaker_name: null, start_time: null, end_time: null,
      is_quoted: false, snippet: `${name} passage about belonging`,
    })
    api.search.mockResolvedValue({ segments: { count: 2, items: [hit(1, 'conversation', 'Alpha'), hit(2, 'document', 'Omega')] } })
    renderSearch()
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'belonging -documents' } })
    // the search term is highlighted in its own element, so match the passage's other words
    expect(await screen.findByText(/Alpha passage/)).toBeInTheDocument()
    expect(screen.queryByText(/Omega passage/)).toBeNull()
  })

  it('positive control: with no operator the ticks and Quoted only still narrow', async () => {
    api.search.mockResolvedValue({})
    renderSearch()
    fireEvent.click(screen.getByRole('checkbox', { name: /Quoted only/ }))
    fireEvent.click(box('documents'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'belonging' } })
    await waitFor(() => expect(api.search).toHaveBeenCalled())
    expect(lastQuoted()).toBe(true)
    expect(lastCall()?.[2]).not.toContain('documents')
  })
})

describe('#1764 OT-9 — the last ticked box says it stays', () => {
  it('🔴 with one box left it is aria-disabled, says why, and stays ticked when pressed', async () => {
    renderSearch()
    untickAllBut(['codes'])
    const codes = box('codes')
    expect(codes).toHaveAttribute('aria-disabled', 'true')
    expect(codes).toHaveAccessibleDescription(LAST_FILTER_HINT)
    expect(screen.getByText(LAST_FILTER_HINT)).toBeVisible()
    await act(async () => { fireEvent.click(codes) })
    expect(codes).toHaveAttribute('aria-checked', 'true')
  })

  it('🔴 the refused press changes nothing else — an expanded "All codes" list stays open', async () => {
    // Found by the review (reproduced): the refusal sat inside the state updater, and the
    // `setExpandedType(null)` after it still collapsed the expanded list.
    const codes = Array.from({ length: 8 }, (_, i) => ({
      id: i + 1, numeric_id: i + 1, name: `belonging ${i + 1}`, description: null, usage_count: 1, is_active: true,
    }))
    // Five for the first list, every one for *Show all* (which asks for one kind by name).
    api.search.mockImplementation(async (_pid: number, _q: string, kinds: string | string[]) =>
      ({ codes: { count: 8, items: Array.isArray(kinds) ? codes.slice(0, 5) : codes } }))
    renderSearch()
    untickAllBut(['codes'])
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'belonging' } })
    fireEvent.click(await screen.findByRole('button', { name: /Show all 8/ }))
    expect(await screen.findByText(/All codes/)).toBeInTheDocument()
    await act(async () => { fireEvent.click(box('codes')) })
    expect(screen.getByText(/All codes/)).toBeInTheDocument()
  })

  it('positive control: with two ticked neither is marked and the hint is not shown', () => {
    renderSearch()
    untickAllBut(['codes', 'memos'])
    expect(box('codes')).not.toHaveAttribute('aria-disabled')
    expect(box('memos')).not.toHaveAttribute('aria-disabled')
    expect(screen.queryByText(LAST_FILTER_HINT)).toBeNull()
  })
})
