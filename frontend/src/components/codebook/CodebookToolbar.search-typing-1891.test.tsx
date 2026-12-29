import { useEffect } from 'react'
import { describe, it, expect, afterEach } from 'vitest'
import { render, cleanup, fireEvent, screen, act, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { TooltipProvider } from '@/components/ui/tooltip'
import { searchBoxReducer, useCodebookState } from '@/hooks/useCodebookState'
import CodebookToolbar from './CodebookToolbar'

/**
 * #1891 — the Codebook's *Filter codes…* box dropped typed characters.
 *
 * Its value was read straight from the URL, and a URL write renders a TRANSITION later
 * (`url-state.md` §2): until it committed, React kept the box at the OLD value, so the next
 * keystroke landed on the old text — *fidelity* typed at machine speed left `?search=y`
 * (the 2026-12-06e `/ux-audit`, D2 F1). The box now keeps its own text; the URL follows.
 *
 * A keystroke is the box's CURRENT value plus a character, dispatched as an input event —
 * what a keyboard does. Three in one `act` is three before any transition can commit.
 * The real toolbar and the real hook, in a router (the `CodebookToolbar.reset.test.tsx`
 * harness).
 */

afterEach(cleanup)

const seen = { search: '' }
const nav: { go: ((to: string) => void) | null } = { go: null }

function Harness() {
  const cb = useCodebookState()
  const { search } = useLocation()
  const navigate = useNavigate()
  useEffect(() => { nav.go = to => navigate(to) }, [navigate])
  useEffect(() => { seen.search = search }, [search])
  const noop = () => {}
  return (
    <CodebookToolbar
      cb={cb} searchMatchCount={0} diagnostics={{} as never} totalCodes={1} totalCategories={0}
      treeData={undefined} isEmpty={false} hidePanelOpen={false} onToggleHidePanel={noop}
      hiddenCount={0} hiddenTooltip="" projectId={1} onCreateCode={noop} onCreateCategory={noop}
      onManageCodeSets={noop} onTreeExport={noop} onOverviewExport={noop} dataSegMax={20} blindToggle={null}
    />
  )
}

function renderAt(search = '') {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <MemoryRouter initialEntries={[`/projects/1/analysis/codebook${search}`]}>
          <Harness />
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  )
}

const box = () => screen.getByPlaceholderText('Filter codes…') as HTMLInputElement
const press = (ch: string) => fireEvent.change(box(), { target: { value: box().value + ch } })
const urlSearch = () => new URLSearchParams(seen.search).get('search')

describe('#1891 — the Codebook filter box keeps every character typed', () => {
  it('three keystrokes in one tick: the box and the filter both read them all', async () => {
    renderAt()
    act(() => { press('f'); press('i'); press('d') })
    expect(box().value).toBe('fid')
    await waitFor(() => expect(urlSearch()).toBe('fid'))
  })

  it('a slower typist is unchanged (positive control)', async () => {
    renderAt()
    for (const ch of 'fid') {
      act(() => { press(ch) })
      await waitFor(() => expect(urlSearch()).toBe(box().value))
    }
    expect(box().value).toBe('fid')
  })

  it('Clear empties the box and the filter', async () => {
    renderAt('?search=fid')
    expect(box().value).toBe('fid')
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Clear search' })) })
    expect(box().value).toBe('')
    await waitFor(() => expect(urlSearch()).toBeNull())
  })

  it('a navigation that carries another search shows it in the box', async () => {
    // A link or Back while the page is open: the URL is the truth then, read at the
    // location commit (`url-state.md` §2's one sanctioned comparison).
    renderAt('?search=fid')
    act(() => { nav.go!('/projects/1/analysis/codebook?search=rapport') })
    await waitFor(() => expect(box().value).toBe('rapport'))
  })

  it('another control’s write does not wipe what is being typed', async () => {
    renderAt()
    act(() => {
      press('f')
      fireEvent.click(screen.getByRole('tab', { name: 'Overview' }))
      press('i')
    })
    expect(box().value).toBe('fi')
    await waitFor(() => expect(urlSearch()).toBe('fi'))
    expect(new URLSearchParams(seen.search).get('mode')).toBe('overview')
  })
})

/**
 * The decision at a location commit, pure: a browser can commit an EARLIER keystroke's
 * location after the box has moved on (React renders transition lanes separately), which a
 * jsdom router never does — the page tests above pass with this case broken.
 */
describe('#1891 — the box’s text and its writes (`searchBoxReducer`)', () => {
  const typed = (value: string) => ({ type: 'typed' as const, value })
  const at = (urlSearch: string) => ({ type: 'location' as const, urlSearch })
  const afterTyping = (word: string) =>
    [...word].reduce((box, _ch, i) => searchBoxReducer(box, typed(word.slice(0, i + 1))), { text: '', writes: [] as readonly string[] })

  it('typing shows the text at once and records every write', () => {
    expect(afterTyping('fid')).toEqual({ text: 'fid', writes: ['f', 'fi', 'fid'] })
  })
  it('an earlier keystroke’s location, arriving late, does not take back what was typed since', () => {
    expect(searchBoxReducer(afterTyping('fid'), at('f'))).toEqual({ text: 'fid', writes: ['f', 'fi', 'fid'] })
  })
  it('in step: nothing is pending any more', () => {
    expect(searchBoxReducer(afterTyping('fid'), at('fid'))).toEqual({ text: 'fid', writes: [] })
  })
  it('a value the box never wrote came from outside it, and is shown', () => {
    expect(searchBoxReducer(afterTyping('fid'), at('rapport'))).toEqual({ text: 'rapport', writes: [] })
    expect(searchBoxReducer({ text: 'fid', writes: [] }, at(''))).toEqual({ text: '', writes: [] })
  })
  it('a location that changes nothing returns the same state, so nothing re-renders', () => {
    const box = { text: 'fid', writes: [] as readonly string[] }
    expect(searchBoxReducer(box, at('fid'))).toBe(box)
  })
})
