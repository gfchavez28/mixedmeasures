import { useEffect, type RefObject } from 'react'

/**
 * #1952 — keep a control that opens at the END of a column on screen while it
 * is open, by scrolling the page just enough to show it.
 *
 * The observation workbench's rating strip opens below the clip list. The video
 * pane gives way first (`VideoPane`'s docked floor), and the clip list keeps
 * two rows; when even that cannot hold everything — a short window, or the
 * timeline grown by several category lanes — the column overflows into
 * `<main>`, which scrolls, and the strip would sit below the window. This is
 * the backstop for that case only:
 *
 * - When it OPENS (`openKey` turns non-null, or names a new target), the target
 *   is scrolled into view with `block: 'nearest'`, which moves nothing when it
 *   is already wholly visible.
 * - While it stays open, a change of SIZE in anything above it in the column
 *   (a timeline lane drawn after an apply, the video pane changing size, the
 *   selected-clip row) brings it back the same way. MEASURED before this: after
 *   a chord apply the strip took focus while on screen and the lane drawn after
 *   it pushed it out; focus scrolls an element only at the moment it is focused.
 * - A researcher's own scroll moves nothing it watches, so the page is never
 *   pulled back down under them.
 *
 * ⚠️ Not the strip's focus: `MagnitudeStrip` takes focus on mount and the
 * number keys rate from there whether it is visible or not. This is what keeps
 * it visible, for the pointer and for the eye.
 */
export function useKeepInView(
  targetRef: RefObject<HTMLElement | null>,
  columnRef: RefObject<HTMLElement | null>,
  openKey: string | null,
): void {
  useEffect(() => {
    if (openKey === null) return
    const target = targetRef.current
    const column = columnRef.current
    if (!target || !column) return
    // jsdom has no `scrollIntoView`; the browser always does.
    const reveal = () => target.scrollIntoView?.({ block: 'nearest' })
    reveal()
    if (typeof ResizeObserver === 'undefined') return // jsdom
    const ro = new ResizeObserver(reveal)
    for (const child of Array.from(column.children)) {
      if (child !== target && !child.contains(target)) ro.observe(child)
    }
    return () => ro.disconnect()
  }, [openKey, targetRef, columnRef])
}
