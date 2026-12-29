/**
 * Who has the keyboard on the Ratings page while its question changes (#1467 D132, D133, #1949 D430).
 *
 * Two rules meet. A code chosen hands the keyboard to the scale, where digits rate. A search must NOT: it
 * brings up another segment while it is being typed, and *3 years* would rate that one 3. (The file's name
 * is from when the codes were chips: name-sweep run 15 measured focus falling to `<body>` and the row reading
 * *All codes 0* while a code's answer was awaited.)
 *
 * The cases that matter hold a request open, because an answer that lands at once hides the window.
 */
import { describe, it, expect, vi, afterEach, beforeAll, beforeEach } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent, act } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import {
  chooseCode, codeMenu, onScale, openCodeMenu, pressKey, progress, RatingServer, searchBox, shown, stubMenuDom, tab, tabs,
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
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 3 } }) }))
let projectId = 1
vi.mock('@/layouts/ProjectLayout', () => ({ useProjectLayout: () => ({ projectId, setBreadcrumbLabel: vi.fn() }) }))

import RatingSweep from './RatingSweep'

let server: RatingServer
/** The questions held open until the test lets one be answered. */
let held: (project: number, asked: Asked) => boolean
let release: (() => void) | null = null

function renderSweep() {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, retry: false } } })
  const tree = () => (
    <QueryClientProvider client={client}>
      <MemoryRouter><RatingSweep /></MemoryRouter>
    </QueryClientProvider>
  )
  const view = render(tree())
  return { rerender: () => view.rerender(tree()) }
}

/** Types as a person does: in the box, a character at a time. */
function type(text: string) {
  const box = searchBox()
  act(() => box.focus())
  for (let i = 1; i <= text.length; i++) fireEvent.change(box, { target: { value: text.slice(0, i) } })
}
const later = (ms: number) => act(async () => { await new Promise(r => setTimeout(r, ms)) })

beforeAll(stubMenuDom)
beforeEach(() => {
  projectId = 1
  release = null
  held = () => false
  server = new RatingServer()
  server.entries = [waiting(1), waiting(2), waiting(3, 9), waiting(4, 9), waiting(5, 9)]
  setMagnitude.mockReset().mockImplementation((s: number, c: number, v: number | null) => {
    server.rate(s, c, v)
    return Promise.resolve({})
  })
  getRatingQueue.mockReset().mockImplementation((project: number, asked: Asked) => (held(project, asked)
    ? new Promise(resolve => { release = () => resolve(server.answer(asked)) })
    : Promise.resolve(server.answer(asked))))
})
afterEach(cleanup)

describe('#1467 — the row stays as it was while a code’s answer is awaited', () => {
  beforeEach(() => { held = (_p, asked) => asked.codeId === 9 })

  it('the keyboard stays on the menu’s button, and the numbers stay — never "All codes 0"', async () => {
    renderSweep()
    await screen.findByText('Segment 1.')
    chooseCode('Pacing adherence')
    await waitFor(() => expect(release).not.toBeNull())
    await later(30)
    expect(screen.getByText('Loading your ratings…')).toBeInTheDocument()
    expect(document.activeElement).toBe(codeMenu())
    expect(codeMenu()).toHaveTextContent('Pacing adherence')
    // The last answer spans every code, so it answers for this one too.
    expect(tabs()).toEqual(['Unrated 3', 'Rated 0', 'All 3'])
    expect(progress()).toBe('3 waiting')
    expect(openCodeMenu()).toEqual(['All codes 5', 'District support 2', 'Pacing adherence 3'])
  })

  it('only the counts read the last answer: the walk waits for the new one', async () => {
    renderSweep()
    await screen.findByText('Segment 1.')
    chooseCode('Pacing adherence')
    await waitFor(() => expect(release).not.toBeNull())
    expect(shown()).toBeUndefined()
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument()
  })

  it('when it is answered, the scale takes the keyboard', async () => {
    renderSweep()
    await screen.findByText('Segment 1.')
    chooseCode('Pacing adherence')
    await waitFor(() => expect(release).not.toBeNull())
    await later(30)
    await act(async () => { release!() })
    await screen.findByText('Segment 3.')
    await waitFor(() => expect(onScale()).toBe(true))
  })

  it('a rating this pass made stays counted while the next answer is awaited', async () => {
    renderSweep()
    await screen.findByText('Segment 1.')
    pressKey('1')
    await screen.findByText('Segment 2.')
    chooseCode('Pacing adherence')
    await waitFor(() => expect(release).not.toBeNull())
    expect(openCodeMenu()).toEqual(['All codes 4', 'District support 1', 'Pacing adherence 3'])
  })
})

describe('D133 — the scale takes the keyboard after a change that hands it over', () => {
  it('🔴 an answer at hand whose walk starts on the SAME segment still moves it to the scale, and keeps it there', async () => {
    renderSweep()
    await screen.findByText('Segment 1.')
    chooseCode('District support')
    await waitFor(() => expect(onScale()).toBe(true))
    expect(shown()).toBe('Segment 1.')
    // Back to All codes, answered already, again on Segment 1. The menu gives the keyboard back to its own
    // button a moment after it closes, so the two compete.
    chooseCode('All codes')
    await waitFor(() => expect(onScale()).toBe(true))
    await later(50)
    expect(onScale()).toBe(true)
    expect(getRatingQueue).toHaveBeenCalledTimes(2)                 // All codes was not asked for again
  })

  it('a view CLICKED hands it over; arrowing through the views does not', async () => {
    renderSweep()
    await screen.findByText('Segment 1.')
    fireEvent.pointerDown(tab('All'))
    act(() => tab('All').focus())
    fireEvent.click(tab('All'))
    await screen.findByRole('heading', { name: 'Interview one' })
    // The arrow goes round to Unrated, whose scale must not take the keyboard from the views.
    fireEvent.keyDown(tab('All'), { key: 'ArrowRight' })
    await waitFor(() => expect(shown()).toBe('Segment 1.'))
    await later(30)
    expect(document.activeElement).toBe(tab('Unrated'))
    fireEvent.keyDown(tab('Unrated'), { key: 'ArrowLeft' })
    await waitFor(() => expect(shown()).toBeUndefined())
    fireEvent.pointerDown(tab('Unrated'))
    fireEvent.click(tab('Unrated'))
    await waitFor(() => expect(onScale()).toBe(true))
  })

  it('another project’s codes are never this one’s', async () => {
    held = project => project === 2
    const view = renderSweep()
    await screen.findByText('Segment 1.')
    projectId = 2
    view.rerender()
    await waitFor(() => expect(getRatingQueue).toHaveBeenCalledWith(2, expect.anything(), expect.anything()))
    expect(codeMenu()).toBeNull()
  })
})

describe('🔴 D430 — digits typed in the search never rate', () => {
  beforeEach(() => {
    server.entries = [
      waiting(1), { ...waiting(2), text: '3 years of support.' }, { ...waiting(4), text: '3 years, then nothing.' },
    ]
  })

  it('the segment a search brings up does not take the keyboard from the box', async () => {
    renderSweep()
    await screen.findByText('Segment 1.')
    type('3')
    await waitFor(() => expect(shown()).toBe('3 years of support.'))
    await later(30)
    expect(document.activeElement).toBe(searchBox())
    // What the next keys reach is the box.
    pressKey('1')
    pressKey('0')
    expect(setMagnitude).not.toHaveBeenCalled()
  })

  it('…nor when the box was only clicked into while an earlier answer was awaited', async () => {
    held = (_p, asked) => asked.view === 'unrated' && asked.search === undefined && release === null
    renderSweep()
    await waitFor(() => expect(release).not.toBeNull())
    act(() => searchBox().focus())
    await act(async () => { release!() })
    await screen.findByText('Segment 1.')
    expect(document.activeElement).toBe(searchBox())
  })

  it('a code chosen, then the box clicked into before its answer: the box keeps the keyboard', async () => {
    server.entries = [...server.entries, waiting(9, 9)]
    held = (_p, asked) => asked.codeId === 9
    renderSweep()
    await screen.findByText('Segment 1.')
    chooseCode('Pacing adherence')
    await waitFor(() => expect(release).not.toBeNull())
    await later(30)
    act(() => searchBox().focus())
    await act(async () => { release!() })
    await screen.findByText('Segment 9.')
    expect(document.activeElement).toBe(searchBox())
  })

  it('Enter goes to the scale: at once when the segment on screen is the answer', async () => {
    renderSweep()
    await screen.findByText('Segment 1.')
    type('3 years')
    await waitFor(() => expect(shown()).toBe('3 years of support.'))
    fireEvent.keyDown(searchBox(), { key: 'Enter' })
    expect(onScale()).toBe(true)
    expect(setMagnitude).not.toHaveBeenCalled()
  })

  it('Enter goes to the scale: with the answer, when it is pressed before it', async () => {
    held = (_p, asked) => asked.search === '3 years'
    renderSweep()
    await screen.findByText('Segment 1.')
    type('3 years')
    fireEvent.keyDown(searchBox(), { key: 'Enter' })               // inside the pause: asked now
    await waitFor(() => expect(release).not.toBeNull())
    expect(document.activeElement).toBe(searchBox())
    await act(async () => { release!() })
    await waitFor(() => expect(shown()).toBe('3 years of support.'))
    expect(onScale()).toBe(true)
  })

  it('after a rating the scale of the next one has the keyboard, with a search still in the box', async () => {
    renderSweep()
    await screen.findByText('Segment 1.')
    type('3 years')
    await waitFor(() => expect(shown()).toBe('3 years of support.'))
    fireEvent.keyDown(searchBox(), { key: 'Enter' })
    pressKey('1')
    await waitFor(() => expect(shown()).toBe('3 years, then nothing.'))
    expect(onScale()).toBe(true)
  })
})
