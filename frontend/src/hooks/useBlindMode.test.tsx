/**
 * Track J · J2-5 blind mode (DEC-G) — useBlindMode: default-on for multi-coder,
 * all-but-self hidden set, persisted reveal + log, recenter on coder switch.
 */
import { StrictMode } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest'
import { renderHook, act, cleanup } from '@testing-library/react'

vi.mock('@/lib/auth-context', () => ({ useAuth: vi.fn() }))
vi.mock('@/hooks/useCoders', () => ({ useCoders: vi.fn() }))
vi.mock('@/lib/api', () => ({
  codeAnalysisApi: { revealBlindMode: vi.fn().mockResolvedValue({ logged: true }) },
}))

import {
  useBlindMode, readRevealed, revealColleaguesWork, forgetBlindReveals, forgetEveryBlindReveal,
} from './useBlindMode'
import { useAuth } from '@/lib/auth-context'
import { useCoders } from '@/hooks/useCoders'
import { codeAnalysisApi } from '@/lib/api'
import { isCoderVisible } from '@/lib/coder-color'

/**
 * #989 — the roster is TWO facts now and blind mode reads the HUMAN one. These
 * helpers set both, so a test that means "two people" cannot accidentally be
 * asserting on the any-kind count.
 */
const setRoster = (multiCoder: boolean, selfId: number | null = 1) => {
  (useAuth as unknown as Mock).mockReturnValue({ user: selfId == null ? null : { id: selfId } })
  ;(useCoders as unknown as Mock).mockReturnValue({
    coders: multiCoder
      ? [{ id: 1, username: 'Me' }, { id: 2, username: 'Alice' }, { id: 3, username: 'Bob' }]
      : [{ id: 1, username: 'Me' }],
    coderMap: new Map(),
    multiCoder,
    multiHumanCoder: multiCoder,
    machineCoders: [],
    status: 'ready',
  })
}

/**
 * #989 — ONE person and ONE machine. `multiCoder` is TRUE (attribution UI is
 * wanted: the model's codings must be distinguishable from yours) and
 * `multiHumanCoder` is FALSE. Blind mode must stay OFF: there is no colleague
 * whose reading could anchor yours, and "Reveal colleagues' work" would be
 * naming a model a colleague.
 */
const setHumanPlusMachineRoster = (selfId: number | null = 1) => {
  (useAuth as unknown as Mock).mockReturnValue({ user: selfId == null ? null : { id: selfId } })
  ;(useCoders as unknown as Mock).mockReturnValue({
    coders: [{ id: 1, username: 'Me' }, { id: 9, username: 'GPT-Coder', coder_type: 'ai' }],
    coderMap: new Map(),
    multiCoder: true,
    multiHumanCoder: false,
    machineCoders: [{ id: 9, username: 'GPT-Coder', coder_type: 'ai' }],
    status: 'ready',
  })
}

/** #964 — the roster has not ANSWERED: `useCoders` then reports no coders and
 * `multiCoder: false`, exactly the shape a one-person roster has. */
const setUnansweredRoster = (status: 'loading' | 'failed', selfId: number | null = 1) => {
  (useAuth as unknown as Mock).mockReturnValue({ user: selfId == null ? null : { id: selfId } })
  ;(useCoders as unknown as Mock).mockReturnValue({
    coders: [], coderMap: new Map(), multiCoder: false, multiHumanCoder: false,
    machineCoders: [], status,
  })
}

// jsdom 29's Storage proxy has uneven function binding under this vitest config;
// install a clean in-memory shim per test (mirrors useMutedDatasetDots.test).
let store: Record<string, string> = {}
beforeEach(() => {
  store = {}
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => (k in store ? store[k] : null),
      setItem: (k: string, v: string) => { store[k] = String(v) },
      removeItem: (k: string) => { delete store[k] },
      clear: () => { store = {} },
      get length() { return Object.keys(store).length },
      key: (i: number) => Object.keys(store)[i] ?? null,
    },
  })
  vi.clearAllMocks()
})
afterEach(() => { store = {}; cleanup() })

describe('useBlindMode', () => {
  it('defaults ON for a multi-coder project with no persisted reveal', () => {
    setRoster(true, 1)
    const { result } = renderHook(() => useBlindMode(99))
    expect(result.current.blind).toBe(true)
    expect(result.current.withholding).toBe(true)
    expect(result.current.settled).toBe(true)
    expect([...(result.current.blindLens as Set<number>)].sort()).toEqual([2, 3]) // all-but-self
  })

  it('the all-but-self set hides colleagues but never self or unattributed (the no-leak lens)', () => {
    setRoster(true, 1)
    const { result } = renderHook(() => useBlindMode(99))
    const hidden = result.current.blindLens
    expect(isCoderVisible(2, hidden)).toBe(false) // Alice hidden
    expect(isCoderVisible(3, hidden)).toBe(false) // Bob hidden
    expect(isCoderVisible(1, hidden)).toBe(true)  // self always shown
    expect(isCoderVisible(null, hidden)).toBe(true) // unattributed always shown
  })

  it('is never blind — and withholds nothing — once a single-coder roster has ANSWERED', () => {
    setRoster(false, 1)
    const { result } = renderHook(() => useBlindMode(99))
    expect(result.current.blind).toBe(false)
    expect(result.current.withholding).toBe(false)
    expect(result.current.settled).toBe(true)
  })

  describe('#964 — an unanswered roster fails CLOSED', () => {
    it.each(['loading', 'failed'] as const)(
      'while the roster is %s: withholds, claims nothing, and hides every colleague WITHOUT knowing who they are',
      (status) => {
        setUnansweredRoster(status, 1)
        const { result } = renderHook(() => useBlindMode(99))
        // The claim waits: no surface may say "blind mode is on" yet.
        expect(result.current.blind).toBe(false)
        expect(result.current.settled).toBe(false)
        // The act does not wait.
        expect(result.current.withholding).toBe(true)
        const lens = result.current.blindLens
        expect(isCoderVisible(1, lens)).toBe(true)      // self
        expect(isCoderVisible(null, lens)).toBe(true)   // unattributed
        // Ids the (empty) roster never named — the case a hide set cannot express.
        expect(isCoderVisible(2, lens)).toBe(false)
        expect(isCoderVisible(4242, lens)).toBe(false)
      },
    )

    it('a coder who revealed is not withheld while the roster loads, and the state is settled', () => {
      localStorage.setItem('mm-blind-revealed-99-1', '1')
      setUnansweredRoster('loading', 1)
      const { result } = renderHook(() => useBlindMode(99))
      expect(result.current.withholding).toBe(false)
      expect(result.current.blind).toBe(false)
      expect(result.current.settled).toBe(true)
    })

    it('with no active coder the unanswered-roster lens hides every attributed coding', () => {
      setUnansweredRoster('loading', null)
      const { result } = renderHook(() => useBlindMode(99))
      expect(isCoderVisible(1, result.current.blindLens)).toBe(false)
      expect(isCoderVisible(null, result.current.blindLens)).toBe(true)
    })

    it('switches to the roster-derived set when the roster answers, keeping its identity stable between', () => {
      setUnansweredRoster('loading', 1)
      const { result, rerender } = renderHook(() => useBlindMode(99))
      const first = result.current.blindLens
      rerender()
      expect(result.current.blindLens).toBe(first) // memoized — rows compare by identity
      setRoster(true, 1)
      rerender()
      expect(result.current.blind).toBe(true)
      expect([...(result.current.blindLens as Set<number>)].sort()).toEqual([2, 3])
    })
  })

  it('toggleReveal un-blinds, persists the override, and logs the reveal', () => {
    setRoster(true, 1)
    const { result } = renderHook(() => useBlindMode(99))
    act(() => result.current.toggleReveal('workbench'))
    expect(result.current.blind).toBe(false)
    expect(localStorage.getItem('mm-blind-revealed-99-1')).toBe('1')
    expect(codeAnalysisApi.revealBlindMode).toHaveBeenCalledWith(99, { surface: 'workbench' })
  })

  it('re-hiding clears the override and does NOT log again', () => {
    setRoster(true, 1)
    const { result } = renderHook(() => useBlindMode(99))
    act(() => result.current.toggleReveal('workbench')) // reveal (1 log)
    act(() => result.current.toggleReveal())             // re-hide (no log)
    expect(result.current.blind).toBe(true)
    expect(localStorage.getItem('mm-blind-revealed-99-1')).toBeNull()
    expect(codeAnalysisApi.revealBlindMode).toHaveBeenCalledTimes(1)
  })

  it('starts revealed when the persisted flag is set for this (project, coder)', () => {
    localStorage.setItem('mm-blind-revealed-99-1', '1')
    setRoster(true, 1)
    const { result } = renderHook(() => useBlindMode(99))
    expect(result.current.blind).toBe(false)
  })

  it('recenters the hidden set + re-blinds when the active coder switches', () => {
    setRoster(true, 1)
    const { result, rerender } = renderHook(() => useBlindMode(99))
    expect([...(result.current.blindLens as Set<number>)].sort()).toEqual([2, 3])
    setRoster(true, 2) // coder switched to id 2 (no reveal flag for coder 2)
    rerender()
    expect(result.current.blind).toBe(true)
    expect([...(result.current.blindLens as Set<number>)].sort()).toEqual([1, 3]) // all-but-self=2
  })

  it('logs the reveal exactly ONCE under StrictMode (side effects are outside the setState updater)', () => {
    // Regression: a reveal-log fired from inside the setRevealed updater double-fires
    // under StrictMode's updater double-invoke → two audit rows per reveal. Caught live.
    setRoster(true, 1)
    const { result } = renderHook(() => useBlindMode(99), {
      wrapper: ({ children }) => <StrictMode>{children}</StrictMode>,
    })
    act(() => result.current.toggleReveal('workbench'))
    expect(codeAnalysisApi.revealBlindMode).toHaveBeenCalledTimes(1)
  })

  /**
   * #1530/#1531 (1.5.9) — ONE state per (project, coder), however many surfaces hold it. Driven:
   * a reveal in the Export dialog (a persistent layout overlay with its own instance) left the
   * analysis page behind it reading "Colleagues hidden" and keeping its blind scope.
   */
  describe('every mounted instance hears a toggle', () => {
    it('a reveal through one instance un-blinds the other; re-hiding re-blinds it', () => {
      setRoster(true, 1)
      const page = renderHook(() => useBlindMode(99))
      const dialog = renderHook(() => useBlindMode(99))
      act(() => dialog.result.current.toggleReveal('export'))
      expect(page.result.current.blind).toBe(false)
      expect(page.result.current.withholding).toBe(false)
      act(() => page.result.current.toggleReveal())
      expect(dialog.result.current.blind).toBe(true)
      expect(codeAnalysisApi.revealBlindMode).toHaveBeenCalledTimes(1)   // one act, one log
    })

    it('another project, or another coder, is not touched', () => {
      setRoster(true, 1)
      const other = renderHook(() => useBlindMode(100))
      const here = renderHook(() => useBlindMode(99))
      act(() => here.result.current.toggleReveal('export'))
      expect(here.result.current.blind).toBe(false)
      expect(other.result.current.blind).toBe(true)
    })

    it('holds when storage is unavailable — the event carries the value', () => {
      setRoster(true, 1)
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        value: { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('denied') }, removeItem: () => {} },
      })
      const page = renderHook(() => useBlindMode(99))
      const dialog = renderHook(() => useBlindMode(99))
      act(() => dialog.result.current.toggleReveal('export'))
      expect(page.result.current.blind).toBe(false)
    })
  })
})

/**
 * #1771 (decided 2026-11-23b) — the worked example's door reveals with no instance mounted: its
 * coding is two fictional coders', and blind mode would withhold all of it from the opener. It is
 * the ONE spelling of a reveal, which the toggle's reveal arm calls too.
 */
describe('revealColleaguesWork — a reveal made outside an instance', () => {
  it('stores the flag, logs the reveal once, and an instance mounted later starts revealed', () => {
    setRoster(true, 1)
    revealColleaguesWork(99, 1, 'example_project')
    expect(localStorage.getItem('mm-blind-revealed-99-1')).toBe('1')
    expect(codeAnalysisApi.revealBlindMode).toHaveBeenCalledTimes(1)
    expect(codeAnalysisApi.revealBlindMode).toHaveBeenCalledWith(99, { surface: 'example_project' })
    const { result } = renderHook(() => useBlindMode(99))
    expect(result.current.blind).toBe(false)
    expect(result.current.withholding).toBe(false)
  })

  it('an instance already mounted hears it; another coder and another project do not', () => {
    setRoster(true, 1)
    const here = renderHook(() => useBlindMode(99))
    const other = renderHook(() => useBlindMode(100))
    // Another coder's reveal of THIS project first: coder 1's instance stays blind.
    act(() => revealColleaguesWork(99, 2, 'example_project'))
    expect(localStorage.getItem('mm-blind-revealed-99-2')).toBe('1')
    expect(here.result.current.blind).toBe(true)
    act(() => revealColleaguesWork(99, 1, 'example_project'))
    expect(here.result.current.blind).toBe(false)
    expect(other.result.current.blind).toBe(true)
  })
})

/**
 * #1771's review — project ids are reused, so a deleted project's reveals must go with it, or the
 * next project given the id opens revealed with no reveal logged for it.
 */
describe('forgetBlindReveals — a deleted project', () => {
  it("removes every coder's reveal of that id and nothing else, and a mounted instance re-blinds", () => {
    setRoster(true, 1)
    for (const k of ['mm-blind-revealed-9-1', 'mm-blind-revealed-9-2', 'mm-blind-revealed-9-anon',
      'mm-blind-revealed-90-1', 'mm-blind-revealed-19-1', 'mm-theme']) localStorage.setItem(k, '1')
    const mounted = renderHook(() => useBlindMode(9))
    expect(mounted.result.current.blind).toBe(false)
    act(() => forgetBlindReveals(9))
    expect(Object.keys(store).sort()).toEqual(['mm-blind-revealed-19-1', 'mm-blind-revealed-90-1', 'mm-theme'])
    expect(mounted.result.current.blind).toBe(true)
    expect(codeAnalysisApi.revealBlindMode).not.toHaveBeenCalled()
  })
})

/**
 * #1813 (b) — a restore replaces the whole database, whose projects and coders reuse these ids,
 * so EVERY project's reveals go (driven 2026-11-26f: a kept reveal of project 1 opened a restored
 * colleague-coded project 1 revealed, with no reveal in its audit trail).
 */
describe('forgetEveryBlindReveal — a restore', () => {
  it("removes every project's and every coder's reveal and nothing else, and mounted instances re-blind", () => {
    setRoster(true, 1)
    for (const k of ['mm-blind-revealed-1-1', 'mm-blind-revealed-9-2', 'mm-blind-revealed-90-anon',
      'mm-theme', 'mm-zoom', 'blind-revealed-1-1']) localStorage.setItem(k, '1')
    const one = renderHook(() => useBlindMode(1))
    const ninety = renderHook(() => useBlindMode(90))
    expect(one.result.current.blind).toBe(false)
    act(() => forgetEveryBlindReveal())
    expect(Object.keys(store).sort()).toEqual(['blind-revealed-1-1', 'mm-theme', 'mm-zoom'])
    expect(one.result.current.blind).toBe(true)
    expect(ninety.result.current.blind).toBe(true)
    expect(codeAnalysisApi.revealBlindMode).not.toHaveBeenCalled()
  })
})

describe('readRevealed (fresh-read primitive for the TopRail switcher, #3)', () => {
  // Regression: the Switch-Coder menu's coverage gate first used a second
  // useBlindMode INSTANCE, whose local state went stale — coverage stayed visible
  // (colleague-presence leak) after the workbench toggled blind. The fix reads the
  // flag fresh each render via this exported helper. These lock its contract.
  it('reflects the CURRENT flag value, not a cached one', () => {
    expect(readRevealed(1, 1)).toBe(false)        // unset
    localStorage.setItem('mm-blind-revealed-1-1', '1')
    expect(readRevealed(1, 1)).toBe(true)         // a cached instance would still read false here
    localStorage.removeItem('mm-blind-revealed-1-1')
    expect(readRevealed(1, 1)).toBe(false)        // and back, on the next read
  })

  it('is keyed per (project, coder) — one reveal does not leak to another', () => {
    localStorage.setItem('mm-blind-revealed-99-1', '1')
    expect(readRevealed(99, 1)).toBe(true)
    expect(readRevealed(99, 2)).toBe(false)       // different coder
    expect(readRevealed(100, 1)).toBe(false)      // different project
  })

  it('uses an "anon" key when there is no active coder', () => {
    localStorage.setItem('mm-blind-revealed-99-anon', '1')
    expect(readRevealed(99, null)).toBe(true)
  })
})

describe('#989 — a machine coder is not a colleague', () => {
  it('does not turn blind mode on for a lone researcher', () => {
    setHumanPlusMachineRoster(1)
    const { result } = renderHook(() => useBlindMode(1))
    expect(result.current.blind).toBe(false)
  })

  it('does not WITHHOLD either, so the machine layer is visible without a logged reveal', () => {
    // `withholding` is the fail-closed act (#964). With the roster ANSWERED and
    // no human colleague there is nothing to withhold — requiring a reveal here
    // would put a research-integrity ceremony in front of a researcher's own
    // imported model output.
    setHumanPlusMachineRoster(1)
    const { result } = renderHook(() => useBlindMode(1))
    expect(result.current.withholding).toBe(false)
    expect(result.current.settled).toBe(true)
  })

  it('still blinds once a real colleague joins — the positive control', () => {
    setRoster(true, 1)
    const { result } = renderHook(() => useBlindMode(1))
    expect(result.current.blind).toBe(true)
  })
})
