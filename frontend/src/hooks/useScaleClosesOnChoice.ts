import { useCallback, useState } from 'react'

/**
 * #2221 — an open rating scale closes when the RESEARCHER chooses another passage, and only then.
 *
 * The scale rates the passage it was opened for. Left open over another one, the next number went
 * to the passage before, and nothing said so (all four coding pages). Closing it on every change of
 * the selection was tried and is wrong twice:
 *
 * - **A recording that plays moves the selection by itself** (a conversation always, an observation
 *   while *Follow* is on), so a code applied while listening lost its scale at the next turn, before
 *   anybody could answer. Decided 2026-12-27: it stays open there and NAMES its passage
 *   (`MagnitudeStrip`'s `passage`).
 * - **A filter can hide the passage just coded** (an uncoded-only list), and `useDropHiddenSelection`
 *   then empties the selection. Nobody chose anything: the scale stays, and names its passage.
 *
 * So the three kinds of change are told apart by who made them:
 *
 * - `choose` — a click, an arrow, Escape. Closes unless it is the rated passage alone, also when the
 *   row clicked is the one playback had already highlighted (the ids do not change then).
 * - `follow` — playback's own writes (`usePlayback`'s `onFollow`). Never closes.
 * - any other change of `selectedIds` (a jump from a note, a search pick, an undo) — closes, unless
 *   it only emptied the selection.
 *
 * ⚠️ The scale may be open for a row that is NOT selected: the `+` on its codes applies there without
 * selecting. So the question is never "is the rated passage the selected one".
 *
 * Adjusted while rendering, as each page's source-change block is, so no render pairs the new
 * selection with the old passage's scale. Population: `components/magnitude-strip-mounts.test.ts`.
 */
export function useScaleClosesOnChoice({ selectedIds, setSelectedIds, ratedId, closeScale }: {
  selectedIds: readonly number[]
  /** The page's own state setter (stable). */
  setSelectedIds: (ids: number[]) => void
  /** The passage the open scale is for, or null with no scale open. */
  ratedId: number | null
  closeScale: () => void
}): { choose: (ids: number[]) => void; follow: (ids: number[]) => void } {
  const now = selectedIds.join(',')
  /** The selection already accounted for. `null` = the researcher has just chosen. */
  const [seen, setSeen] = useState<string | null>(now)
  if (seen !== now) {
    setSeen(now)
    const chosen = seen === null
    if (ratedId !== null && now !== String(ratedId) && (chosen || now !== '')) closeScale()
  }

  const choose = useCallback((ids: number[]) => {
    setSelectedIds(ids)
    setSeen(null)
  }, [setSelectedIds])
  const follow = useCallback((ids: number[]) => {
    setSelectedIds(ids)
    setSeen(ids.join(','))
  }, [setSelectedIds])
  return { choose, follow }
}
