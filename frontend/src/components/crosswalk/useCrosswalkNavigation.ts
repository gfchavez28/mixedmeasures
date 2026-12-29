/**
 * useCrosswalkNavigation — reads `?focusRowId` / `?focusDomainId` URL params
 * on mount and scrolls the target into view with a 1.5s fade highlight, plus
 * persists the crosswalk's search state to sessionStorage so returning from
 * an AnalysisView metric restores where the researcher was.
 *
 * Session storage schema:
 *   crosswalk:{projectId}:search  → string (the search query)
 *   crosswalk:{projectId}:scrollY → string (serialized number)
 *
 * URL-synced state (datasets toggles) is NOT stored here — it's already
 * handled by useDatasetToggles via `?datasets=`. Storing it in two places
 * creates sync bugs (plan 3b.9c mitigation).
 *
 * Stale focus IDs are logged and ignored — we don't throw, don't scroll,
 * and don't reset state.
 */

import { useEffect, useRef } from 'react'
import { useSearchParams } from 'react-router'
import { parseFocusRow } from './navigation'

interface UseCrosswalkNavigationOptions {
  projectId: number
  searchQuery: string
  setSearchQuery: (q: string) => void
  /**
   * #1993 — the grid's lists have answered, so a row or group the address names can be found.
   * REQUIRED: the landing ran 50 ms after MOUNT, before the rows existed, so a `?focusRow=` from
   * another page (the Data view's *Open School in crosswalk*) found nothing and logged "Stale focus
   * target" over a row then drawn on screen (driven 2026-12-13b). The target is now held until ready.
   */
  ready: boolean
  /**
   * #2129 — the linked variables the address names when no group draws them: their cards in
   * the Unassigned panel, which this opens. The Data view offers the link whatever became of
   * the group. Empty when there are none.
   */
  showUngrouped?: (egId: number) => string[]
}

function storageKey(pid: number, field: 'search' | 'scrollY'): string {
  return `crosswalk:${pid}:${field}`
}

export function useCrosswalkNavigation({
  projectId,
  searchQuery,
  setSearchQuery,
  ready,
  showUngrouped,
}: UseCrosswalkNavigationOptions) {
  const [searchParams] = useSearchParams()
  const mountedRef = useRef(false)
  /** The row or group the address names, held until the grid can show it (#1993). */
  const pendingTargetRef = useRef<{ testId: string; egId?: number } | null>(null)

  // On mount: restore search from sessionStorage (URL wins if set); scroll
  // to focusRowId / focusDomainId (both are equivalence_group_id for rows,
  // domain_id for brackets) with fade highlight.
  useEffect(() => {
    if (mountedRef.current) return
    mountedRef.current = true
    // Restore search first — but only if the URL doesn't explicitly carry one.
    try {
      const savedSearch = sessionStorage.getItem(storageKey(projectId, 'search'))
      if (savedSearch && !searchQuery) {
        setSearchQuery(savedSearch)
      }
    } catch {
      // sessionStorage can throw in privacy modes; ignore silently.
    }

    // Tagged-form `?focusRow=eg:N|col:N` (Phase 4.9). Falls through to the
    // legacy `?focusRowId=N` (treated as `eg:N`) with a console.warn so any
    // remaining bookmarks keep working until they refresh.
    const focusRowParam = searchParams.get('focusRow')
    const parsed = parseFocusRow(focusRowParam)
    const legacyFocusRowId = searchParams.get('focusRowId')
    const focusDomainId = searchParams.get('focusDomainId')

    let resolved: { kind: 'eg' | 'col'; id: number } | null = parsed
    if (!resolved && legacyFocusRowId) {
      const id = Number(legacyFocusRowId)
      if (Number.isFinite(id) && id > 0) {
        console.warn(
          '[crosswalk] ?focusRowId= is deprecated — use ?focusRow=eg:N or col:N',
        )
        resolved = { kind: 'eg', id }
      }
    }

    if (resolved) {
      pendingTargetRef.current =
        resolved.kind === 'eg'
          ? { testId: `crosswalk-row-eg-${resolved.id}`, egId: resolved.id }
          : { testId: `crosswalk-row-col-${resolved.id}` }
    } else if (focusDomainId) {
      pendingTargetRef.current = { testId: `crosswalk-bracket-${focusDomainId}` }
    }

    // Restore scroll position if we have one and no focus target took
    // precedence above.
    if (!resolved && !focusDomainId) {
      try {
        const savedY = sessionStorage.getItem(storageKey(projectId, 'scrollY'))
        if (savedY) {
          const y = Number(savedY)
          if (Number.isFinite(y) && y > 0) {
            window.scrollTo({ top: y, behavior: 'instant' as ScrollBehavior })
          }
        }
      } catch {
        // ignore
      }
    }

    return () => {
      // On unmount, persist search + scroll.
      try {
        if (searchQuery) sessionStorage.setItem(storageKey(projectId, 'search'), searchQuery)
        else sessionStorage.removeItem(storageKey(projectId, 'search'))
        sessionStorage.setItem(storageKey(projectId, 'scrollY'), String(window.scrollY))
      } catch {
        // ignore
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // #1993 — land on the address's target once the grid has answered (declared AFTER the mount
  // effect, so a grid already answered on mount lands in the same commit). Once only.
  useEffect(() => {
    if (!ready || !pendingTargetRef.current) return
    const { testId, egId } = pendingTargetRef.current
    pendingTargetRef.current = null
    const cards = egId != null ? showUngrouped?.(egId) ?? [] : []
    applyFocus(cards.length > 0 ? cards : [testId])
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, with the page as it answered
  }, [ready])
}

/** Highlights every target and scrolls to the first: linked cards are one each. */
function applyFocus(testIds: string[]) {
  // Defer one tick so the element has mounted.
  setTimeout(() => {
    const found = testIds
      .map((id) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`))
      .filter((el) => el != null)
    if (found.length === 0) {
      console.warn(`[crosswalk] Stale focus target: ${testIds.join(', ')} not found`)
      return
    }
    found[0].scrollIntoView({ behavior: 'smooth', block: 'center' })
    for (const el of found) el.classList.add('crosswalk-focus-highlight')
    setTimeout(() => {
      for (const el of found) el.classList.remove('crosswalk-focus-highlight')
    }, 1500)
  }, 50)
}
