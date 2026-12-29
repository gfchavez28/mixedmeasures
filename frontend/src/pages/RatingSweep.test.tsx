/**
 * RatingSweep — *Unrated*, the walk (#35 variant B, row 45 (ii)).
 *
 * What only a page test can prove, and each pin is a decision from the build:
 *
 *   · a segment entry and a dataset-cell entry commit through DIFFERENT
 *     endpoints, chosen in ONE place (`lib/rating-commit.ts`) — the routing is
 *     the whole reason that module exists, and a page that got it wrong would
 *     404 on half its queue;
 *   · Esc SKIPS and writes NOTHING — an unrated application is already unrated,
 *     and a `null` PATCH would clear a merge-conflict flag the coder never
 *     adjudicated;
 *   · the strip opens with NO cursor here, so Enter alone commits nothing (the
 *     component half is pinned in `MagnitudeStrip.test.tsx`; this is the pin
 *     that the PAGE passes the mode);
 *   · the codes are named from the SERVER's counts, never from the batch.
 *
 * The two lists, the search and the address are `RatingSweep.lists-1949.test.tsx`'s; what an answer
 * that lands late may do is `RatingSweep.refetch.test.tsx`'s.
 */
import { describe, it, expect, vi, afterEach, beforeAll, beforeEach } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import {
  BIPOLAR, chooseCode, codeMenu, onScale, openCodeMenu, pressKey, progress, RatingServer, ratingEntry, shown,
  stubMenuDom, tab, tabs, waiting, type Asked,
} from '@/test-support/rating-server'

const getRatingQueue = vi.fn()
const setMagnitude = vi.fn()
const setTextMagnitude = vi.fn()
/** #1905 — the codes list says why there is nothing to rate. */
const listCodes = vi.fn()

vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  return {
    ...actual,
    codesApi: { ...actual.codesApi, list: (...a: unknown[]) => listCodes(...a) },
    codingApi: {
      ...actual.codingApi,
      getRatingQueue: (...a: unknown[]) => getRatingQueue(...a),
      setMagnitude: (...a: unknown[]) => setMagnitude(...a),
    },
    textCodingApi: { ...actual.textCodingApi, setMagnitude: (...a: unknown[]) => setTextMagnitude(...a) },
  }
})
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 3 } }) }))
vi.mock('@/layouts/ProjectLayout', () => ({ useProjectLayout: () => ({ projectId: 1, setBreadcrumbLabel: vi.fn() }) }))

import RatingSweep from './RatingSweep'

let server: RatingServer

function renderSweep(at = '/') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[at]}><RatingSweep /></MemoryRouter>
    </QueryClientProvider>,
  )
}

/** The two built-in universal codes, and the project's own. */
const codesList = (own: { magnitude_scale: typeof BIPOLAR | null }[]) => ({
  codes: [
    { id: 1, name: 'Unsubstantive/Artifact', is_universal: true, magnitude_scale: null },
    { id: 2, name: 'Unclear', is_universal: true, magnitude_scale: null },
    ...own.map((c, i) => ({ id: 7 + i, name: `Code ${i}`, is_universal: false, ...c })),
  ],
})

beforeAll(stubMenuDom)
beforeEach(() => {
  server = new RatingServer()
  server.entries = [ratingEntry()]
  listCodes.mockReset().mockResolvedValue(codesList([{ magnitude_scale: BIPOLAR }]))
  getRatingQueue.mockReset().mockImplementation((_p: number, asked: Asked) => Promise.resolve(server.answer(asked)))
  setMagnitude.mockReset().mockImplementation((s: number, c: number, v: number | null) => {
    server.rate(s, c, v)
    return Promise.resolve({})
  })
  setTextMagnitude.mockReset().mockResolvedValue({})
})
afterEach(cleanup)

describe('the segment and its instrument', () => {
  it('shows one segment with its source and its declared scale', async () => {
    renderSweep()
    expect(await screen.findByText(/district has been supportive/i)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /Interview one/ })).toBeInTheDocument()
    expect(screen.getByRole('radiogroup', { name: /District support/ })).toBeInTheDocument()
  })

  it('says how many are waiting rather than a percentage', async () => {
    server.entries = Array.from({ length: 12 }, (_, i) => waiting(60 + i))
    renderSweep()
    await screen.findByText('Segment 60.')
    expect(progress()).toBe('12 waiting')
  })

  it('🔴 opens with NO cursor, so Enter alone commits nothing', async () => {
    renderSweep()
    await screen.findByRole('radiogroup')
    pressKey('Enter')
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument())
    expect(setMagnitude).not.toHaveBeenCalled()
  })

  it('says what a GROUPED rating will cover', async () => {
    server.entries = [ratingEntry({ n_targets: 3 })]
    renderSweep()
    expect(await screen.findByText(/covers 3 grouped segments/i)).toBeInTheDocument()
  })

  it('a clip with no label says so rather than rendering an empty quote', async () => {
    server.entries = [ratingEntry({ text: '', source_type: 'observation', start_time: 12, end_time: 20 })]
    renderSweep()
    expect(await screen.findByText(/no text on this clip/i)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /0:12–0:20/ })).toBeInTheDocument()
  })

  it('🔴 #2116 — shows ALL the words, however many', async () => {
    const long = 'One sentence of what they said. '.repeat(60).trim()
    server.entries = [ratingEntry({ text: long })]
    renderSweep()
    await screen.findByRole('radiogroup')
    expect(shown()).toBe(long)
  })

  it('🔴 #2270 — the scale that takes the keyboard is described by the words it is for, the next ones too', async () => {
    server.entries = [ratingEntry(), ratingEntry({ segment_id: 52, text: '', source_type: 'observation', start_time: 12 })]
    renderSweep()
    await screen.findByRole('radiogroup')
    expect(document.activeElement).toHaveAccessibleDescription('The district has been supportive throughout.')
    pressKey('1')
    await screen.findByText(/no text on this clip/i)
    expect(document.activeElement).toHaveAttribute('role', 'radiogroup')
    expect(document.activeElement).toHaveAccessibleDescription('No text on this clip.')
  })

  it('D432 — an unrated one that a merged copy had rated says so', async () => {
    server.entries = [ratingEntry({ other_copy_ratings: [0] })]
    renderSweep()
    expect(await screen.findByText('A merged copy of your coding rated this 0. Choose a number to settle it.')).toBeInTheDocument()
  })
})

describe('committing routes to the right endpoint', () => {
  it('a SEGMENT entry commits through the segment endpoint', async () => {
    renderSweep()
    await screen.findByRole('radiogroup')
    pressKey('1')
    await waitFor(() => expect(setMagnitude).toHaveBeenCalledWith(51, 7, 1))
    expect(setTextMagnitude).not.toHaveBeenCalled()
  })

  it('🔴 a DATASET CELL entry commits through the text-coding endpoint', async () => {
    // The two endpoints differ in shape as well as in path — this one is
    // body-keyed on the cell — so a page that routed by habit would 404.
    server.entries = [ratingEntry({
      target_kind: 'dataset_value', segment_id: null, dataset_value_id: 88,
      source_type: 'column', source_label: 'Staff survey › changed', record_identifier: 'R0007',
    })]
    renderSweep()
    await screen.findByRole('radiogroup')
    pressKey('1')
    await waitFor(() => expect(setTextMagnitude).toHaveBeenCalledWith(1, { dataset_value_id: 88, code_id: 7, magnitude: 1 }))
    expect(setMagnitude).not.toHaveBeenCalled()
  })

  it('🔴 commits a rating of ZERO — it is a judgement, not an absence', async () => {
    renderSweep()
    await screen.findByRole('radiogroup')
    pressKey('0')
    await waitFor(() => expect(setMagnitude).toHaveBeenCalledWith(51, 7, 0))
  })

  it('advances to the next one after a commit', async () => {
    server.entries = [ratingEntry(), waiting(52)]
    renderSweep()
    await screen.findByText(/district has been supportive/i)
    pressKey('1')
    expect(await screen.findByText('Segment 52.')).toBeInTheDocument()
  })

  it('shows the SERVER’s reason when a rating is refused', async () => {
    setMagnitude.mockRejectedValue({
      status: 400, response: { data: { detail: '“District support” is inactive. Restore it before rating it.' } },
    })
    const { toast } = await import('sonner')
    const error = vi.spyOn(toast, 'error').mockImplementation(() => '' as never)
    renderSweep()
    await screen.findByRole('radiogroup')
    pressKey('1')
    await waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining('Restore it before rating it')))
    error.mockRestore()
  })
})

describe('skipping writes nothing', () => {
  beforeEach(() => { server.entries = [ratingEntry(), waiting(52)] })

  it('🔴 Esc advances WITHOUT a request', async () => {
    renderSweep()
    await screen.findByText(/district has been supportive/i)
    pressKey('Escape')
    expect(await screen.findByText('Segment 52.')).toBeInTheDocument()
    expect(setMagnitude).not.toHaveBeenCalled()
    expect(setTextMagnitude).not.toHaveBeenCalled()
  })

  it('the Skip button does the same and names what it does', async () => {
    renderSweep()
    await screen.findByText(/district has been supportive/i)
    fireEvent.click(screen.getByRole('button', { name: /leave unrated and go on/i }))
    expect(await screen.findByText('Segment 52.')).toBeInTheDocument()
    expect(setMagnitude).not.toHaveBeenCalled()
  })

  it('Previous is disabled on the first one and reachable after moving on', async () => {
    renderSweep()
    await screen.findByText(/district has been supportive/i)
    const back = () => screen.getByRole('button', { name: /^Previous/ })
    expect(back()).toBeDisabled()
    pressKey('Escape')
    await screen.findByText('Segment 52.')
    fireEvent.click(back())
    expect(await screen.findByText(/district has been supportive/i)).toBeInTheDocument()
  })
})

/**
 * 🔴 **#979 — the filter narrows the WALK and never the MENU.** `per_code` spans every code whatever is
 * chosen, and the fake server does as the real one does, or none of this is visible.
 */
describe('the code menu', () => {
  beforeEach(() => {
    server.entries = [waiting(51), waiting(52), waiting(53), ...[90, 91, 92, 93, 94].map(s => waiting(s, 9))]
  })

  it('🔴 names a code from the SERVER’s counts, not from the batch', async () => {
    server.batch = 2                                    // Pacing has nothing on screen to be named from
    renderSweep()
    await screen.findByText('Segment 51.')
    expect(openCodeMenu()).toEqual(['All codes 8', 'District support 3', 'Pacing adherence 5'])
  })

  it('choosing a code asks for it alone and restarts the walk', async () => {
    renderSweep()
    await screen.findByText('Segment 51.')
    chooseCode('Pacing adherence')
    expect(await screen.findByText('Segment 90.')).toBeInTheDocument()
    expect(getRatingQueue).toHaveBeenLastCalledWith(1, expect.objectContaining({ view: 'unrated', codeId: 9 }), expect.anything())
    expect(progress()).toBe('5 waiting')
    expect(codeMenu()).toHaveTextContent(/^Pacing adherence$/)      // the name alone, not the item's count (#1561)
  })

  it('#1765 (AL-36): with ONE code to rate there is no menu — it and All codes are one list', async () => {
    server.entries = [waiting(51)]
    renderSweep()
    expect(await screen.findByText('Segment 51.')).toBeInTheDocument()      // the page has answered
    expect(codeMenu()).toBeNull()
  })

  it('D430 — a code with nothing WAITING is still a code to choose', async () => {
    server.entries = [waiting(51), ratingEntry({ segment_id: 90, code_id: 9, rating: 1 })]
    renderSweep()
    await screen.findByText('Segment 51.')
    expect(openCodeMenu()).toEqual(['All codes 1', 'District support 1', 'Pacing adherence 0'])
  })

  it('🔴 "All codes" counts EVERY code while one is chosen', async () => {
    renderSweep()
    await screen.findByText('Segment 51.')
    chooseCode('Pacing adherence')
    await screen.findByText('Segment 90.')
    expect(openCodeMenu()[0]).toBe('All codes 8')
  })

  it('a finished code says where the rest of the work is, and the menu stays', async () => {
    server.entries = [waiting(51), waiting(52), waiting(53), waiting(90, 9)]
    renderSweep()
    await screen.findByText('Segment 51.')
    chooseCode('Pacing adherence')
    await screen.findByText('Segment 90.')
    pressKey('1')
    expect(await screen.findByText('Nothing left to rate for this code. 3 still waiting on other codes.')).toBeInTheDocument()
    expect(openCodeMenu()).toEqual(['All codes 3', 'District support 3', 'Pacing adherence 0'])
  })

  it('🔴 a code nobody knows about can still be left — the menu is the only way out of it', async () => {
    getRatingQueue.mockImplementation((_p: number, asked: Asked) => Promise.resolve(asked.codeId === 9
      ? { ...server.answer(asked), entries: [], per_code: [] } : server.answer(asked)))
    renderSweep()
    await screen.findByText('Segment 51.')
    chooseCode('Pacing adherence')
    expect(await screen.findByText('Nothing left to rate for this code.')).toBeInTheDocument()
    chooseCode('All codes')
    expect(await screen.findByText('Segment 51.')).toBeInTheDocument()
  })

  it('🔴 the count does not subtract a rating given on ANOTHER code', async () => {
    renderSweep()
    await screen.findByText('Segment 51.')
    pressKey('1')                                       // rates one on District support, under All codes
    await screen.findByText('Segment 52.')
    chooseCode('Pacing adherence')
    await screen.findByText('Segment 90.')
    expect(progress()).toBe('5 waiting')
  })
})

describe('the end of what waits', () => {
  it('rating the last one says everything is rated, and leads to the ratings', async () => {
    renderSweep()
    await screen.findByRole('radiogroup')
    pressKey('1')
    expect(await screen.findByText(/Everything you have coded with a rating scale is rated\./)).toBeInTheDocument()
    expect(progress()).toBe('Nothing waiting · 1 rated in this pass')
    // D428: the page does not turn by itself.
    expect(tab('Unrated')).toHaveAttribute('aria-selected', 'true')
    expect(tabs()).toEqual(['Unrated 0', 'Rated 1', 'All 1'])
    fireEvent.click(screen.getByRole('button', { name: 'See your ratings' }))
    expect(await screen.findByRole('button', { name: /district has been supportive/i })).toBeInTheDocument()
    expect(tab('Rated')).toHaveAttribute('aria-selected', 'true')
  })

  it('#1946 (c) — a coder with nothing to rate is told why, with a link to where a scale is set', async () => {
    server.entries = []
    const said: [Parameters<typeof codesList>[0], string][] = [
      [[], 'There are no codes to rate yet.'],
      [[{ magnitude_scale: null }], 'No code in use has a rating scale yet.'],
      [[{ magnitude_scale: BIPOLAR }], 'You have not coded anything with a rating scale yet.'],
    ]
    for (const [codes, sentence] of said) {
      listCodes.mockResolvedValue(codesList(codes))
      const { unmount } = renderSweep()
      expect(await screen.findByText(sentence)).toBeInTheDocument()
      const link = screen.getByRole('link', { name: 'Codebook page' })
      expect(link).toHaveAttribute('href', '/projects/1/analysis/codebook')
      expect(link.closest('p')).toHaveTextContent(/or from a code’s Options menu on a coding page/)
      expect(screen.queryByText(/is rated/i)).toBeNull()
      unmount()
    }
  })

  it('#1905 — while the codes list cannot be read, it claims only what the page’s own answer supports', async () => {
    server.entries = []
    listCodes.mockRejectedValue(new Error('offline'))
    renderSweep()
    expect(await screen.findByText('You have not coded anything with a rating scale yet.')).toBeInTheDocument()
  })

  it('a failed load says so, with the server’s reason and a way to try again', async () => {
    getRatingQueue.mockRejectedValue({ status: 404, response: { data: { detail: 'Project not found' } } })
    renderSweep()
    expect(await screen.findByRole('alert')).toHaveTextContent('Project not found')
    expect(screen.queryByText(/nothing/i, { selector: 'p.outline-none' })).toBeNull()
    getRatingQueue.mockImplementation((_p: number, asked: Asked) => Promise.resolve(server.answer(asked)))
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText(/district has been supportive/i)).toBeInTheDocument()
  })
})

describe('what the controls announce (a11y-name-sweep run 6)', () => {
  it('🔴 Skip and Previous are named STARTING with the word on them (WCAG 2.5.3)', async () => {
    renderSweep()
    await screen.findByRole('radiogroup')
    for (const visible of ['Skip', 'Previous']) {
      expect(screen.getByRole('button', { name: new RegExp(`^${visible}\\b`) })).toHaveTextContent(visible)
    }
  })

  it('🔴 skipping the LAST one moves focus to "Load the next batch", described by the sentence', async () => {
    renderSweep()
    await screen.findByRole('radiogroup')
    pressKey('Escape')
    const next = await screen.findByRole('button', { name: /load the next batch/i })
    await waitFor(() => expect(document.activeElement).toBe(next))
    expect(next).toHaveAccessibleDescription('That batch is done. 1 still waiting.')
    // …and the next batch brings the skipped one back, on the scale.
    fireEvent.click(next)
    expect(await screen.findByText(/district has been supportive/i)).toBeInTheDocument()
    expect(onScale()).toBe(true)
  })

  it('🔴 rating the last one, with nothing left, moves focus to the sentence that says so', async () => {
    renderSweep()
    await screen.findByRole('radiogroup')
    pressKey('1')
    const sentence = await screen.findByText(/Everything you have coded with a rating scale is rated\./)
    await waitFor(() => expect(document.activeElement).toBe(sentence))
  })

  it('a page that opens with nothing to walk does NOT pull focus into itself', async () => {
    server.entries = [ratingEntry({ rating: 1 })]
    renderSweep('/?view=unrated')
    await screen.findByText(/Everything you have coded with a rating scale is rated\./)
    expect(document.activeElement).toBe(document.body)
  })
})
