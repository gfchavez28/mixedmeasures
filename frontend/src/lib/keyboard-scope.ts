/**
 * Who owns a keystroke — the stand-down rules for the workbench keyboard layer (#784).
 *
 * `useCodeChordShortcuts` listens on `window`, so it sees every keydown on the page
 * including ones aimed at a focused control. It already refuses to steal from text
 * fields (the INPUT/TEXTAREA/SELECT/contenteditable guard). This module owns the
 * OTHER refusal: a key the focused control performs an action for ITSELF.
 *
 * ⚠️ **Why this is not a nicety.** A global handler that calls `preventDefault()` on
 * Space cancels the native activation of whatever button has focus — so the control
 * silently does nothing, and the workbench does something else instead. Measured on
 * `/projects/3/observations/3`: with `Fit` focused, Space produced **zero clicks** and
 * started the video playing. Every plain button on that page was inoperable by Space,
 * and on `/projects/1/conversations/9` — a conversation with no media at all — Space
 * was swallowed and did nothing whatsoever.
 *
 * ⚠️ **This is deliberately about ACTIVATION KEYS ONLY.** The workbench shortcuts are
 * global by design: pressing `c` or a digit while a button happens to hold focus should
 * still apply a code. Only keys the control itself consumes are off limits, so the set
 * below is Space and Enter and nothing else. Widening it to "any key while a button is
 * focused" would silently kill the chord layer.
 *
 * ⚠️ **A third refusal lives at the bottom of this file: `isBareKey` (#1940)** — a key
 * pressed WITH Ctrl, Cmd or Alt is a command to the browser or the system, never a
 * one-key shortcut. It is used beyond the hook, by every listener that matches a letter.
 *
 * ⚠️ **A fourth rule keeps a key from ever ARRIVING: `keepKeyInOverlay` (#2016)** — a bare key
 * pressed inside a popover, a dialog, a menu or a select stops in it, in the `components/ui`
 * wrappers, so a page listener never sees it; a hand-built overlay wires it itself, with the
 * keys its own listeners need named (`keepKeyInOverlayExcept`, #2042).
 *
 * ⚠️ **The sibling stand-down is NOT here** — it is one line in the hook
 * (`if (e.defaultPrevented) return`). Radix menus and dialogs handle their own
 * navigation and `preventDefault` before this window-bubble listener runs, so
 * `defaultPrevented` is the platform's own "already handled" signal. That was measured,
 * not assumed: `ArrowDown` and `Escape` inside an open `DropdownMenu` both arrive at
 * window with it set. Reading the signal beats keeping an allow-list of overlay roles,
 * which is the enumeration debt this codebase keeps paying.
 */

/**
 * The only keys a control activates on. Both spellings of Space are accepted:
 * `' '` is the modern `KeyboardEvent.key`, `'Spacebar'` the legacy one some
 * environments still emit.
 */
const SPACE_KEYS = new Set([' ', 'Spacebar'])

/**
 * Roles whose control performs its own action on **Space**.
 *
 * ⚠️ `option` and `treeitem` are deliberately ABSENT. They do activate on Space in a
 * standard listbox/tree, but every list in these workbenches uses the
 * `aria-activedescendant` model — the CONTAINER holds focus, never the row — so
 * including them would protect nothing that exists while risking the primary
 * interaction (Space toggles playback with the clip list focused, and that list is a
 * `role="listbox"`). Add them the day a surface makes its rows focusable, not before.
 */
const SPACE_ACTIVATED_ROLES = new Set([
  'button',
  'checkbox',
  'radio',
  'switch',
  'tab',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
])

/** Roles whose control performs its own action on **Enter** — Space's set plus links. */
const ENTER_ACTIVATED_ROLES = new Set([...SPACE_ACTIVATED_ROLES, 'link'])

/**
 * The role a bare element carries with no explicit `role` attribute.
 *
 * Only the cases that can reach this predicate are listed: `INPUT`, `SELECT` and
 * `TEXTAREA` are already refused one guard earlier by the hook's text-field check, so
 * they are covered whether or not they appear here.
 */
function implicitRole(el: Element): string | null {
  switch (el.tagName) {
    case 'BUTTON':
      return 'button'
    case 'SUMMARY':
      // <summary> toggles its <details> on both Space and Enter.
      return 'button'
    case 'A':
      return el.hasAttribute('href') ? 'link' : null
    case 'INPUT': {
      const type = (el as HTMLInputElement).type
      if (type === 'checkbox') return 'checkbox'
      if (type === 'radio') return 'radio'
      if (type === 'button' || type === 'submit' || type === 'reset' || type === 'file') return 'button'
      return null
    }
    default:
      return null
  }
}

/**
 * Does the focused element perform its own action for this key?
 *
 * Pass `document.activeElement` — NOT `event.target`. For a real keydown the two
 * coincide (key events dispatch at the focused node), but the element whose native
 * behaviour is at stake is the focused one, and naming it that way is what makes the
 * rule legible. It also keeps the predicate testable in jsdom, where a test dispatches
 * on `window` and `event.target` is the window.
 *
 * Returns `false` for every non-activation key, so callers can apply it unconditionally.
 */
export function focusedElementOwnsKey(key: string, el: Element | null): boolean {
  if (!el) return false

  const isSpace = SPACE_KEYS.has(key)
  const isEnter = key === 'Enter'
  if (!isSpace && !isEnter) return false

  // An explicit role wins — that is what the accessibility tree reports, and a
  // <div role="button"> is activated by its own handler exactly like a <button>.
  const role = el.getAttribute('role')?.trim().toLowerCase() || implicitRole(el)
  if (!role) return false

  return isSpace ? SPACE_ACTIVATED_ROLES.has(role) : ENTER_ACTIVATED_ROLES.has(role)
}

/**
 * The activation keys themselves, exported so a guard can assert over the whole set
 * rather than the one or two a workbench happens to claim today. A workbench that adds
 * `Enter` to its `extraKeys` is then covered without anyone remembering to widen a test.
 */
export const ACTIVATION_KEYS: readonly string[] = [' ', 'Spacebar', 'Enter']

/**
 * Roles whose element is a CONTROL the user operates — focus here means they are working
 * that thing, not the surface's list, so the arrow keys belong to it (or to nobody).
 *
 * ⚠️ `option` and `treeitem` are absent for the same reason they are absent above: the
 * lists here are `aria-activedescendant`-driven, so a row never holds focus, and calling
 * a row a "control" would be describing a state that does not occur.
 */
const CONTROL_ROLES = new Set([
  'button', 'link', 'checkbox', 'radio', 'switch', 'tab',
  'menuitem', 'menuitemcheckbox', 'menuitemradio',
  'combobox', 'textbox', 'searchbox', 'slider', 'spinbutton',
])

/** Tags that are controls whatever they claim — the platform's own interactive set. */
const CONTROL_TAGS = new Set(['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'SUMMARY'])

/**
 * Is focus sitting on some OTHER control, rather than on the surface the arrow keys serve?
 *
 * This is the predicate behind #789, and it is deliberately the INVERSE of the obvious
 * one. "Focus must be inside the list container" is what anybody would reach for, and it
 * is wrong twice over — both measured, not reasoned:
 *
 *  - **On a fresh page load `document.activeElement` is `BODY`** — nothing is focused —
 *    and ArrowDown still works, selecting the first clip. That is how the surface is
 *    meant to be picked up: arrive, press Down, go. A containment check kills the
 *    primary entry path.
 *  - **Panel navigation focuses a plain `<div>`.** ArrowRight from the transcript moves
 *    focus to `CodePanel`'s container (`DIV`, `role: null`, `tabIndex: 0`), and
 *    ArrowLeft must still reach the hook from there to get back. A containment check
 *    strands the user in the panel.
 *
 * So the rule is three-way: focus in the surface → ours; focus nowhere (`body`/null) →
 * ours, because no control wants the key; focus on another control → **theirs**.
 * Anything unrecognised (a plain container div) keeps today's behaviour, which is the
 * safe direction — this guard should never be the reason navigation stops working.
 */
export function focusIsOnAnotherControl(el: Element | null): boolean {
  if (!el || el === document.body || el === document.documentElement) return false

  const role = el.getAttribute('role')?.trim().toLowerCase()
  // An explicit role wins in BOTH directions: a `role="listbox"` container is the
  // surface itself even though it is focusable, and a `<div role="button">` is a control
  // even though its tag is inert.
  if (role) return CONTROL_ROLES.has(role)

  if (el.tagName === 'A') return el.hasAttribute('href')
  return CONTROL_TAGS.has(el.tagName)
}

/**
 * A printable character that is neither a letter, a digit nor a space — `[`, `]`, `,`,
 * `<`. One code point; a named key (`F2`, `Enter`, `Dead`) is longer and never matches.
 */
const TYPED_SYMBOL = /^[^\p{L}\p{N}\s]$/u

/**
 * Is this a BARE key — pressed with no Ctrl, Cmd or Alt — and so one a single-key
 * shortcut may act on? (#1940)
 *
 * A shortcut written as `if (e.key === 's')` fires for Ctrl+S, Cmd+S and Alt+S too: the
 * key is `s` in all four. MEASURED on a scratch install before this existed
 * (2026-12-10h), a passage selected on each of the four coding pages: Ctrl+C, Cmd+C and
 * Alt+C opened *Create code* and nothing was copied (the browser's `copy` event never
 * fired, because the listener had cancelled the keydown); Ctrl+S quoted the passage;
 * Ctrl+N opened *Create note*; Ctrl+J jumped to the next uncoded passage; and on the
 * observation page Ctrl+P cut a new clip. With Ctrl or Cmd the key is a command to the
 * browser, the system or the app's menu — copy, save, print — and belongs to it.
 *
 * ⚠️ **Shift is not asked about.** It is part of how a key is typed (`G`, `<`, `M`), and
 * a handler that distinguishes it reads `shiftKey` itself.
 *
 * ⚠️ **Alt is a command for a letter, a digit or a named key — NOT for a symbol.** Alt
 * with a letter is how a browser's and a system's menus are opened (Alt+F, Alt+E), and
 * Alt+C opened *Create code* here (measured). But on many keyboards Alt is the only way
 * to TYPE a symbol: `[` is Option+5 on a German Mac keyboard and AltGr+8 on a German Windows one,
 * and Windows may report AltGr as Ctrl+Alt. Refusing every Alt would take Text Coding's
 * `[` / `]` (previous / next column) away from those keyboards, so a symbol arriving
 * with Alt — or with Ctrl+Alt — is the character that was typed. Cmd with it, or Ctrl
 * alone, is still a command. **Reasoned from how layouts produce characters, not driven
 * on such a keyboard** — the alternative costs those keyboards a working shortcut for
 * certain, which is why the exemption is here rather than left for a report.
 *
 * ⚠️ **Call it AFTER whatever reads a modifier on purpose** — Ctrl+Z, Ctrl+ArrowDown
 * (jump to the end), Alt+ArrowLeft (the start edge), Ctrl+Home — never before it.
 *
 * Every handler that compares a key with one letter asks this or names its modifier:
 * `keyboard-scope.test.ts` scans the sources for one that does neither.
 */
export function isBareKey(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'>): boolean {
  if (e.metaKey) return false
  if (e.altKey) return TYPED_SYMBOL.test(e.key)
  return !e.ctrlKey
}

/** What `keepKeyInOverlay` reads of a key event: a DOM one or React's. */
type OverlayKeyEvent = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'stopPropagation'>

/**
 * A key pressed INSIDE an overlay — a popover, a dialog, a menu, a select — stays in it (#2016).
 *
 * The coding pages' shortcuts listen on `window`, and a digit CODES the selected passage. An
 * overlay's controls cancel nothing for a digit or a letter, so a `0` pressed in the conversation
 * page's *Speaker* filter, a code's colour or *Options* popover, a turn's *Add code* list, the
 * keyboard-shortcuts dialog or a turn's right-click menu wrote a coding to the turn behind it
 * (MEASURED on the bundled example, 2026-12-18c, one fresh page each). React also bubbles a
 * portal's events through its React ancestors, so the same keys reached `CodePanel`'s container
 * handler (#1041) and moved its list.
 *
 * So every overlay's content, in its `components/ui` wrapper, stops a BARE key leaving it:
 * - **stopped, never cancelled** — `preventDefault` would stop typing in the overlay's own fields,
 *   arrows scrolling it and a menu's type-ahead;
 * - **Escape is left alone** — Radix closes the overlay on it (on `document`, in the capture
 *   phase, before this runs), and the page's Escape ladder stands down on `defaultPrevented`;
 * - **a key with Ctrl, Cmd or Alt still leaves** (`isBareKey`): Ctrl+Z undoes from anywhere, and
 *   a command belongs to the browser or the app wherever it is pressed.
 *
 * ⚠️ A listener that must hear EVERY key — the inactivity timer — listens in the CAPTURE phase,
 * which runs before any of this (`lib/auth-context.tsx`).
 */
export function keepKeyInOverlay(e: OverlayKeyEvent): void {
  if (e.key !== 'Escape' && isBareKey(e)) e.stopPropagation()
}

/**
 * The overlay wrappers' `onKeyDown`: the caller's own handler first, then `keepKeyInOverlay`.
 * Every Radix overlay content in `components/ui` goes through it, and
 * `components/ui/overlay-keys-2016.test.ts` fails one that does not.
 */
export function overlayKeyDown<E extends OverlayKeyEvent>(own?: (e: E) => void): (e: E) => void {
  return e => {
    own?.(e)
    keepKeyInOverlay(e)
  }
}

/**
 * A HAND-BUILT overlay's `onKeyDown` (#2042): `keepKeyInOverlay`, except for the bare keys
 * named in `lets`, which a listener OUTSIDE the overlay must still hear.
 *
 * A hand-built overlay is one no `components/ui` wrapper draws — the top bar's menus, its
 * *Help* panel, the floating *Create code* and *Create note* boxes, the focus-trapped panels —
 * and each keeps its own `document` key handling, so what may leave is decided per overlay,
 * never pasted: `Tab` where `hooks/useFocusTrap` wraps focus (`keepKeyInTrap`), `?` where the
 * overlay tells the reader to press it. Escape and a command leave anyway.
 * `components/hand-built-overlay-keys-2042.test.tsx` fails an unwired one.
 */
export function keepKeyInOverlayExcept(...lets: string[]): (e: OverlayKeyEvent) => void {
  return e => {
    if (!lets.includes(e.key)) keepKeyInOverlay(e)
  }
}
