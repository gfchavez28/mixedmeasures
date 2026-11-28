import { useCallback, useLayoutEffect, useRef } from 'react'

/**
 * #1800 — an undo or redo selects only on the source it was made on.
 *
 * The coding workbenches stay mounted across a move to another conversation,
 * document or observation, and `useHistory`'s stacks are per CODER, not per
 * source (`undo-history.md`), so an entry made on source A can replay while B is
 * open. Its call still goes to A (the entry captured A's id), but a merge, split
 * or clip inverse that then selected its result wrote A's passage id into B's
 * selection — and `useDropHiddenSelection` leaves ids the open list does not know
 * alone on purpose (a merge's own result is one until the list re-reads), so it
 * stayed selected: the toolbar read *"1 selected"* with no row selected, and the
 * next code shortcut coded A's turn.
 *
 * The act passes the source id it captured; the selection is written only while
 * that source is still the one open. Read through a ref, because the entry's
 * closure holds the act's render, not the one the replay lands in. `alongside` is
 * whatever ELSE the act does to the open page — the search a new clip clears, the
 * sentence a split announces — run only with the selection, just before it
 * (`pages/undo-selects-on-source-1800.test.ts` holds those writes to it too).
 */
export function useSelectOnSource(
  openSourceId: number,
  select: (ids: number[]) => void,
): (actSourceId: number, ids: number[], alongside?: () => void) => void {
  const openRef = useRef(openSourceId)
  useLayoutEffect(() => {
    openRef.current = openSourceId
  }, [openSourceId])
  return useCallback((actSourceId: number, ids: number[], alongside?: () => void) => {
    if (openRef.current !== actSourceId) return
    alongside?.()
    select(ids)
  }, [select])
}
