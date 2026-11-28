import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '@/lib/auth-context'
import { useCoders } from '@/hooks/useCoders'
import { codeAnalysisApi } from '@/lib/api'
import { onlyCoders, type CoderLens } from '@/lib/coder-color'

/**
 * Blind coding (Track J · J2-5, D4 / DEC-G). While blind, a coder does not see
 * colleagues' codes/coverage — mechanically `hidden = all-but-self` fed into the
 * existing J1 visibility lens (`isCoderVisible`), plus the comparison tabs +
 * per-coder coverage + the coder filter are hidden. ONE per-(project, coder) state:
 * a single "Reveal colleagues' work" toggle un-blinds everything at once and LOGS it
 * (honesty, not a lock). Default ON for ≥2-coder projects; single-coder ⇒ never blind.
 *
 * Persistence: localStorage stores the *override* (the coder chose to reveal), keyed
 * by `(project, coder)` so a local coder-switch re-blinds the new coder. Re-hiding
 * (revealed → blind) clears the flag and does NOT log — only breaking blindness logs.
 */
const REVEAL_KEY_PREFIX = 'mm-blind-revealed-'
const revealKey = (projectId: number, userId: number | null) =>
  `${REVEAL_KEY_PREFIX}${projectId}-${userId ?? 'anon'}`

/**
 * #1530/#1531 (1.5.9) — a toggle tells EVERY mounted instance, because the state is ONE per
 * (project, coder) and several surfaces now hold an instance at once: the page, the Export
 * dialog (a persistent layout overlay) and Text Coding's Cross-analysis panel. Before, each
 * instance read storage once, so a reveal in the dialog left the page behind it blind, and a
 * reveal on the page left the dialog scoping files to the viewer — measured, 2026-11-05c.
 * The event carries the new value, so it holds when storage is unavailable (private mode).
 */
const REVEAL_CHANGED = 'mm-blind-reveal-changed'
interface RevealChanged { key: string; revealed: boolean }

/**
 * Read the per-(project, coder) reveal flag straight from storage. Exported for
 * transient surfaces (the TopRail coder switcher) that must reflect the CURRENT
 * blind state each time they open — a second `useBlindMode` instance would hold
 * stale local state and not react to a reveal/blind toggle made elsewhere.
 */
export const readRevealed = (projectId: number, userId: number | null): boolean => {
  try { return localStorage.getItem(revealKey(projectId, userId)) === '1' }
  catch { return false }
}

/**
 * Forget EVERY coder's reveal of a deleted project (#1771's review). Project ids are reused
 * (`mm-file-doors.md` §1), so a kept flag would open the NEXT project given this id revealed,
 * with no reveal logged for it — and the example's door made "open the example, delete it,
 * start your own" the ordinary first afternoon. Called by the delete door on SETTLED: a delete
 * that did not finish only re-blinds a project that still exists, the safe direction. Instances
 * mounted for the project hear it as a re-hide.
 */
export function forgetBlindReveals(projectId: number): void {
  forgetRevealsStartingWith(revealKey(projectId, null).replace(/anon$/, ''))
}

/**
 * Forget EVERY reveal on this install (#1813 b). A restore replaces the whole database, so a
 * stored flag no longer describes the project or the coder its key names: the restored database
 * hands out the same project and coder ids to ITS projects and people. DRIVEN (2026-11-26f): the
 * example's reveal, kept for project 1, opened a restored colleague-coded project 1 with
 * *Colleagues shown* and no reveal in its audit trail. Called when a restore STARTS — a restore
 * that is refused only re-blinds, the safe direction, and one that finishes after the window
 * closed (#1142) still finds nothing kept. A reveal the restored data holds is made again, and
 * logged again.
 */
export function forgetEveryBlindReveal(): void {
  forgetRevealsStartingWith(REVEAL_KEY_PREFIX)
}

function forgetRevealsStartingWith(prefix: string): void {
  const keys: string[] = []
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k?.startsWith(prefix)) keys.push(k)
    }
    for (const k of keys) localStorage.removeItem(k)
  } catch { /* private mode — nothing was stored */ }
  for (const key of keys) {
    window.dispatchEvent(new CustomEvent<RevealChanged>(REVEAL_CHANGED, { detail: { key, revealed: false } }))
  }
}

/**
 * Break blindness for one (project, coder): the stored flag, the LOGGED reveal and the
 * broadcast to every mounted instance — the ONE spelling of a reveal, which `toggleReveal`'s
 * reveal arm calls too. Exported for #1771's door, which reveals with no instance mounted:
 * the worked example's coding is two fictional coders', so withholding it from the person
 * who opened it showed an empty example (decided 2026-11-23b). A side-effect function, never
 * called from inside a setState updater (StrictMode would log twice).
 */
export function revealColleaguesWork(projectId: number, userId: number | null, surface?: string): void {
  try { localStorage.setItem(revealKey(projectId, userId), '1') } catch { /* private mode / quota — non-fatal */ }
  codeAnalysisApi.revealBlindMode(projectId, { surface }).catch(() => { /* best-effort */ })
  window.dispatchEvent(new CustomEvent<RevealChanged>(REVEAL_CHANGED, {
    detail: { key: revealKey(projectId, userId), revealed: true },
  }))
}

/**
 * #964 — blind mode is TWO facts, and they must not share a variable (#790's rule).
 *
 * - `blind` is what a surface may SAY: the roster answered, it has a colleague,
 *   and this coder has not revealed. It drives the toggle, the "Blind mode is on"
 *   notices and the gauge wording — which must not claim blindness on a
 *   single-coder install while its roster loads.
 * - `withholding` is what a surface must DO, and it fails CLOSED: true whenever
 *   `blind` is, AND while the roster has not answered (loading, failed, or reset
 *   after an import) unless this coder revealed. It drives every lens and every
 *   coder scope. Before #964 both were `blind`, so an unanswered roster — read as
 *   a one-person roster — showed colleagues' coding.
 *
 * `withholding` without `blind` only while `settled` is false.
 */
export interface BlindModeState {
  /** The claim: colleagues' coding is hidden AND we know there are colleagues. */
  blind: boolean
  /** The act (fail-closed): colleagues' coding must be hidden now. Drives lenses + scopes. */
  withholding: boolean
  /**
   * The blind state no longer depends on an unanswered roster (it answered, or
   * this coder revealed). A SERVER-scoped query waits for this rather than
   * fetching under a scope that is about to change — on a single-coder install a
   * fail-closed guess is self-only, so it would fetch twice.
   */
  settled: boolean
  /**
   * The lens to apply while `withholding`: all-but-self from the roster once it
   * has answered (archived colleagues are not on it — #451/#503 keep their coding
   * in the GAUGES), or an allow-list of self before it has, which needs no roster.
   */
  blindLens: CoderLens
  /** Flip blindness. Revealing logs the reveal (audit trail); re-hiding is silent. */
  toggleReveal: (surface?: string) => void
}

export function useBlindMode(projectId: number): BlindModeState {
  const { user } = useAuth()
  // 🔴 `multiHumanCoder`, never `multiCoder` (#989). Blind coding exists so a
  // coder forms their own reading before seeing a COLLEAGUE's, and its whole
  // vocabulary — "Reveal colleagues' work", a logged act of breaking blindness
  // — is about people. A machine coder is not a colleague: gating on
  // `multiCoder` would have turned blind mode on for a single researcher the
  // moment they imported model output, hiding it behind a logged reveal, and
  // named the model a colleague while doing it (#912 — a name is a claim about
  // the act). Withholding a machine's suggestions while coding to avoid
  // anchoring is a real and SEPARATE want — it is served by the per-coder
  // visibility filter, which already hides any coder on request and now names
  // the machine ones — deliberately not by this toggle, whose reveal is a
  // logged research-integrity act about a person.
  const { coders, multiHumanCoder, status: rosterStatus } = useCoders()
  const self = user?.id ?? null

  const [revealed, setRevealed] = useState<boolean>(() => readRevealed(projectId, self))

  // Re-read the persisted flag when the project or active coder changes (the key
  // includes the coder id, so a switched-in coder starts blind again). Reset during
  // render via a key ref — the React-blessed alternative to a set-state effect; it
  // applies synchronously with no blind→revealed flash.
  const keyRef = useRef(revealKey(projectId, self))
  const currentKey = revealKey(projectId, self)
  if (currentKey !== keyRef.current) {
    keyRef.current = currentKey
    setRevealed(readRevealed(projectId, self))
  }

  // Hear a toggle made through ANOTHER instance of this (project, coder) — see REVEAL_CHANGED.
  // The toggling instance hears its own event too, harmlessly: the value is the one it just set.
  useEffect(() => {
    const onChange = (e: Event) => {
      const { key, revealed: next } = (e as CustomEvent<RevealChanged>).detail
      if (key === currentKey) setRevealed(next)
    }
    window.addEventListener(REVEAL_CHANGED, onChange)
    return () => window.removeEventListener(REVEAL_CHANGED, onChange)
  }, [currentKey])

  const rosterKnown = rosterStatus === 'ready'
  // `multiHumanCoder` is only ever true of an answered roster, so `blind` needs no status.
  const blind = multiHumanCoder && !revealed
  const withholding = !revealed && (multiHumanCoder || !rosterKnown)
  const settled = revealed || rosterKnown

  // Fail-closed on a missing self id in both arms: the set then names every
  // roster coder, and the allow-list is empty.
  const blindLens = useMemo<CoderLens>(
    () => rosterKnown
      ? new Set(coders.filter(c => c.id !== self).map(c => c.id))
      : onlyCoders(self != null ? [self] : []),
    [rosterKnown, coders, self],
  )

  // Track the live `revealed` so toggleReveal computes `next` without a stale closure
  // — AND so the side effects live OUTSIDE the setState updater. React StrictMode
  // double-invokes updater functions (dev), so a reveal-log fired from inside the
  // updater would write TWO audit rows per reveal. Keep the updater pure.
  const revealedRef = useRef(revealed)
  revealedRef.current = revealed

  const toggleReveal = useCallback((surface?: string) => {
    const next = !revealedRef.current
    setRevealed(next)
    // Outside the updater: StrictMode would otherwise log and broadcast twice.
    if (next) {
      // Only BREAKING blindness (blind → revealed) is logged — `revealColleaguesWork` does it.
      revealColleaguesWork(projectId, self, surface)
      return
    }
    try { localStorage.removeItem(revealKey(projectId, self)) } catch { /* private mode / quota — non-fatal */ }
    window.dispatchEvent(new CustomEvent<RevealChanged>(REVEAL_CHANGED, {
      detail: { key: revealKey(projectId, self), revealed: false },
    }))
  }, [projectId, self])

  return { blind, withholding, settled, blindLens, toggleReveal }
}
