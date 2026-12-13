import { useCallback, useRef } from 'react'

/**
 * #1994 — a dialog opened by choosing an ITEM of a Radix `Select` (the Canvas
 * picker's *New canvas…*) opens only once the Select has closed.
 *
 * Opened straight from `onValueChange`, the dialog mounted while the Select was
 * still closing: its field took focus (`autoFocus`), and ~45 ms later the
 * Select's own close handed focus back to its trigger — BEHIND the modal
 * (measured in Chrome, 2026-12-13d: `focusin` on the field, then on *Select
 * canvas*; the console's *"Blocked aria-hidden on an element because its
 * descendant retained focus"*). The next Tab went behind the dialog and typing
 * landed nowhere.
 *
 * Radix Select returns focus in its FocusScope's unmount step (a `setTimeout`
 * after the content unmounts), through `SelectContent`'s `onCloseAutoFocus`,
 * whose default focuses the trigger. So the choice only REQUESTS the dialog,
 * and `onCloseAutoFocus` — the last thing the Select does — puts focus on the
 * trigger itself and opens it. The dialog then renders with the trigger
 * focused, so `FocusReturnCapture` records the TRIGGER as the opener and a
 * close returns there (`dialog-focus.md` §2 rule 1), and the field's
 * `autoFocus` moves focus in last.
 *
 * Wire all three: `request()` in the item's branch of `onValueChange`,
 * `onCloseAutoFocus` on the `SelectContent`, `triggerRef` on the
 * `SelectTrigger`. A close with no request is left to Radix.
 */
export function useDialogFromSelectItem(open: () => void) {
  const pending = useRef(false)
  const triggerRef = useRef<HTMLButtonElement>(null)

  const request = useCallback(() => {
    pending.current = true
  }, [])

  const onCloseAutoFocus = useCallback((event: Event) => {
    if (!pending.current) return
    pending.current = false
    event.preventDefault()
    triggerRef.current?.focus({ preventScroll: true })
    open()
  }, [open])

  return { request, onCloseAutoFocus, triggerRef }
}
