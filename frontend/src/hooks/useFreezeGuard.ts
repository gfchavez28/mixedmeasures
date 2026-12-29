import { useCallback, useRef, useState } from 'react'

/**
 * Track J · J3-1 "Freeze Codebook" soft-lock guard.
 *
 * When the codebook is frozen, `guard(proceed)` defers `proceed` behind a warning
 * dialog (the user can still proceed — it's a SOFT lock, not an enforcement); when
 * unfrozen, `proceed` runs immediately. One consumer renders the dialog:
 * `components/codebook/CodebookGuardProvider.tsx`.
 *
 * 🔴 **An accepted action runs from `onClosed`, not from the press** — wire it to the
 * dialog's `onCloseAutoFocus`. *Rename* opens a dialog of its own, and started from the press
 * it recorded *Proceed anyway* as where to return focus: that button was gone, so closing the
 * rename landed at the top of the page (driven in Chrome). By `onClosed` focus is back on
 * whatever the researcher pressed. A microtask later, because the focus return follows this
 * callback in the same task.
 */
export function useFreezeGuard(isFrozen: boolean) {
  const [warnOpen, setWarnOpen] = useState(false)
  const asked = useRef<(() => void) | null>(null)
  const accepted = useRef<(() => void) | null>(null)

  const guard = useCallback((proceed: () => void) => {
    if (!isFrozen) {
      proceed()
      return
    }
    asked.current = proceed
    setWarnOpen(true)
  }, [isFrozen])

  const onProceed = useCallback(() => {
    accepted.current = asked.current
    asked.current = null
    setWarnOpen(false)
  }, [])

  // Radix also reports a close for the *Proceed* press, so this must not undo it.
  const onCancel = useCallback(() => {
    asked.current = null
    setWarnOpen(false)
  }, [])

  const onClosed = useCallback(() => {
    const action = accepted.current
    accepted.current = null
    if (action) queueMicrotask(action)
  }, [])

  return { guard, warnOpen, onProceed, onCancel, onClosed }
}
