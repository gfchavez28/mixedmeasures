import { useEffect, type RefObject } from 'react'
import { captureFocusTarget, returnFocusAfterDialog, type FocusTarget } from '@/lib/dialog-focus-return'

/**
 * #2273 — a message whose button is pressed (*Undo*, *Try again*) goes with the button in it, and the keyboard
 * goes back to where it was before the messages took it.
 *
 * Sonner gives focus back when its LIST loses it, and a removed button tells the list nothing. So while another
 * message was still up, two things went wrong, both measured in Chrome:
 *   - the keyboard fell to the top of the page;
 *   - 🔴 sonner went on believing it had it. When the last message timed out it "gave it back", out of whatever
 *     the researcher was typing in by then, and the words typed next were lost.
 *
 * So the list is told (a `focusout`, the event it waits for): it returns focus itself and forgets. Where that is
 * gone too, the app's own ladder decides (`dialog-focus-return.ts`: its place, else the page's main content).
 * Nothing moves if something else holds focus by then, or if nothing did before the messages.
 */
export function useMessagesGiveFocusBack(messages: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const section = messages.current
    if (!section) return
    /** What had the keyboard before the messages, and what in them has it now. */
    let before: FocusTarget | null = null
    let held: Element | null = null
    const outside = (t: EventTarget | null) => !(t instanceof Node && section.contains(t))

    const onFocusIn = (e: FocusEvent) => {
      if (held === null && outside(e.relatedTarget)) before = captureFocusTarget(e.relatedTarget as Element | null)
      held = e.target as Element
    }
    const onFocusOut = (e: FocusEvent) => {
      if (e.relatedTarget !== null && outside(e.relatedTarget)) held = null
    }
    const observer = new MutationObserver(() => {
      if (held === null || held.isConnected) return
      held = null
      section.querySelector('[data-sonner-toaster]')?.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
      returnFocusAfterDialog(before ? [before] : [])
    })
    section.addEventListener('focusin', onFocusIn)
    section.addEventListener('focusout', onFocusOut)
    observer.observe(section, { childList: true, subtree: true })
    return () => {
      section.removeEventListener('focusin', onFocusIn)
      section.removeEventListener('focusout', onFocusOut)
      observer.disconnect()
    }
  }, [messages])
}
