/**
 * The Ratings page and an answer that lands late, twice, or stale (#1456, #1480, #1481, #1693, #1949).
 *
 * The server here is stateful (`test-support/rating-server.ts`): a rated entry LEAVES *unrated*, so every
 * answer asked for after a rating already excludes it. A mock that serves the same payload before and after
 * is the one arrangement in which "the server's total less this pass's tally" is right whenever the page
 * asks again.
 */
import { describe, it, expect, vi, afterEach, beforeAll, beforeEach } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent, act } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query'
import { MemoryRouter, useLocation } from 'react-router'
import { invalidateDerivedCounts } from '@/lib/coding-cache'
import {
  chooseCode, codeMenu, openCodeMenu, pressKey, progress, rated, RatingServer, searchBox, shown, stubMenuDom, tab, tabs,
  waiting, type Asked,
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

/** Who is coding (#1693): the page is this coder's own. */
let coderId = 3
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: coderId } }) }))
vi.mock('@/layouts/ProjectLayout', () => ({ useProjectLayout: () => ({ projectId: 1, setBreadcrumbLabel: vi.fn() }) }))

import RatingSweep from './RatingSweep'

let server: RatingServer
let rerender = () => {}
const Address = () => <output data-testid="address">{useLocation().search}</output>
const address = () => screen.getByTestId('address').textContent!

/** The app's own query defaults (`main.tsx`): a 60 s staleTime. */
function renderSweep(at = '/', client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, retry: false } } })) {
  const tree = () => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[at]}><RatingSweep /><Address /></MemoryRouter>
    </QueryClientProvider>
  )
  const view = render(tree())
  rerender = () => view.rerender(tree())
  return client
}

/** Rate the segment on screen and wait for the page to move past it. */
async function rateCurrent(text: string) {
  await screen.findByText(text)
  const calls = setMagnitude.mock.calls.length
  pressKey('1')
  await waitFor(() => expect(setMagnitude.mock.calls.length).toBe(calls + 1))
  await waitFor(() => expect(shown()).not.toBe(text))
}

type Held = { release: () => void }
/** The next question waits, and is answered as the server stands when it is let go. */
function holdNext(): Held {
  const h: Held = { release: () => { throw new Error('the held request was never made') } }
  getRatingQueue.mockImplementationOnce((_p: number, asked: Asked) =>
    new Promise(res => { h.release = () => res(server.answer(asked)) }))
  return h
}
/** The next question is answered as the server stands NOW, and that answer waits. */
function holdAnswer(): Held {
  const h: Held = { release: () => { throw new Error('the held request was never made') } }
  getRatingQueue.mockImplementationOnce((_p: number, asked: Asked) => {
    const answer = server.answer(asked)
    return new Promise(res => { h.release = () => res(answer) })
  })
  return h
}
/** The next save waits until the test lets it land. */
function holdSave(): Held {
  const h: Held = { release: () => { throw new Error('nothing was saved') } }
  setMagnitude.mockImplementationOnce((s: number, c: number, v: number) =>
    new Promise(res => { h.release = () => { server.rate(s, c, v); res({}) } }))
  return h
}
async function settle(release: () => void) {
  await act(async () => { release(); await Promise.resolve() })
  // TanStack notifies observers on a timer (magnitude-coding.md §11).
  await act(async () => { await new Promise(r => setTimeout(r, 30)) })
}

beforeAll(stubMenuDom)
beforeEach(() => {
  coderId = 3
  server = new RatingServer()
  getRatingQueue.mockReset().mockImplementation((_p: number, asked: Asked) => Promise.resolve(server.answer(asked)))
  setMagnitude.mockReset().mockImplementation((s: number, c: number, v: number | null) => {
    server.rate(s, c, v)
    return Promise.resolve({})
  })
})
afterEach(() => {
  cleanup()
  focusManager.setFocused(undefined)
  vi.useRealTimers()
})

describe('#1456 — asking again after a rating', () => {
  it('🔴 a FILTER CHANGE does not subtract the rating twice from the other code', async () => {
    server.entries = [waiting(51), waiting(52), waiting(53), ...[90, 91, 92, 93, 94].map(s => waiting(s, 9))]
    renderSweep()
    await rateCurrent('Segment 51.')
    expect(tabs()).toEqual(['Unrated 7', 'Rated 1', 'All 8'])
    chooseCode('Pacing adherence')
    await screen.findByText('Segment 90.')
    // Answered AFTER the rating, so the counts already exclude it.
    expect(progress()).toBe('5 waiting')
    expect(openCodeMenu()).toEqual(['All codes 7', 'District support 2', 'Pacing adherence 5'])
  })

  it('🔴 LOAD THE NEXT BATCH does not subtract the pass’s ratings twice', async () => {
    server.batch = 2
    server.entries = [waiting(51), waiting(52), waiting(53)]
    renderSweep()
    await rateCurrent('Segment 51.')
    await rateCurrent('Segment 52.')
    expect(await screen.findByText('That batch is done. 1 still waiting.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /load the next batch/i }))
    await screen.findByText('Segment 53.')
    expect(progress()).toBe('1 waiting · 2 rated in this pass')
  })

  it('🔴 an INVALIDATION while the page is open keeps the coder’s place and the count', async () => {
    server.entries = [51, 52, 53, 54].map(s => waiting(s))
    const client = renderSweep()
    await rateCurrent('Segment 51.')
    const before = getRatingQueue.mock.calls.length
    // The codebook slide-out (a root overlay) calls this on any code edit.
    act(() => { invalidateDerivedCounts(client, 1) })
    await waitFor(() => expect(getRatingQueue.mock.calls.length).toBe(before + 1))
    await settle(() => {})
    // Still on the segment the coder was looking at — not the one after it.
    expect(shown()).toBe('Segment 52.')
    expect(progress()).toBe('3 waiting · 1 rated in this pass')
    // And Previous still reaches the one rated before the page asked again.
    fireEvent.click(screen.getByRole('button', { name: /^Previous/ }))
    expect(await screen.findByText('Segment 51.')).toBeInTheDocument()
  })

  it('🔴 a WINDOW REFOCUS once the answer is a minute old keeps the coder’s place and the count', async () => {
    server.entries = [51, 52, 53, 54].map(s => waiting(s))
    renderSweep()
    await rateCurrent('Segment 51.')
    const before = getRatingQueue.mock.calls.length
    // Only Date is faked: TanStack decides staleness from Date.now().
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 61_000)
    act(() => { focusManager.setFocused(false) })
    act(() => { focusManager.setFocused(true) })
    await waitFor(() => expect(getRatingQueue.mock.calls.length).toBe(before + 1))
    await settle(() => {})
    expect(shown()).toBe('Segment 52.')
    expect(progress()).toBe('3 waiting · 1 rated in this pass')
  })

  it('🔴 a STALE cached answer is not walked — the page waits (one rated on a workbench since)', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, retry: false } } })
    server.entries = [waiting(51), waiting(52), waiting(53)]
    client.setQueryData(['rating-queue', 1, 3, 'unrated', null, '', false], { ...server.answer(), asked: 0, codeId: null, search: '' })
    server.rate(51, 7, 1)                                // rated elsewhere since
    await client.invalidateQueries({ queryKey: ['rating-queue', 1], refetchType: 'none' })
    renderSweep('/', client)
    await waitFor(() => expect(getRatingQueue).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('Segment 52.')).toBeInTheDocument()
    expect(screen.queryByText('Segment 51.')).not.toBeInTheDocument()
    expect(progress()).toBe('2 waiting')
  })

  it('🔴 #1425 — a rating here marks what it moves elsewhere, and does NOT ask its own question again', async () => {
    server.entries = [waiting(51), waiting(52)]
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, retry: false } } })
    const moved = [
      ['irr', 1, null, null], ['reconciliation', 1, null, false], ['consensus-status', 1],
      ['dataset-data', 1, 9, 0],                                   // the participant table's marker
      ['segments', 3], ['document', 1, 5], ['observation-segments', 1, 2], ['text-data', 1, '6'],
    ]
    const control = ['code-frequencies', 1, {}]                    // a rating moves no coded count
    for (const k of [...moved, control]) client.setQueryData(k, {})
    renderSweep('/', client)
    await rateCurrent('Segment 51.')
    const stale = (k: unknown[]) => client.getQueryState(k)?.isInvalidated
    expect(moved.filter(k => !stale(k)).map(k => k[0])).toEqual([])
    expect(stale(control)).toBe(false)
    expect(stale(['rating-queue', 1, 3, 'unrated', null, '', false])).toBe(true)      // marked…
    expect(getRatingQueue).toHaveBeenCalledTimes(1)                                   // …not asked per keypress
  })

  it('control: with NO second answer, the counts and the walk are right as well', async () => {
    server.entries = [51, 52, 53, 54].map(s => waiting(s))
    renderSweep()
    await rateCurrent('Segment 51.')
    expect(shown()).toBe('Segment 52.')
    expect(progress()).toBe('3 waiting · 1 rated in this pass')
    expect(tabs()).toEqual(['Unrated 3', 'Rated 1', 'All 4'])
    expect(getRatingQueue).toHaveBeenCalledTimes(1)
  })
})

/**
 * #1480 — an answer that lands for a question the coder has LEFT. `refetch()` resolves with the observer's
 * CURRENT result (TanStack 5.100.5, `queryObserver.js:168-175`), which after a change is the NEW question's.
 * Each case holds one request open and lets it go after the coder has moved. #1949: the question is the
 * view, the code AND the search.
 */
describe('#1480 — a late answer never moves the coder', () => {
  beforeEach(() => {
    server.batch = 2
    server.entries = [waiting(51), waiting(52), waiting(53), ...[90, 91, 92].map(s => waiting(s, 9))]
  })

  it('🔴 LOAD THE NEXT BATCH, then another code before it lands: the coder stays where they are in the new code', async () => {
    renderSweep()
    await rateCurrent('Segment 51.')
    await rateCurrent('Segment 52.')
    expect(await screen.findByText(/That batch is done/)).toBeInTheDocument()
    const batch = holdNext()
    fireEvent.click(screen.getByRole('button', { name: /load the next batch/i }))
    chooseCode('Pacing adherence')
    await rateCurrent('Segment 90.')
    expect(shown()).toBe('Segment 91.')
    await settle(batch.release)
    expect(shown()).toBe('Segment 91.')
    expect(screen.getByText('2 of 2 in this batch')).toBeInTheDocument()
  })

  it('🔴 …and it is never walked under ANOTHER code (All codes walks All’s answer)', async () => {
    renderSweep()
    await screen.findByText('Segment 51.')
    chooseCode('Pacing adherence')
    await screen.findByText('Segment 90.')
    chooseCode('All codes')
    await rateCurrent('Segment 51.')
    await rateCurrent('Segment 52.')
    server.rate(90, 9, 1)                                // rated on a workbench meanwhile
    const batch = holdNext()
    fireEvent.click(await screen.findByRole('button', { name: /load the next batch/i }))
    const nine = holdNext()
    chooseCode('Pacing adherence')
    await settle(batch.release)
    chooseCode('All codes')
    await screen.findByText('Segment 53.')               // never 90, which the server no longer lists
    await settle(nine.release)
    expect(shown()).toBe('Segment 53.')
  })

  it('🔴 a ROUND TRIP whose middle answer never landed does not restart the old walk on a rated segment', async () => {
    renderSweep()
    await rateCurrent('Segment 51.')
    expect(shown()).toBe('Segment 52.')
    const nine = holdNext()
    chooseCode('Pacing adherence')
    await screen.findByText('Loading your ratings…')
    chooseCode('All codes')
    await waitFor(() => expect(shown()).toBe('Segment 52.'))
    expect(screen.queryByText(/^Recorded /)).not.toBeInTheDocument()
    await settle(() => { try { nine.release() } catch { /* cancelled before it was asked */ } })
    expect(shown()).toBe('Segment 52.')
  })

  it('🔴 #1949 — a VIEW left before it answered puts nothing on the one gone back to', async () => {
    server.entries = [...server.entries, rated(70, 1)]
    renderSweep()
    await screen.findByText('Segment 51.')
    const list = holdNext()
    fireEvent.click(tab('Rated'))
    await screen.findByText('Loading your ratings…')
    fireEvent.click(tab('Unrated'))
    await screen.findByText('Segment 51.')
    await settle(list.release)
    expect(shown()).toBe('Segment 51.')
    expect(screen.queryByText('Segment 70.')).not.toBeInTheDocument()
  })

  it('🔴 #1949 — a SEARCH typed over before it answered puts nothing under the next one', async () => {
    server.batch = 50
    renderSweep()
    await screen.findByText('Segment 51.')
    const first = holdNext()
    fireEvent.change(searchBox(), { target: { value: '9' } })
    await waitFor(() => expect(getRatingQueue).toHaveBeenLastCalledWith(1, expect.objectContaining({ search: '9' }), expect.anything()))
    fireEvent.change(searchBox(), { target: { value: '53' } })
    await screen.findByText('Segment 53.')
    await settle(first.release)
    expect(shown()).toBe('Segment 53.')
    expect(tabs()).toEqual(['Unrated 1', 'Rated 0', 'All 1'])
  })

  it('🔴 an answer that REPLACES the batch asked for (an invalidation) does not put the old batch back', async () => {
    const client = renderSweep()
    await rateCurrent('Segment 51.')
    await rateCurrent('Segment 52.')
    expect(await screen.findByText(/That batch is done/)).toBeInTheDocument()
    const batch = holdNext()
    const again = holdNext()
    fireEvent.click(screen.getByRole('button', { name: /load the next batch/i }))
    // The codebook slide-out's code edit cancels a fetch in flight.
    act(() => { invalidateDerivedCounts(client, 1) })
    await settle(() => {})
    expect(shown()).toBeUndefined()
    await settle(again.release)
    await settle(() => { try { batch.release() } catch { /* cancelled before it was answered */ } })
    expect(shown() ?? 'Segment 53.').toBe('Segment 53.')
  })

  it('🔴 a batch asked for and CANCELLED does not walk the old one again', async () => {
    // `refetch()` then answers with the query's old result, as a success.
    const client = renderSweep()
    await rateCurrent('Segment 51.')
    await rateCurrent('Segment 52.')
    expect(await screen.findByText(/That batch is done/)).toBeInTheDocument()
    holdNext()
    fireEvent.click(screen.getByRole('button', { name: /load the next batch/i }))
    await screen.findByRole('button', { name: 'Loading…' })
    await act(async () => { await client.cancelQueries({ queryKey: ['rating-queue', 1] }) })
    await settle(() => {})
    expect(shown()).toBeUndefined()
    fireEvent.click(await screen.findByRole('button', { name: /load the next batch/i }))
    expect(await screen.findByText('Segment 53.')).toBeInTheDocument()
  })

  it('choosing the code or the view that is ALREADY chosen does not restart the walk', async () => {
    renderSweep()
    await rateCurrent('Segment 51.')
    fireEvent.click(tab('Unrated'))
    await settle(() => {})
    expect(shown()).toBe('Segment 52.')
    expect(screen.getByText('2 of 2 in this batch')).toBeInTheDocument()
  })
})

describe('#1481 — one rating, one step, and the page remembers it', () => {
  beforeEach(() => { server.entries = [51, 52, 53, 54].map(s => waiting(s)) })

  it.each([
    ['Esc', () => pressKey('Escape')],
    ['Skip', () => fireEvent.click(screen.getByRole('button', { name: /^skip/i }))],
  ])('🔴 (a) %s over a rating of ZERO recorded in this pass keeps it', async (_name, leave) => {
    renderSweep()
    await screen.findByText('Segment 51.')
    pressKey('0')
    await screen.findByText('Segment 52.')
    expect(setMagnitude).toHaveBeenCalledWith(51, 7, 0)
    fireEvent.click(screen.getByRole('button', { name: /^Previous/ }))
    await screen.findByText('Segment 51.')
    expect(screen.getByText(/keep 0/)).toBeInTheDocument()          // #2113
    leave()
    await screen.findByText('Segment 52.')
    expect(progress()).toBe('3 waiting · 1 rated in this pass')
    fireEvent.click(screen.getByRole('button', { name: /^Previous/ }))
    expect(await screen.findByText(/^Recorded 0/)).toBeInTheDocument()
    expect(setMagnitude).toHaveBeenCalledTimes(1)
  })

  it('control: Esc on an UNRATED one still leaves it waiting', async () => {
    renderSweep()
    await screen.findByText('Segment 51.')
    pressKey('Escape')
    await screen.findByText('Segment 52.')
    expect(progress()).toBe('4 waiting')
    expect(setMagnitude).not.toHaveBeenCalled()
  })

  it('the number already recorded — ZERO — chosen again writes nothing and moves on', async () => {
    renderSweep()
    await screen.findByText('Segment 51.')
    pressKey('0')
    await screen.findByText('Segment 52.')
    fireEvent.click(screen.getByRole('button', { name: /^Previous/ }))
    await screen.findByText('Segment 51.')
    pressKey('0')
    await screen.findByText('Segment 52.')
    expect(setMagnitude).toHaveBeenCalledTimes(1)
  })

  it('changing the number just recorded counts it once', async () => {
    renderSweep()
    await rateCurrent('Segment 51.')
    fireEvent.click(screen.getByRole('button', { name: /^Previous/ }))
    await screen.findByText('Segment 51.')
    pressKey('0')
    await screen.findByText('Segment 52.')
    expect(setMagnitude).toHaveBeenLastCalledWith(51, 7, 0)
    expect(progress()).toBe('3 waiting · 1 rated in this pass')
    expect(tabs()).toEqual(['Unrated 3', 'Rated 1', 'All 4'])
  })

  it.each(['1', 'Escape'])('🔴 (b) a second key (%s) while a rating saves neither writes nor skips one', async second => {
    renderSweep()
    await screen.findByText('Segment 51.')
    const save = holdSave()
    pressKey('1')
    pressKey(second)                           // before the page has even re-rendered
    await screen.findByText('Saving…')
    pressKey(second)                           // and after it has
    expect(shown()).toBe('Segment 51.')
    await settle(save.release)
    expect(setMagnitude).toHaveBeenCalledTimes(1)
    expect(shown()).toBe('Segment 52.')
    // …and the page takes a key again once the save has landed.
    await rateCurrent('Segment 52.')
    expect(shown()).toBe('Segment 53.')
  })

  it('🔴 (b) a REFUSED save lets the coder try again, on the same segment', async () => {
    renderSweep()
    await screen.findByText('Segment 51.')
    setMagnitude.mockImplementationOnce(() => Promise.reject(new Error('refused')))
    pressKey('1')
    await settle(() => {})
    expect(shown()).toBe('Segment 51.')
    await rateCurrent('Segment 51.')
    expect(setMagnitude).toHaveBeenCalledTimes(2)
  })

  it('🔴 (c) a code chosen while a rating saves opens on its FIRST segment and stays there', async () => {
    server.entries = [waiting(51), waiting(52), waiting(90, 9), waiting(91, 9)]
    renderSweep()
    await screen.findByText('Segment 51.')
    const save = holdSave()
    pressKey('1')
    chooseCode('Pacing adherence')
    await screen.findByText('Segment 90.')
    await settle(save.release)
    expect(shown()).toBe('Segment 90.')
    expect(screen.getByText('1 of 2 in this batch')).toBeInTheDocument()
    // The new code's answer was asked BEFORE the save landed, so the counts are asked for again.
    expect(progress()).toBe('2 waiting')
    expect(openCodeMenu()).toEqual(['All codes 3', 'District support 1', 'Pacing adherence 2'])
  })

  it('🔴 an answer still on its way when a rating lands is asked for again, not counted twice or not at all', async () => {
    // The first answer to another code, read by the server BEFORE the rating and delivered after it. An
    // invalidation alone joins a first answer in flight and is erased by its arrival (`magnitude-coding-sweep.md`).
    server.entries = [waiting(51), waiting(52), waiting(90, 9)]
    renderSweep()
    await screen.findByText('Segment 51.')
    const save = holdSave()
    pressKey('1')
    const early = holdAnswer()
    chooseCode('Pacing adherence')
    await screen.findByText('Loading your ratings…')
    await settle(save.release)
    await settle(early.release)
    await screen.findByText('Segment 90.')
    expect(openCodeMenu()).toEqual(['All codes 2', 'District support 1', 'Pacing adherence 1'])
  })

  it('🔴 …and so does Previous, pressed while a rating saves', async () => {
    renderSweep()
    await rateCurrent('Segment 51.')
    const save = holdSave()
    pressKey('1')
    fireEvent.click(screen.getByRole('button', { name: /^Previous/ }))
    await screen.findByText('Segment 51.')
    await settle(save.release)
    expect(shown()).toBe('Segment 51.')
  })
})

describe('#1693 — a coder switch is a new page', () => {
  it('🔴 their segments, their page, and none of the last coder’s tally or choices', async () => {
    server.entries = [waiting(51), waiting(52), waiting(90, 9), waiting(91, 9)]
    renderSweep()
    await rateCurrent('Segment 51.')
    chooseCode('Pacing adherence')
    await rateCurrent('Segment 90.')
    fireEvent.change(searchBox(), { target: { value: 'segment 9' } })
    await waitFor(() => expect(address()).toContain('search=segment'))
    expect(address()).toContain('code=9')
    // The other coder has coded 51 too, and 60, and has never used Pacing adherence.
    coderId = 4
    server.entries = [waiting(51), waiting(60)]
    getRatingQueue.mockClear()
    const theirs = holdNext()
    act(() => { rerender() })
    // Until their answer is here, nothing of the last coder's is on screen.
    expect(await screen.findByText('Loading your ratings…')).toBeInTheDocument()
    expect(shown()).toBeUndefined()
    expect(searchBox().value).toBe('')
    await settle(theirs.release)
    expect(shown()).toBe('Segment 51.')
    expect(screen.queryByText(/^Recorded /)).not.toBeInTheDocument()
    expect(progress()).toBe('2 waiting')
    expect(codeMenu()).toBeNull()
    expect(address()).toBe('')
    // The last coder's question was never asked in the new one's name.
    expect(getRatingQueue.mock.calls.map(c => [c[1].codeId, c[1].search])).toEqual([[undefined, undefined]])
  })

  it('🔴 a rating still saving when the coder switches does not move the new coder on', async () => {
    server.entries = [waiting(51), waiting(52)]
    renderSweep()
    await screen.findByText('Segment 51.')
    const save = holdSave()
    pressKey('1')
    coderId = 4
    server.entries = [waiting(60), waiting(61)]
    act(() => { rerender() })
    await screen.findByText('Segment 60.')
    await settle(save.release)
    expect(shown()).toBe('Segment 60.')
    expect(progress()).toBe('2 waiting')
  })
})
