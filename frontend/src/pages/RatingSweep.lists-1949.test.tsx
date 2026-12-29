/**
 * The Ratings page's two lists, its search and its address (#1949, D428–D433).
 *
 * *Rated* and *All* are snapshots, as the walk is: what the coder changes stays where it is until the view, the
 * code or the search changes. The server is stateful (`test-support/rating-server.ts`), so an entry whose rating
 * is cleared really has left *Rated* by the next question.
 */
import { describe, it, expect, vi, afterEach, beforeAll, beforeEach } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent, act, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query'
import { Link, MemoryRouter, useLocation } from 'react-router'
import { invalidateDerivedCounts } from '@/lib/coding-cache'
import {
  chooseCode, codeMenu, onScale, pressKey, progress, rated, RatingServer, ratingEntry, searchBox, shown, stubMenuDom,
  tab, tabs, waiting, type Asked,
} from '@/test-support/rating-server'

const getRatingQueue = vi.fn()
const setMagnitude = vi.fn()

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  return {
    ...actual,
    codesApi: { ...actual.codesApi, list: () => Promise.resolve({ codes: [] }) },
    codingApi: {
      ...actual.codingApi,
      getRatingQueue: (...a: unknown[]) => getRatingQueue(...a),
      setMagnitude: (...a: unknown[]) => setMagnitude(...a),
    },
  }
})
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 3 } }) }))
vi.mock('@/layouts/ProjectLayout', () => ({ useProjectLayout: () => ({ projectId: 1, setBreadcrumbLabel: vi.fn() }) }))

import RatingSweep from './RatingSweep'

let server: RatingServer
/** Beside the page: what the address holds, and the top bar's link to it. */
function Address() {
  return <><output data-testid="address">{useLocation().search}</output><Link to="/">Ratings, from the top bar</Link></>
}
const address = () => screen.getByTestId('address').textContent!

function renderSweep(at = '/') {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[at]}><RatingSweep /><Address /></MemoryRouter>
    </QueryClientProvider>,
  )
  return client
}

const settle = () => act(async () => { await new Promise(r => setTimeout(r, 30)) })
/** The closed entries, as they read: words, code, rating. */
const rows = () => Array.from(document.querySelectorAll('[data-entry]')).map(r => r.textContent!.replace(/\s+/g, ' ').trim())
const row = (name: RegExp) => screen.getByRole('button', { name })
/** The questions asked since the last clear, in the page's own terms. */
const asked = () => getRatingQueue.mock.calls.map(c => c[1] as Asked)

beforeAll(stubMenuDom)
beforeEach(() => {
  server = new RatingServer()
  server.entries = [waiting(51), rated(52, 0), rated(53, 1), waiting(54), rated(55, -1)]
  getRatingQueue.mockReset().mockImplementation((_p: number, a: Asked) => Promise.resolve(server.answer(a)))
  setMagnitude.mockReset().mockImplementation((s: number, c: number, v: number | null) => {
    server.rate(s, c, v)
    return Promise.resolve({})
  })
})
afterEach(() => {
  cleanup()
  focusManager.setFocused(undefined)
})

describe('D428 — which view the page opens on', () => {
  it('*Unrated* while something waits', async () => {
    renderSweep()
    expect(await screen.findByText('Segment 51.')).toBeInTheDocument()
    expect(tab('Unrated')).toHaveAttribute('aria-selected', 'true')
    expect(tabs()).toEqual(['Unrated 2', 'Rated 3', 'All 5'])
  })

  it('*All* when nothing does, and rating is not offered as done', async () => {
    server.entries = [rated(52, 0), rated(53, 1)]
    renderSweep()
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(tab('All')).toHaveAttribute('aria-selected', 'true')
    expect(progress()).toBe('')
  })

  it('the address says, where it does; a code in it is what the choice is made under', async () => {
    renderSweep('/?view=rated')
    await waitFor(() => expect(rows()).toHaveLength(3))
    expect(asked().map(a => a.view)).toEqual(['rated'])
    cleanup()
    server.entries = [waiting(51), rated(90, 1, 9)]                 // something waits, but not on code 9
    renderSweep('/?code=9')
    await waitFor(() => expect(rows()).toEqual(['Segment 90. Pacing adherence 1 strongly positive']))
    expect(tab('All')).toHaveAttribute('aria-selected', 'true')
  })

  it('🔴 a link to the page while it is open opens it again: no view, code or search is left behind', async () => {
    renderSweep('/?view=rated&search=53')
    await waitFor(() => expect(rows()).toHaveLength(1))
    fireEvent.click(screen.getByText('Ratings, from the top bar'))
    expect(await screen.findByText('Segment 51.')).toBeInTheDocument()
    expect(searchBox().value).toBe('')
    expect(tabs()).toEqual(['Unrated 2', 'Rated 3', 'All 5'])
  })

  it('…and it chooses again: once the last one is rated, the link opens on *All*', async () => {
    server.entries = [waiting(51), rated(52, 0)]
    renderSweep()
    await screen.findByText('Segment 51.')
    pressKey('1')
    await screen.findByText(/Everything you have coded with a rating scale is rated\./)
    expect(tab('Unrated')).toHaveAttribute('aria-selected', 'true')      // it did not turn by itself
    fireEvent.click(screen.getByText('Ratings, from the top bar'))
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(tab('All')).toHaveAttribute('aria-selected', 'true')
  })
})

describe('the list', () => {
  it('names each source once and says what each entry is rated, ZERO and nothing included', async () => {
    server.entries = [
      rated(52, 0), ratingEntry({ segment_id: 53, rating: 1, start_time: 134, n_targets: 2, text: 'One.\nTwo.' }),
      ratingEntry({
        target_kind: 'dataset_value', segment_id: null, dataset_value_id: 8, source_type: 'column', source_id: 3,
        source_label: 'Staff survey › Changed', record_identifier: 'R0007', text: 'An answer.',
      }),
    ]
    renderSweep('/?view=all')
    await waitFor(() => expect(rows()).toHaveLength(3))
    // A column and a conversation can hold the same number: two sources.
    expect(screen.getAllByRole('heading', { level: 2 }).map(h => h.textContent)).toEqual(['Interview one', 'Staff survey › Changed'])
    expect(rows()).toEqual([
      'Segment 52. District support 0 on −1 to 1',
      'One. Two. District support · 2:14 · 2 grouped segments, one rating 1 strongly positive',
      'An answer. District support · R0007 not rated',
    ])
  })

  it('🔴 a rating is changed where it is listed: the entry closes, stays, and says what it was', async () => {
    renderSweep('/?view=rated')
    fireEvent.click(await screen.findByRole('button', { name: /Segment 53/ }))
    expect(onScale()).toBe(true)
    expect(screen.getByRole('radiogroup')).toHaveAccessibleDescription('Segment 53.')  // #2270
    expect(screen.getByText(/keep 1/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open in the conversation' })).toHaveAttribute('href', '/projects/1/conversations/3?segment=53')
    pressKey('0')
    await waitFor(() => expect(rows()[1]).toBe('Segment 53. District support 0 on −1 to 1 · was 1'))
    expect(setMagnitude).toHaveBeenCalledWith(53, 7, 0)
    expect(document.activeElement).toBe(row(/Segment 53/))
    expect(tabs()).toEqual(['Unrated 2', 'Rated 3', 'All 5'])
    // Changed back, it is what it was.
    fireEvent.click(row(/Segment 53/))
    pressKey('1')
    await waitFor(() => expect(rows()[1]).toBe('Segment 53. District support 1 strongly positive'))
  })

  it('🔴 a cleared rating stays where the coder is looking, and is counted as waiting', async () => {
    const client = renderSweep('/?view=rated')
    fireEvent.click(await screen.findByRole('button', { name: /Segment 52/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Clear this rating' }))
    await waitFor(() => expect(rows()).toHaveLength(3))
    expect(setMagnitude).toHaveBeenCalledWith(52, 7, null)
    expect(rows()[0]).toBe('Segment 52. District support not rated · was 0')
    expect(tabs()).toEqual(['Unrated 3', 'Rated 2', 'All 5'])
    // The codebook slide-out asks for the counts again; the list is not asked for with them.
    act(() => { invalidateDerivedCounts(client, 1) })
    await settle()
    expect(rows()[0]).toBe('Segment 52. District support not rated · was 0')
    expect(tabs()).toEqual(['Unrated 3', 'Rated 2', 'All 5'])
    // Another view and back, and it has gone.
    fireEvent.click(tab('All'))
    await waitFor(() => expect(rows()).toHaveLength(5))
    expect(rows()[1]).toBe('Segment 52. District support not rated')
    fireEvent.click(tab('Rated'))
    await waitFor(() => expect(rows()).toHaveLength(2))
    // …and the walk offers it as unrated: nothing of the pass says otherwise.
    fireEvent.click(tab('Unrated'))
    await screen.findByText('Segment 51.')
    pressKey('Escape')
    expect(await screen.findByText('Segment 52.')).toBeInTheDocument()
    expect(screen.getByText(/leave unrated/)).toBeInTheDocument()
    expect(progress()).toBe('3 waiting')
  })

  it('🔴 a cleared one, opened again, is unrated: nothing to clear, and rating it counts', async () => {
    renderSweep('/?view=rated')
    fireEvent.click(await screen.findByRole('button', { name: /Segment 52/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Clear this rating' }))
    await waitFor(() => expect(tabs()).toEqual(['Unrated 3', 'Rated 2', 'All 5']))
    fireEvent.click(row(/Segment 52/))
    expect(screen.queryByRole('button', { name: 'Clear this rating' })).toBeNull()
    expect(screen.getByText(/leave unrated/)).toBeInTheDocument()
    pressKey('1')
    await waitFor(() => expect(tabs()).toEqual(['Unrated 2', 'Rated 3', 'All 5']))
    expect(rows()[0]).toBe('Segment 52. District support 1 strongly positive · was 0')
  })

  it('🔴 coming back to the window does not read the list again', async () => {
    renderSweep('/?view=rated')
    fireEvent.click(await screen.findByRole('button', { name: /Segment 52/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Clear this rating' }))
    await waitFor(() => expect(rows()).toHaveLength(3))
    getRatingQueue.mockClear()
    act(() => { focusManager.setFocused(false) })
    act(() => { focusManager.setFocused(true) })
    await settle()
    expect(getRatingQueue).not.toHaveBeenCalled()
  })

  it('Esc and Close write nothing and give the keyboard back; so does the number it already has', async () => {
    renderSweep('/?view=rated')
    for (const leave of [
      () => pressKey('Escape'), () => fireEvent.click(screen.getByRole('button', { name: 'Close' })), () => pressKey('1'),
    ]) {
      fireEvent.click(await screen.findByRole('button', { name: /Segment 53/ }))
      act(() => leave())
      expect(rows()[1]).toBe('Segment 53. District support 1 strongly positive')
      expect(document.activeElement).toBe(row(/Segment 53/))
    }
    fireEvent.click(row(/Segment 52/))
    act(() => pressKey('0'))                                       // ZERO, which it already has
    expect(document.activeElement).toBe(row(/Segment 52/))
    expect(setMagnitude).not.toHaveBeenCalled()
  })

  it('an unrated one can be rated here, and counts as rated in this pass', async () => {
    renderSweep('/?view=all')
    fireEvent.click(await screen.findByRole('button', { name: /Segment 54/ }))
    expect(screen.queryByRole('button', { name: 'Clear this rating' })).toBeNull()
    pressKey('Enter')                                              // no cursor: nothing is stamped
    expect(setMagnitude).not.toHaveBeenCalled()
    pressKey('1')
    await waitFor(() => expect(rows()[3]).toBe('Segment 54. District support 1 strongly positive · was not rated'))
    expect(tabs()).toEqual(['Unrated 1', 'Rated 4', 'All 5'])
    fireEvent.click(tab('Unrated'))
    await screen.findByText('Segment 51.')
    expect(progress()).toBe('1 waiting · 1 rated in this pass')
  })

  it('#1112 — a scale changed in the codebook slide-out reaches a list that is already open', async () => {
    const client = renderSweep('/?view=rated')
    fireEvent.click(await screen.findByRole('button', { name: /Segment 53/ }))
    expect(screen.getAllByRole('radio')).toHaveLength(5)
    // What the scale dialog writes when it saves (`magnitude-coding-surfaces.md` §11).
    act(() => {
      client.setQueryData(['codes', 1], { codes: [{ id: 7, name: 'District support', is_universal: false,
        magnitude_scale: { min: -1, max: 1, step: 1, anchors: [{ value: 0, label: 'neither' }] } }] })
    })
    await waitFor(() => expect(screen.getAllByRole('radio')).toHaveLength(3))
    expect(onScale()).toBe(true)
    expect(rows()[0]).toBe('Segment 52. District support 0 neither')
  })

  it('🔴 a later answer knows better than what this page saved: a rating changed on a coding page since', async () => {
    renderSweep()
    await screen.findByText('Segment 51.')
    pressKey('1')
    await screen.findByText('Segment 54.')
    server.rate(51, 7, 0)                                          // on the conversation's page, in another window
    fireEvent.click(tab('All'))
    await waitFor(() => expect(rows()).toHaveLength(5))
    expect(rows()[0]).toBe('Segment 51. District support 0 on −1 to 1')
  })

  it('a refused rating leaves the entry open as it was', async () => {
    const { toast } = await import('sonner')
    const error = vi.spyOn(toast, 'error').mockImplementation(() => '' as never)
    setMagnitude.mockRejectedValueOnce({ status: 400, response: { data: { detail: 'Restore it before rating it.' } } })
    renderSweep('/?view=rated')
    fireEvent.click(await screen.findByRole('button', { name: /Segment 53/ }))
    pressKey('0')
    await waitFor(() => expect(error).toHaveBeenCalledWith('Restore it before rating it.'))
    expect(onScale()).toBe(true)
    pressKey('Escape')
    expect(rows()[1]).toBe('Segment 53. District support 1 strongly positive')
    error.mockRestore()
  })

  it('#2116 — a closed entry whose match is past the cut starts just before it; an open one has it all', async () => {
    const long = `${'What came first. '.repeat(30)}Then the needle. ${'What came after. '.repeat(5)}`.trim()
    server.entries = [ratingEntry({ segment_id: 53, rating: 1, text: long })]
    renderSweep('/?view=rated&search=needle')
    const closed = await screen.findByRole('button', { name: /needle/ })
    expect(closed.textContent).toMatch(/^\.\.\..{20,80}Then the needle\./)
    fireEvent.click(closed)
    expect(screen.getByText(long)).toBeInTheDocument()
  })
})

describe('fifty at a time', () => {
  beforeEach(() => {
    server.batch = 2
    server.entries = [1, 2, 3, 4, 5].map(s => rated(s, 1))
  })

  it('🔴 goes on from the last entry seen, so one cleared meanwhile costs no other', async () => {
    renderSweep('/?view=rated')
    expect(await screen.findByText(/Showing 2 of 5\./)).toBeInTheDocument()
    fireEvent.click(row(/Segment 1\./))
    fireEvent.click(screen.getByRole('button', { name: 'Clear this rating' }))
    await waitFor(() => expect(rows()).toHaveLength(2))
    const more = screen.getByRole('button', { name: 'Show 50 more' })
    act(() => more.focus())
    fireEvent.click(more)
    await waitFor(() => expect(rows()).toHaveLength(4))
    expect(rows().map(r => r.slice(0, 10))).toEqual(['Segment 1.', 'Segment 2.', 'Segment 3.', 'Segment 4.'])
    expect(rows()[0]).toMatch(/not rated · was 1$/)
    expect(document.activeElement).toBe(row(/Segment 3\./))         // reading goes on at the first new one
    expect(tabs()).toEqual(['Unrated 1', 'Rated 4', 'All 5'])
    act(() => screen.getByRole('button', { name: 'Show 50 more' }).focus())
    fireEvent.click(screen.getByRole('button', { name: 'Show 50 more' }))
    await waitFor(() => expect(rows()).toHaveLength(5))
    expect(screen.queryByRole('button', { name: 'Show 50 more' })).toBeNull()
    expect(document.activeElement).toBe(row(/Segment 5\./))
    expect(asked().filter(a => a.after !== undefined)).toHaveLength(2)
  })

  it('an entry the next page brings again is listed once (its place moved: a turn joined to it, elsewhere)', async () => {
    renderSweep('/?view=rated')
    await screen.findByText(/Showing 2 of 5\./)
    getRatingQueue.mockImplementationOnce((_p: number, a: Asked) =>
      Promise.resolve({ ...server.answer(a), entries: [rated(2, 1), rated(3, 1)] }))
    fireEvent.click(screen.getByRole('button', { name: 'Show 50 more' }))
    await waitFor(() => expect(rows()).toHaveLength(3))
    expect(rows().filter(r => r.startsWith('Segment 2.'))).toHaveLength(1)
  })

  it('a next page that fails says so, keeps what is there, and can be asked for again', async () => {
    renderSweep('/?view=rated')
    await screen.findByText(/Showing 2 of 5\./)
    getRatingQueue.mockRejectedValueOnce(new Error('offline'))
    fireEvent.click(screen.getByRole('button', { name: 'Show 50 more' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Press Show 50 more to try again.')
    expect(rows()).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Show 50 more' }))
    await waitFor(() => expect(rows()).toHaveLength(4))
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('the code and the search', () => {
  beforeEach(() => {
    server.entries = [waiting(51), rated(52, 0), waiting(90, 9), rated(91, 1, 9), rated(92, 1, 9)]
  })

  it('both narrow every view’s count, and all of it is in the address', async () => {
    renderSweep()
    await screen.findByText('Segment 51.')
    chooseCode('Pacing adherence')
    await screen.findByText('Segment 90.')
    expect(tabs()).toEqual(['Unrated 1', 'Rated 2', 'All 3'])
    fireEvent.click(tab('Rated'))
    await waitFor(() => expect(rows()).toHaveLength(2))
    fireEvent.change(searchBox(), { target: { value: '92' } })
    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(tabs()).toEqual(['Unrated 0', 'Rated 1', 'All 1'])
    expect(Object.fromEntries(new URLSearchParams(address()))).toEqual({ view: 'rated', code: '9', search: '92' })
    expect(codeMenu()).toHaveTextContent('Pacing adherence')
  })

  it('🔴 while a search is being answered no number is shown: the last ones answer another question', async () => {
    renderSweep('/?view=rated')
    await waitFor(() => expect(rows()).toHaveLength(3))
    let release = () => {}
    getRatingQueue.mockImplementationOnce((_p: number, a: Asked) => new Promise(res => { release = () => res(server.answer(a)) }))
    fireEvent.change(searchBox(), { target: { value: '92' } })
    expect(await screen.findByText('Searching…')).toBeInTheDocument()
    expect(tabs()).toEqual(['Unrated', 'Rated', 'All'])
    expect(screen.queryByText(/matches|not rated anything|Nothing/)).toBeNull()       // never *none* meanwhile
    await act(async () => { release() })
    await waitFor(() => expect(tabs()).toEqual(['Unrated 0', 'Rated 1', 'All 1']))
  })

  it('typing asks once it pauses, not a letter at a time; a view chosen meanwhile keeps the words', async () => {
    renderSweep('/?view=rated')
    await waitFor(() => expect(rows()).toHaveLength(3))
    getRatingQueue.mockClear()
    for (const value of ['S', 'Se', 'Segment 9']) fireEvent.change(searchBox(), { target: { value } })
    fireEvent.click(tab('All'))
    await waitFor(() => expect(rows()).toHaveLength(3))
    await act(async () => { await new Promise(r => setTimeout(r, 350)) })
    expect(asked().map(a => [a.view, a.search])).toEqual([['all', 'Segment 9']])
    expect(searchBox().value).toBe('Segment 9')
  })

  it('an empty list says of what, with the way out', async () => {
    renderSweep('/?view=rated&search=zebra')
    expect(await screen.findByText(/Nothing here matches “zebra”\./)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Clear the search' }))
    await waitFor(() => expect(rows()).toHaveLength(3))
    expect(searchBox().value).toBe('')
    cleanup()
    server.entries = [waiting(51), waiting(90, 9), rated(52, 1)]
    renderSweep('/?view=rated&code=9')
    expect(await screen.findByText(/You have not rated anything with this code yet\./)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show all codes' }))
    await waitFor(() => expect(rows()).toHaveLength(1))
    cleanup()
    server.entries = [waiting(51)]
    renderSweep('/?view=rated')
    fireEvent.click(await screen.findByRole('button', { name: 'Rate what is waiting' }))
    await screen.findByText('Segment 51.')
    expect(shown()).toBe('Segment 51.')
    expect(onScale()).toBe(true)
  })
})

describe('D432, D433 — a second look, and what cannot be listed', () => {
  beforeEach(() => {
    server.entries = [
      ratingEntry({ segment_id: 50, group_ratings: [-1, 1], n_targets: 2 }),
      ratingEntry({ segment_id: 51, rating: 1, other_copy_ratings: [0] }), rated(52, 0), waiting(53),
    ]
  })

  it('🔴 a group with two numbers is RATED, says both, and Esc keeps both', async () => {
    renderSweep('/?view=rated')
    await waitFor(() => expect(rows()).toHaveLength(3))
    expect(rows()[0]).toBe('Segment 50. District support · 2 grouped segments, one rating These grouped segments hold two of your '
      + 'ratings, −1 and 1. Until you choose one, scores and agreement count them as not rated. −1 and 1')
    fireEvent.click(row(/Segment 50/))
    expect(screen.getByText(/keep −1 and 1/)).toBeInTheDocument()
    expect(screen.getAllByRole('radio').filter(r => r.getAttribute('aria-checked') === 'true')).toEqual([])
    pressKey('0')
    await waitFor(() => expect(rows()[0]).toBe('Segment 50. District support · 2 grouped segments, one rating 0 on −1 to 1 · was −1 and 1'))
  })

  it('🔴 the line counts them, shows only those, and choosing a number — the same one too — settles one', async () => {
    renderSweep('/?view=rated')
    expect(await screen.findByText(/2 ratings need a second look\./)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show only these' }))
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(address()).toContain('second=1')
    fireEvent.click(row(/Segment 51/))
    expect(screen.getByText(/A merged copy of your coding rated this 0\. Yours was kept/)).toBeInTheDocument()
    pressKey('1')                                                  // the number it already has
    await waitFor(() => expect(setMagnitude).toHaveBeenCalledWith(51, 7, 1))
    expect(await screen.findByText(/1 rating needs a second look\./)).toBeInTheDocument()
    expect(rows()[1]).toBe('Segment 51. District support 1 strongly positive')
    fireEvent.click(row(/Segment 50/))
    pressKey('1')
    expect(await screen.findByText(/Every rating here has had its second look\./)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show all' }))
    await waitFor(() => expect(rows()).toHaveLength(3))
    expect(screen.queryByText(/second look/)).toBeNull()
  })

  it('no line where nothing needs one, and another view opens whole', async () => {
    renderSweep('/?view=rated&second=1')
    await waitFor(() => expect(rows()).toHaveLength(2))
    fireEvent.click(tab('All'))
    await waitFor(() => expect(rows()).toHaveLength(4))
    expect(address()).toBe('?view=all')
    cleanup()
    server.entries = [rated(52, 0)]
    renderSweep('/?view=rated')
    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(screen.queryByText(/second look/)).toBeNull()
  })

  it('ratings that cannot be rated now are counted by code, with why', async () => {
    server.notRatable = [
      { code_id: 20, code_name: 'Workload', ratings: 4, is_active: true, has_scale: false },
      { code_id: 21, code_name: 'Pilot code', ratings: 2, is_active: false, has_scale: true },
    ]
    renderSweep('/?view=rated')
    const line = (await screen.findByText(/6 more ratings are kept but not listed here/)).closest('p')!
    expect(line).toHaveTextContent('because they cannot be rated now: Workload has no rating scale (4), Pilot code is inactive (2). Open the Codebook')
    expect(within(line).getByRole('link')).toHaveAttribute('href', '/projects/1/analysis/codebook')
  })
})
