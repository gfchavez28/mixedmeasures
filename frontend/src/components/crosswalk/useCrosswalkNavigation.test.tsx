/**
 * Tests for useCrosswalkNavigation focus-row resolution (Phase 4.9).
 *
 * The hook reads `?focusRow=` (tagged form) on mount and scrolls the matching
 * row into view, falling through to the legacy `?focusRowId=N` (treated as
 * `eg:N`) with a console.warn deprecation. Behavior under test:
 *   - Legacy ?focusRowId=N → console.warn fires + scrolls to crosswalk-row-eg-N
 *   - Tagged ?focusRow=col:N → no warn + scrolls to crosswalk-row-col-N
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { MemoryRouter } from 'react-router'
import { useCrosswalkNavigation } from './useCrosswalkNavigation'

beforeEach(() => {
  vi.useFakeTimers()
  // jsdom doesn't implement scrollIntoView; the hook calls it after a
  // 50ms timer, which we flush in afterEach.
  Element.prototype.scrollIntoView =
    Element.prototype.scrollIntoView ?? (function () {} as Element['scrollIntoView'])
})

afterEach(() => {
  // Flush the hook's deferred setTimeout(applyFocus) before jsdom tears down,
  // otherwise document is undefined when the timer fires.
  act(() => {
    vi.runOnlyPendingTimers()
  })
  vi.useRealTimers()
  cleanup()
  vi.restoreAllMocks()
})

function Probe({ projectId }: { projectId: number }) {
  useCrosswalkNavigation({
    projectId,
    searchQuery: '',
    setSearchQuery: () => undefined,
    ready: true,
  })
  return <div data-testid={`crosswalk-row-eg-42`} />
}

/** The crosswalk page as it mounts: no rows until its three lists answer, then the grid. */
function LoadingPage({ ready }: { ready: boolean }) {
  useCrosswalkNavigation({ projectId: 1, searchQuery: '', setSearchQuery: () => undefined, ready })
  return ready ? <div data-testid="crosswalk-row-eg-5" /> : <p>Loading…</p>
}

// 🔴 #1993 — driven 2026-12-13b: the Data view's *Open School in crosswalk* opened
// `?focusRow=eg:5`, the hook looked 50 ms after mount, before the lists answered, logged
// "Stale focus target: crosswalk-row-eg-5 not found" and landed nowhere — over a row then on screen.
describe('#1993 — a `?focusRow=` target waits for the grid', () => {
  it('lands on the row once the lists answer, and says nothing while they load', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const scroll = vi.fn()
    Element.prototype.scrollIntoView = scroll as unknown as Element['scrollIntoView']
    const { rerender } = render(
      <MemoryRouter initialEntries={['/?focusRow=eg:5']}><LoadingPage ready={false} /></MemoryRouter>,
    )
    act(() => { vi.advanceTimersByTime(500) })
    expect(warn).not.toHaveBeenCalled()
    expect(scroll).not.toHaveBeenCalled()

    rerender(<MemoryRouter initialEntries={['/?focusRow=eg:5']}><LoadingPage ready /></MemoryRouter>)
    act(() => { vi.advanceTimersByTime(100) })
    expect(scroll).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-testid="crosswalk-row-eg-5"]')).toHaveClass('crosswalk-focus-highlight')
    expect(warn).not.toHaveBeenCalled()
  })

  it('a row the answered grid does not hold is still reported (once)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    render(<MemoryRouter initialEntries={['/?focusRow=eg:99']}><LoadingPage ready /></MemoryRouter>)
    act(() => { vi.advanceTimersByTime(100) })
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0][0]).toMatch(/Stale focus target: crosswalk-row-eg-99/)
  })
})

describe('#2129 — the group of the linked variables was deleted', () => {
  it('lands on their cards in Unassigned: scrolls to the first, highlights each', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const scroll = vi.fn()
    Element.prototype.scrollIntoView = scroll as unknown as Element['scrollIntoView']
    const showUngrouped = vi.fn(() => ['unassigned-card-1', 'unassigned-card-2'])
    function Page() {
      useCrosswalkNavigation({ projectId: 1, searchQuery: '', setSearchQuery: () => undefined, ready: true, showUngrouped })
      return <><i data-testid="unassigned-card-1" /><i data-testid="unassigned-card-2" /><i data-testid="unassigned-card-3" /></>
    }
    render(<MemoryRouter initialEntries={['/?focusRow=eg:7']}><Page /></MemoryRouter>)
    act(() => { vi.advanceTimersByTime(100) })
    expect(showUngrouped).toHaveBeenCalledWith(7)
    expect(scroll).toHaveBeenCalledTimes(1)
    const lit = [...document.querySelectorAll<HTMLElement>('.crosswalk-focus-highlight')].map((e) => e.dataset.testid)
    expect(lit).toEqual(['unassigned-card-1', 'unassigned-card-2'])
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('useCrosswalkNavigation focus-row resolution', () => {
  it('warns and resolves when legacy ?focusRowId=N is used', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    render(
      <MemoryRouter initialEntries={['/?focusRowId=42']}>
        <Probe projectId={1} />
      </MemoryRouter>,
    )
    expect(warn).toHaveBeenCalledOnce()
    expect(warn.mock.calls[0][0]).toMatch(/focusRowId.*deprecated/)
  })

  it('does NOT warn when tagged ?focusRow=eg:N is used', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    render(
      <MemoryRouter initialEntries={['/?focusRow=eg:42']}>
        <Probe projectId={1} />
      </MemoryRouter>,
    )
    // The hook may still warn for "stale focus target" if the testid isn't found
    // — filter for our deprecation message specifically.
    const deprecationCalls = warn.mock.calls.filter(c =>
      typeof c[0] === 'string' && c[0].includes('deprecated'),
    )
    expect(deprecationCalls).toHaveLength(0)
  })
})
