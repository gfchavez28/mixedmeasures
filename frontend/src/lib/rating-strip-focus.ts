/** The part of an open rating scale that takes the keys: its row of numbers, or its box on a fine scale. */
const SCALE_KEYS = '[data-testid="magnitude-strip"] [role="radiogroup"], [data-testid="magnitude-strip"] input'

/**
 * #2224 — a coding page's row menu gives the keyboard to an open scale. Every such menu passes this as
 * its `onCloseAutoFocus`.
 *
 * The scale takes the keyboard as it opens, but from a menu it opens a moment BEFORE the menu has gone,
 * and Radix then gives the keyboard back to where it was: the list. So after *Rate “…”*, or *Apply Code*
 * with a code that has a scale, the scale waited with its first number marked, and 1 applied code 1.
 *
 * It asks whether a scale is open, not which item was chosen: a scale still open when the menu closes on
 * *Copy Text* or Escape is this row's own (right-clicking another row closes it, #2221), and the next
 * number is meant for it. An item that opens a floating box (*New Code…*, *Add Note*) takes the keyboard
 * after this, as it did after the list had it; one that opens an editor in the row must wait for the menu
 * (`hooks/useRowMenuKeyboard.ts`), or what is typed into it would rate.
 */
export function keyboardToOpenScale(event: Event): void {
  const scale = document.querySelector<HTMLElement>(SCALE_KEYS)
  if (!scale) return
  event.preventDefault()
  scale.focus()
}
