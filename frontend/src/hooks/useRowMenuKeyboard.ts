import { useCallback, useRef } from 'react'
import { keyboardToOpenScale } from '@/lib/rating-strip-focus'

/**
 * #2257 — who has the keyboard once a coding page's row menu has closed, for a menu with an item that opens
 * an editor IN the row (*Edit Text*, *Rename Label*). A menu with none passes `keyboardToOpenScale` itself.
 *
 * Such an editor cannot open on the click (found driving #2224, 2026-12-27; in 1.9.0): the menu is still up
 * and takes the keyboard back from it. The document's box saves on leaving, so it shut at once and *Edit
 * Text* did nothing; a clip's stayed, empty of the keyboard, and with a rating scale open the 7 of the new
 * label would have rated the clip. So the item hands its act over, and it runs when the menu has let go.
 */
export function useRowMenuKeyboard(): {
  /** The item's click: `() => whenClosed(() => startEditing(row))`. */
  whenClosed: (act: () => void) => void
  onCloseAutoFocus: (event: Event) => void
} {
  const next = useRef<(() => void) | null>(null)
  const whenClosed = useCallback((act: () => void) => { next.current = act }, [])
  const onCloseAutoFocus = useCallback((event: Event) => {
    const act = next.current
    next.current = null
    if (!act) { keyboardToOpenScale(event); return }
    event.preventDefault()
    act()
  }, [])
  return { whenClosed, onCloseAutoFocus }
}
