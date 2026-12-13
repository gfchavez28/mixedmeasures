import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { buildShortcutCategories, type ShortcutCodeInput } from '@/lib/codeShortcuts'
import { focusedElementOwnsKey, focusIsOnAnotherControl, isBareKey } from '@/lib/keyboard-scope'

/**
 * Shared chord-dispatch keyboard layer for the coding workbenches (#388 Phase 1).
 *
 * Owns the `window` keydown listener and the numeric/chord state machine, delegating
 * every workbench-specific action to injected callbacks. Built to the Section-3 canon
 * of the refactor plan (the internal design notes):
 *   - chord prefix (digit 2-9) → code digit (1-9), resolved through the SHARED
 *     `buildShortcutCategories` helper so the keystroke can never desync from the
 *     visible label (`useCodeShortcutLabels`) — see plan §3a.
 *   - 1500ms clear-on-timeout (never auto-commits a code); a non-digit key cancels a
 *     pending chord immediately and then passes through to its normal action.
 *   - Escape unwinds ONE layer per press: pending-chord → media overlay (theater/PiP)
 *     → selection → fallback (panel).
 *     The inline-edit layer lives in the editing control's own handler, reached because
 *     this listener bails entirely while `isEditing` (plan G-B); don't add it here.
 *   - input guard skips INPUT/TEXTAREA/SELECT/contenteditable.
 *   - every one-key shortcut is a BARE key (#1940): with Ctrl, Cmd or Alt held the
 *     handler returns without claiming it, so Ctrl+C copies and Ctrl+S is the browser's.
 *
 * Stability (plan G-A / G-G): the listener is bound ONCE (mount-only effect) and reads
 * all volatile inputs through `optionsRef`, reassigned every render. Do not move options
 * into the effect deps — that reintroduces the per-keystroke rebind storm and the
 * stale-closure trap this hook exists to remove.
 */

/** Pending-chord clear timeout. Long + forgiving because it never auto-commits. */
export const CHORD_TIMEOUT_MS = 1500

export interface UseCodeChordShortcutsOptions<T extends ShortcutCodeInput> {
  /** Full code list; the chord map + numeric_id map are derived from it internally. */
  codes: T[]
  /** Count of currently-selected coding targets. Gates the verbs + numeric/chord apply. */
  selectionCount: number
  /** True while an inline edit (segment text / title / value) is active → handler bails. */
  isEditing: boolean
  /** True when the item list owns arrow nav (Up/Down). When false, arrows are left alone. */
  arrowNavEnabled: boolean
  /** When explicitly false, the whole handler bails (e.g. TextCodingView's analysis tab). Default true. */
  enabled?: boolean

  /** Apply/remove the resolved code on the current selection. */
  onToggleCode: (code: T) => void
  /** `j` — jump to next uncoded (allowed with no selection). */
  onJumpUncoded?: () => void
  /** `s` — toggle quote/excerpt on the selection (selection-gated). */
  onToggleQuote?: () => void
  /** `c` — open the create-code flow for the selection (selection-gated). */
  onCreateCode?: () => void
  /** `n` — open the create-note flow for the selection (selection-gated). */
  onCreateNote?: () => void
  /** `F2` — callback decides edit-at-1 / rename-at-0 / no-op-at-2+ (no selection gate; fixes G-H). */
  onEditOrRename?: () => void

  /** Up/Down list navigation. `extend` = Shift (range), `jump` = Ctrl/Cmd (to far end). */
  onArrowNav?: (direction: 1 | -1, opts: { extend: boolean; jump: boolean }) => void
  /** Left/Right. Return true if handled → the hook preventDefaults. Conversation/
   * document workbenches use it for panel focus (and ignore the modifiers); the
   * observation workbench reads them for boundary nudges (slab 3d: plain ±0.1 s,
   * shift ±1 s, alt = the start edge). */
  onArrowHorizontal?: (direction: 'left' | 'right', mods: { shift: boolean; alt: boolean }) => boolean

  /**
   * Workbench-specific keys (e.g. CodingWorkbench Space/`g`, TextCodingView `[`/`]`).
   * The hook calls the handler for a matching key (after the input/editing/enabled guards,
   * before the selection gate, so a handler may run with no selection); the handler does
   * ALL its own gating (focus, viewMode, …) and returns `true` if it acted — only then does
   * the hook `preventDefault` and stop. Returning `false` lets the key fall through.
   *
   * A handler is called for a BARE key only (#1940): never with Ctrl or Cmd held, nor with
   * Alt on a letter — so `p` cannot fire for Ctrl+P. Shift still reaches it (`,` / `.` read
   * it), and so does a symbol a keyboard types through Alt (`isBareKey`).
   */
  extraKeys?: Record<string, (event: KeyboardEvent) => boolean>

  /** Clear the current selection (Escape: list-focused layer). */
  clearSelection?: () => void
  /**
   * Escape layer for a transient surface MODE (slab 3d: the armed I/O mark on
   * the observation timeline). Checked right after the pending-chord layer and
   * BEFORE the overlay layer — a mode is the most recent thing the user armed,
   * and cancelling it must not also drop them out of theater. Return true if a
   * mode was dismissed (the press is consumed). extraKeys cannot carry Escape:
   * the ladder runs before the extraKeys dispatch, by design.
   */
  onEscapeMode?: () => boolean
  /**
   * Escape layer for a temporary media overlay state (video theater / PiP —
   * V1 slab 4). Checked after the mode layer; return true if an
   * overlay was exited (the press is consumed), false to fall through to the
   * panel/selection layers.
   */
  onEscapeOverlay?: () => boolean
  /**
   * Escape layer for a persistent surface STATE that outranks panel/selection
   * but must NOT pre-empt an open overlay (Observations D27: exit Follow —
   * §8i.0.8's slot). Checked AFTER overlay-dismiss, BEFORE panel/selection —
   * exiting follow from inside theater would be the wrong layer order, which
   * is why this cannot ride `onEscapeMode` (that slot runs before overlay).
   * Return true if the state was dismissed (the press is consumed).
   */
  onEscapePostOverlay?: () => boolean
  /** Escape layer when a side panel is focused (dismiss it) and the final fallback. */
  onEscapeFallback?: () => void

  onUndo?: () => void
  onRedo?: () => void
}

export interface UseCodeChordShortcutsResult {
  /** The pending chord prefix digit (2-9), or null. Drives the chord indicator UI. */
  chordPrefix: number | null
  /** The category id the pending prefix targets, or null (for an optional named indicator). */
  pendingCategoryId: number | null
  /** Imperatively clear any pending chord (e.g. on external state changes). */
  clearChord: () => void
}

const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta'])

export function useCodeChordShortcuts<T extends ShortcutCodeInput>(
  options: UseCodeChordShortcutsOptions<T>
): UseCodeChordShortcutsResult {
  // Always-current snapshot of the volatile inputs (callbacks, counts, flags, codes).
  const optionsRef = useRef(options)
  optionsRef.current = options

  // Chord-map structures derived from `codes` via the SHARED helper (plan §3a).
  // Recomputed only when the code list identity changes; mirrored into a ref so the
  // mount-only listener always reads the latest without being rebound.
  const structs = useMemo(() => {
    const categories = buildShortcutCategories(options.codes)
    const digitToCodes = new Map<number, Map<number, T>>()
    const digitToCategoryId = new Map<number, number>()
    categories.forEach((cat, i) => {
      const prefixDigit = i + 2 // chord prefixes occupy digits 2-9
      digitToCategoryId.set(prefixDigit, cat.categoryId)
      const inner = new Map<number, T>()
      cat.codes.forEach((code, j) => inner.set(j + 1, code)) // code digits 1-9
      digitToCodes.set(prefixDigit, inner)
    })
    const byNumericId = new Map<number, T>()
    for (const code of options.codes) {
      if (code.numeric_id != null) byNumericId.set(code.numeric_id, code)
    }
    return { digitToCodes, digitToCategoryId, byNumericId, hasCategories: categories.length > 0 }
  }, [options.codes])
  const structsRef = useRef(structs)
  structsRef.current = structs

  // Pending chord: state mirror drives re-render (indicator); ref is read inside the listener.
  const [chordPrefix, setChordPrefixState] = useState<number | null>(null)
  const chordPrefixRef = useRef<number | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearChord = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    chordPrefixRef.current = null
    setChordPrefixState(null)
  }, [])

  const armChord = useCallback((digit: number) => {
    if (timerRef.current) clearTimeout(timerRef.current)
    chordPrefixRef.current = digit
    setChordPrefixState(digit)
    timerRef.current = setTimeout(() => {
      // Timeout NEVER applies a code — it only clears the pending prefix (canon decision 1).
      timerRef.current = null
      chordPrefixRef.current = null
      setChordPrefixState(null)
    }, CHORD_TIMEOUT_MS)
  }, [])

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // Modifier-only keydowns must not cancel a chord or do anything.
      if (MODIFIER_KEYS.has(e.key)) return

      const o = optionsRef.current
      const s = structsRef.current

      if (o.enabled === false) return

      // ── Stand-down 1: another widget already handled this key (#784) ──
      // This listener is on `window` in the BUBBLE phase, so anything with its own
      // keyboard model — a Radix menu, a dialog — has already run and marked the event.
      // MEASURED, not assumed: `ArrowDown` and `Escape` pressed inside an open
      // DropdownMenu both arrive here with `defaultPrevented` set. Before this line one
      // ArrowDown did TWO things — moved the menu's active item AND moved the clip
      // selection underneath it — and Escape ran the workbench's unwind ladder while the
      // user only meant to close the menu.
      // ⚠️ Reading the platform's own "already handled" signal is deliberate: the
      // alternative is an allow-list of overlay roles, which is exactly the
      // hand-maintained enumeration that rots here.
      if (e.defaultPrevented) return

      // Input guard: never steal keystrokes from a text field / contenteditable.
      const target = e.target as HTMLElement | null
      const tag = target?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        // Carve-out (plan H-E): Escape still dismisses a focused side panel even while
        // typing in that panel's own field (matches CodingWorkbench's prior behavior).
        if (e.key === 'Escape' && !o.arrowNavEnabled) o.onEscapeFallback?.()
        return
      }
      // While inline-editing, bail entirely so the editor's own handler owns the keys
      // (this is also the Escape "edit" layer — plan G-B).
      if (o.isEditing) return

      // ── Stand-down 2: the focused control activates on this key ITSELF (#784) ──
      // Sibling of the input guard above and there for the same reason, one step
      // further out: a text field owns every key, a button owns Space and Enter. If we
      // claim one of those, `preventDefault()` cancels the control's native activation
      // and the button silently does nothing while the workbench does something else.
      // ⚠️ Activation keys ONLY — the chord layer and the letter verbs stay global on
      // purpose, so `c` and the digits still work with a toolbar button focused.
      if (focusedElementOwnsKey(e.key, document.activeElement)) return

      // No Ctrl, Cmd or Alt (#1940) — ONE reading, used by the digits here and by the
      // stand-down below, so a digit and a letter cannot disagree about a modifier again.
      const bareKey = isBareKey(e)
      const isPlainDigit = bareKey && e.key.length === 1 && e.key >= '0' && e.key <= '9'

      // ── Escape: layered unwind, one layer per press, focus-aware (plan H-D) ──
      // Side-panel-focused and list-focused are mutually exclusive, so this is
      // unambiguous: chord → (panel focused ⇒ dismiss it) → (list focused ⇒ clear selection).
      if (e.key === 'Escape') {
        if (chordPrefixRef.current !== null) { clearChord(); return }            // layer 1: chord
        if (o.onEscapeMode?.()) return                                           // layer 1b: surface mode (armed mark)
        if (o.onEscapeOverlay?.()) return                                        // layer 2: media overlay (theater/PiP)
        if (o.onEscapePostOverlay?.()) return                                    // layer 2b: surface state (Follow — D27)
        if (!o.arrowNavEnabled) { o.onEscapeFallback?.(); return }               // side panel → dismiss
        if (o.selectionCount > 0) { o.clearSelection?.(); return }               // list → clear selection
        return
      }

      // Any non-digit key cancels a pending chord, then passes through to its action.
      if (chordPrefixRef.current !== null && !isPlainDigit) clearChord()

      // ── Undo / redo ──
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault(); o.onUndo?.(); return
      }
      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) {
        e.preventDefault(); o.onRedo?.(); return
      }

      // ── Arrow navigation ──
      // ⚠️ BOTH arrow branches ask `focusIsOnAnotherControl` (#789) — app state alone was
      // never enough. `arrowNavEnabled` reports which PANEL is active, which stays true
      // while focus sits on a toolbar button, so arrows kept acting on a list the user
      // had left. Measured: ArrowDown with `Fit` focused moved the clip selection
      // (`clip-1113` → `clip-1114`) with no announcement, and ArrowRight reached
      // `nudgeBoundary` — an EDIT to the clip's boundary from a key aimed at a button.
      // ⚠️ The two branches take DIFFERENT gates and that asymmetry is deliberate: see
      // the horizontal branch below.
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        // Only claim the key (preventDefault) when the list actually owns nav — else
        // leave it for the focused panel's own roving nav / native scroll (plan G-E).
        if (o.arrowNavEnabled && !focusIsOnAnotherControl(document.activeElement)) {
          e.preventDefault()
          o.onArrowNav?.(e.key === 'ArrowDown' ? 1 : -1, {
            extend: e.shiftKey,
            jump: e.ctrlKey || e.metaKey,
          })
        }
        return
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        // ⚠️ NOT gated on `arrowNavEnabled`, and that is not an oversight: horizontal
        // arrows SWITCH PANELS, so they must work FROM a rail panel — which is exactly
        // when `arrowNavEnabled` is false. Adding it here would strand a keyboard user
        // in the codes panel with no way back (DocumentCodingWorkbench's `dir === 'left'
        // && focusedPanel !== 'document'` arm is the one that would break).
        // The control guard is still right: panel focus lands on a plain container
        // `<div>`, never a control, so returning from a panel is unaffected.
        if (focusIsOnAnotherControl(document.activeElement)) return
        const handled = o.onArrowHorizontal?.(e.key === 'ArrowLeft' ? 'left' : 'right', {
          shift: e.shiftKey,
          alt: e.altKey,
        })
        if (handled) e.preventDefault()
        return
      }

      // ── Stand-down 3: Ctrl, Cmd or Alt is held — a command, not a shortcut (#1940) ──
      // Everything BELOW this line is a one-key shortcut: `j`, F2, each page's
      // `extraKeys`, `s` / `c` / `n` and the digits. Everything ABOVE it reads a
      // modifier on purpose (Ctrl+Z, Ctrl+ArrowDown, Alt+ArrowLeft) and must stay above.
      // MEASURED before this line existed, on all four coding pages: Ctrl+C, Cmd+C and
      // Alt+C opened *Create code* and nothing was copied — the `preventDefault()` on
      // the verb is what cancelled the browser's copy; Ctrl+S quoted the passage; Ctrl+N
      // opened *Create note*; Ctrl+J jumped; Ctrl+P cut a clip on the observation page.
      // ⚠️ Returning WITHOUT `preventDefault()` is the point — the key goes back to the
      // browser. ⚠️ What "bare" means (Shift, and Alt with a symbol) is `isBareKey`'s to
      // say, in ONE place: `lib/keyboard-scope.ts`.
      if (!bareKey) return

      // ── Verbs that work with no selection ──
      // `j` is claimed ONLY when the surface provides jump-to-uncoded (D4): the
      // observation workbench deliberately omits it so the letter is free for
      // J-K-L transport via extraKeys below. An unconditional claim here would
      // silently eat the shuttle key.
      if (e.key === 'j' && o.onJumpUncoded) { e.preventDefault(); o.onJumpUncoded(); return }
      if (e.key === 'F2') { e.preventDefault(); o.onEditOrRename?.(); return } // no selection gate (G-H)

      // ── Workbench-specific keys (plan H-B; before the selection gate) ──
      // Ungated: the handler self-gates and returns true if it acted (→ preventDefault + stop);
      // a false return lets the key fall through to the rest of the handler.
      if (o.extraKeys && e.key in o.extraKeys) {
        if (o.extraKeys[e.key](e)) { e.preventDefault(); return }
      }

      // ── Everything below requires a selection ──
      if (o.selectionCount === 0) return

      if (e.key === 's') { e.preventDefault(); o.onToggleQuote?.(); return }
      if (e.key === 'c') { e.preventDefault(); o.onCreateCode?.(); return }
      if (e.key === 'n') { e.preventDefault(); o.onCreateNote?.(); return }

      // ── Numeric / chord code application ──
      if (isPlainDigit) {
        const digit = e.key.charCodeAt(0) - 48
        e.preventDefault()

        if (!s.hasCategories) {
          const code = s.byNumericId.get(digit)
          if (code) o.onToggleCode(code)
          return
        }

        if (chordPrefixRef.current === null) {
          if (digit === 0 || digit === 1) {
            // Universal row (0/1) resolves by numeric_id, not the chord space.
            const code = s.byNumericId.get(digit)
            if (code) o.onToggleCode(code)
          } else if (s.digitToCodes.has(digit)) {
            armChord(digit)
          }
          // digit 2-9 with no matching category → no-op
        } else {
          const prefix = chordPrefixRef.current
          clearChord()
          const code = s.digitToCodes.get(prefix)?.get(digit)
          if (code) o.onToggleCode(code)
        }
      }
    }

    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [clearChord, armChord]) // both stable → listener binds once

  // Clear any pending timer on unmount.
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current) }, [])

  const pendingCategoryId = chordPrefix !== null ? structs.digitToCategoryId.get(chordPrefix) ?? null : null

  return { chordPrefix, pendingCategoryId, clearChord }
}
