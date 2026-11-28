import { useLayoutEffect, useRef } from 'react'
import { toast } from 'sonner'

/**
 * #1766 — a selection holds only what the list SHOWS.
 *
 * A search or filter used to narrow a coding list and leave the selection as it
 * was, so a selected item the list no longer showed stayed selected: Ctrl-click
 * then ADDED to it, and every act that works on the selection — *Merge selected
 * clips*, the code chords, quote, note, bulk code — acted on an item the
 * researcher could not see (driven on all three workbenches 2026-11-22d; Text
 * Coding's undo then stripped coding the hidden text already had, because the
 * client holds no details for a text it does not list).
 *
 * Decided 2026-11-23c: drop the hidden ids and say so, rather than keep them and
 * have every selection-wide act count them. This is the one place that rule
 * lives, so no act needs to know about it. Each surface calls it ONCE, where its
 * selection state lives; `hooks/selection-drops-hidden.test.ts` holds the
 * population.
 *
 * - **Hidden means shown-not, known-yes.** An id the source does not hold at
 *   all (merged away, deleted, or created and not yet re-read) is not this
 *   hook's business and is left alone — otherwise a merge's own re-read would
 *   announce "Deselected 1 hidden clip". Omit `knownIds` where the client holds
 *   only the shown list (Text Coding's pages): every unshown id is then hidden.
 * - **No "wait while it loads" option, deliberately.** A list held across a
 *   filter change shows the previous answer, which holds everything selected
 *   from it, so nothing drops early; Text Coding's gate on that was
 *   mutation-tested and changed nothing (#941).
 * - **A layout effect**, so the trimmed selection renders before the browser
 *   paints or takes the next key — no frame and no keystroke pairs the narrowed
 *   list with a selection it does not show.
 * - **One notice, counted while it is on screen** — a fixed toast id, so typing
 *   a search one letter at a time updates one notice instead of stacking them,
 *   and its count is everything dropped since it appeared, not the last letter's.
 * - An act that selects ONE specific item on purpose (a notes-panel jump, a
 *   search pick, a new clip) clears whatever hides that item first, at its own
 *   site — otherwise this hook would drop the item it was asked to show.
 */
export const HIDDEN_SELECTION_TOAST_ID = 'selection-dropped-hidden'

export interface SelectionUnits {
  one: string
  many: string
}

/** The notice, e.g. "Deselected 2 hidden clips." */
export function hiddenSelectionMessage(count: number, units: SelectionUnits): string {
  return `Deselected ${count} hidden ${count === 1 ? units.one : units.many}.`
}

export function useDropHiddenSelection(options: {
  /** The ids the list shows now. */
  shownIds: ReadonlySet<number>
  /** Every id the source holds, shown or hidden. Omit when the client holds only the shown list. */
  knownIds?: ReadonlySet<number>
  selectedIds: readonly number[]
  onSelectionChange: (ids: number[]) => void
  /** The surface's own word for one item, both forms. */
  units: SelectionUnits
}): void {
  const { shownIds, knownIds, selectedIds } = options
  // Callers pass these inline; read them through refs so a new literal or
  // callback identity per render does not re-run the check.
  const onSelectionChangeRef = useRef(options.onSelectionChange)
  onSelectionChangeRef.current = options.onSelectionChange
  const unitsRef = useRef(options.units)
  unitsRef.current = options.units
  const droppedSinceNotice = useRef(0)

  useLayoutEffect(() => {
    const isHidden = (id: number) => !shownIds.has(id) && (knownIds === undefined || knownIds.has(id))
    const hidden = selectedIds.filter(isHidden)
    if (hidden.length === 0) return
    onSelectionChangeRef.current(selectedIds.filter(id => !isHidden(id)))
    droppedSinceNotice.current += hidden.length
    const reset = () => { droppedSinceNotice.current = 0 }
    toast.info(hiddenSelectionMessage(droppedSinceNotice.current, unitsRef.current), {
      id: HIDDEN_SELECTION_TOAST_ID,
      onDismiss: reset,
      onAutoClose: reset,
    })
  }, [shownIds, knownIds, selectedIds])
}
