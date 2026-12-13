import { useEffect, useRef, type RefObject } from 'react'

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
 */
export function useFocusTrap(
  containerRef: RefObject<HTMLElement | null>,
  onClose: () => void,
) {
  const previousFocusRef = useRef<HTMLElement | null>(null)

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
        onClose()
        return
      }

      if (e.key === 'Tab') {
        const container = containerRef.current
        if (!container) return
        const focusable = container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
        if (focusable.length === 0) { e.preventDefault(); return }
        const first = focusable[0]
        const last = focusable[focusable.length - 1]
        if (e.shiftKey && document.activeElement === first) {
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
  }, [containerRef, onClose])
}
