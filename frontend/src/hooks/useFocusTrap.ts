import { useEffect, useRef, type RefObject } from 'react'
import { keepKeyInOverlayExcept } from '@/lib/keyboard-scope'

/**
 * The `onKeyDown` of every element this hook traps (#2042): a bare key pressed inside stays
 * inside, as in every overlay (`lib/keyboard-scope.ts::keepKeyInOverlay`), so a digit pressed
 * in the Codebook or Memos slide-out or the scratchpad no longer codes the passage behind it.
 * **Tab is let through: the trap's own `document` listener below must hear it to wrap focus**
 * (stopped, Tab walks out of the panel). Escape and a command leave anyway.
 * `components/hand-built-overlay-keys-2042.test.tsx` fails a caller that does not wire it.
 *
 * The element takes `tabIndex={-1}` beside it (#2223), or a click on its own words leaves the
 * keyboard on the page, where the next digit codes; so the panel itself can hold the keyboard.
 */
export const keepKeyInTrap = keepKeyInOverlayExcept('Tab')

const FOCUSABLE_SELECTOR =
  'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'

/**
 * Trap Tab key focus within a container, and restore focus on unmount.
 *
 * Handles:
 * - Save previous focus on mount
 * - Tab / Shift+Tab wraps within the container
 * - Escape calls onClose
 * - Restore previous focus on unmount
 *
 * The trapped element takes `onKeyDown={keepKeyInTrap}` (above).
 *
 * **The trap runs ONCE per open, whatever the caller passes (#2046).** `onClose` is read
 * through a ref, never listed in the effect: a caller that passes an inline `onClose` and
 * re-renders on each key (the scratchpad's draft lives in `ProjectLayout`) re-ran the effect,
 * and its cleanup sent focus back to the opener after the first character typed — *Quick
 * jot* kept one letter, and a digit typed next reached the coding shortcuts. Callers need no
 * `useCallback`. `hooks/useFocusTrap.test.tsx` holds it.
 */
export function useFocusTrap(
  containerRef: RefObject<HTMLElement | null>,
  onClose: () => void,
) {
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  useEffect(() => { onCloseRef.current = onClose }, [onClose])

  useEffect(() => {
    previousFocusRef.current = document.activeElement as HTMLElement | null

    const handleKeyDown = (e: KeyboardEvent) => {
      // A key something else already handled is not ours (#1041's rule, which
      // this listener predates). A Radix dialog, popover or menu opened INSIDE
      // the trapped panel answers Escape on `document` in the CAPTURE phase and
      // marks it handled before dismissing; without this check the same press
      // also closed the panel behind it (measured: Escape in the rating-scale
      // dialog opened from the Codebook slide-out closed the slide-out too,
      // 2026-12-11e, and so did its own delete-category dialog).
      if (e.defaultPrevented) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onCloseRef.current()
        return
      }

      if (e.key === 'Tab') {
        const container = containerRef.current
        if (!container) return
        const focusable = container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
        if (focusable.length === 0) { e.preventDefault(); return }
        const first = focusable[0]
        const last = focusable[focusable.length - 1]
        // The panel itself, after a click on its words, comes before `first`: Shift+Tab wraps from it too.
        if (e.shiftKey && (document.activeElement === first || document.activeElement === container)) {
          e.preventDefault()
          last.focus()
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault()
          first.focus()
        }
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      previousFocusRef.current?.focus()
    }
  }, [containerRef])
}
