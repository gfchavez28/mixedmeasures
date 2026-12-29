/**
 * Target-spec tests for useCodeChordShortcuts — #388 Phase 1.
 *
 * Unlike the full workbench integration (which only a human can verify — plan §6),
 * the hook's pure routing/state-machine logic IS exercisable in jsdom by dispatching
 * `window` keydown events against spy callbacks. These lock the Section-3 canon
 * (1500ms clear-on-timeout, layered Escape, cancel-on-non-digit, §3a category ordering,
 * F2 rename-at-0 fix) as the target behavior.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { renderHook, act, render, cleanup } from '@testing-library/react'
import { createElement } from 'react'
import MagnitudeStrip from '@/components/MagnitudeStrip'
import { useCodeChordShortcuts, CHORD_TIMEOUT_MS, type UseCodeChordShortcutsOptions } from './useCodeChordShortcuts'
import type { ShortcutCodeInput } from '@/lib/codeShortcuts'
import { ACTIVATION_KEYS } from '@/lib/keyboard-scope'

type Code = ShortcutCodeInput

// universal 0/1 ; category 100 (codes 11,12) ; category 200 (code 21)
const CODES: Code[] = [
  { id: 1, numeric_id: 0, is_universal: true },
  { id: 2, numeric_id: 1, is_universal: true },
  { id: 11, category_id: 100 },
  { id: 12, category_id: 100 },
  { id: 21, category_id: 200 },
]

function setup(overrides: Partial<UseCodeChordShortcutsOptions<Code>> = {}) {
  const spies = {
    onToggleCode: vi.fn(),
    onJumpUncoded: vi.fn(),
    onToggleQuote: vi.fn(),
    onCreateCode: vi.fn(),
    onCreateNote: vi.fn(),
    onEditOrRename: vi.fn(),
    onArrowNav: vi.fn(),
    onArrowHorizontal: vi.fn(() => true),
    clearSelection: vi.fn(),
    onEscapeFallback: vi.fn(),
    onUndo: vi.fn(),
    onRedo: vi.fn(),
  }
  const initialProps: UseCodeChordShortcutsOptions<Code> = {
    codes: CODES,
    selectionCount: 1,
    isEditing: false,
    arrowNavEnabled: true,
    ...spies,
    ...overrides,
  }
  const view = renderHook((props: UseCodeChordShortcutsOptions<Code>) => useCodeChordShortcuts(props), {
    initialProps,
  })
  return { view, ...spies }
}

function press(key: string, init: KeyboardEventInit = {}) {
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))
  })
}

afterEach(() => {
  vi.useRealTimers()
})

describe('useCodeChordShortcuts', () => {
  describe('numeric / universal', () => {
    it('applies the universal 0 and 1 codes directly', () => {
      const { onToggleCode } = setup()
      press('0')
      press('1')
      expect(onToggleCode.mock.calls.map(c => c[0].id)).toEqual([1, 2])
    })

    it('with no categories, applies any digit by numeric_id', () => {
      const { onToggleCode } = setup({ codes: [{ id: 5, numeric_id: 3 }, { id: 6, numeric_id: 4 }] })
      press('3')
      press('4')
      expect(onToggleCode.mock.calls.map(c => c[0].id)).toEqual([5, 6])
    })
  })

  describe('chord', () => {
    it('prefix digit arms the chord without applying a code, then the code digit resolves it', () => {
      const { view, onToggleCode } = setup()
      press('2')
      expect(onToggleCode).not.toHaveBeenCalled()
      expect(view.result.current.chordPrefix).toBe(2)
      expect(view.result.current.pendingCategoryId).toBe(100)
      press('1')
      expect(onToggleCode.mock.calls.map(c => c[0].id)).toEqual([11])
      expect(view.result.current.chordPrefix).toBeNull()
    })

    it('resolves second-category chords (3.1 → code 21)', () => {
      const { onToggleCode } = setup()
      press('3'); press('1')
      expect(onToggleCode.mock.calls[0][0].id).toBe(21)
    })

    it('§3a: maps prefix digits by category APPEARANCE order, not category_id or category_order', () => {
      // category 200 appears first → it is prefix digit 2; category 100 → digit 3.
      const reordered: Code[] = [
        { id: 21, category_id: 200 },
        { id: 11, category_id: 100 },
      ]
      const { onToggleCode } = setup({ codes: reordered })
      press('2'); press('1')
      expect(onToggleCode.mock.calls[0][0].id).toBe(21) // first-appearing category
    })

    it('clears on timeout WITHOUT applying a code (canon decision 1)', () => {
      vi.useFakeTimers()
      const { view, onToggleCode } = setup()
      press('2')
      expect(view.result.current.chordPrefix).toBe(2)
      act(() => { vi.advanceTimersByTime(CHORD_TIMEOUT_MS) })
      expect(view.result.current.chordPrefix).toBeNull()
      expect(onToggleCode).not.toHaveBeenCalled()
    })

    it('a non-digit key cancels a pending chord AND passes through to its action', () => {
      const { view, onToggleCode, onJumpUncoded } = setup()
      press('2')
      press('j')
      expect(view.result.current.chordPrefix).toBeNull()
      expect(onToggleCode).not.toHaveBeenCalled()
      expect(onJumpUncoded).toHaveBeenCalledOnce()
    })

    it('a modifier-only keydown does NOT cancel a pending chord', () => {
      const { view, onToggleCode } = setup()
      press('2')
      press('Shift', { shiftKey: true })
      expect(view.result.current.chordPrefix).toBe(2)
      press('1')
      expect(onToggleCode.mock.calls[0][0].id).toBe(11)
    })

    it('Ctrl+digit does not apply a code or arm a chord', () => {
      const { view, onToggleCode } = setup()
      press('2', { ctrlKey: true })
      expect(view.result.current.chordPrefix).toBeNull()
      expect(onToggleCode).not.toHaveBeenCalled()
    })
  })

  describe('layered Escape (focus-aware, one layer per press — H-D)', () => {
    it('layer 1: clears a pending chord and stops (no selection clear, no fallback)', () => {
      const { view, clearSelection, onEscapeFallback } = setup()
      press('2')
      press('Escape')
      expect(view.result.current.chordPrefix).toBeNull()
      expect(clearSelection).not.toHaveBeenCalled()
      expect(onEscapeFallback).not.toHaveBeenCalled()
    })

    it('list focused + selection, no chord: clears the selection (not fallback)', () => {
      const { clearSelection, onEscapeFallback } = setup({ selectionCount: 2, arrowNavEnabled: true })
      press('Escape')
      expect(clearSelection).toHaveBeenCalledOnce()
      expect(onEscapeFallback).not.toHaveBeenCalled()
    })

    it('side panel focused: dismisses the panel (fallback), never clears the selection', () => {
      const { clearSelection, onEscapeFallback } = setup({ selectionCount: 2, arrowNavEnabled: false })
      press('Escape')
      expect(onEscapeFallback).toHaveBeenCalledOnce()
      expect(clearSelection).not.toHaveBeenCalled()
    })

    it('list focused + no selection: does nothing', () => {
      const { clearSelection, onEscapeFallback } = setup({ selectionCount: 0, arrowNavEnabled: true })
      press('Escape')
      expect(clearSelection).not.toHaveBeenCalled()
      expect(onEscapeFallback).not.toHaveBeenCalled()
    })

    it('Escape while typing in a side-panel input still dismisses the panel (H-E carve-out)', () => {
      const { onEscapeFallback } = setup({ arrowNavEnabled: false })
      const input = document.createElement('input')
      document.body.appendChild(input)
      act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
      expect(onEscapeFallback).toHaveBeenCalledOnce()
      document.body.removeChild(input)
    })
  })

  describe('verbs and gating', () => {
    it('j and F2 work with NO selection (F2 rename-at-0 fix, G-H)', () => {
      const { onJumpUncoded, onEditOrRename } = setup({ selectionCount: 0 })
      press('j')
      press('F2')
      expect(onJumpUncoded).toHaveBeenCalledOnce()
      expect(onEditOrRename).toHaveBeenCalledOnce()
    })

    it('s/c/n and numeric apply require a selection', () => {
      const { onToggleQuote, onCreateCode, onCreateNote, onToggleCode } = setup({ selectionCount: 0 })
      press('s'); press('c'); press('n'); press('0')
      expect(onToggleQuote).not.toHaveBeenCalled()
      expect(onCreateCode).not.toHaveBeenCalled()
      expect(onCreateNote).not.toHaveBeenCalled()
      expect(onToggleCode).not.toHaveBeenCalled()
    })

    it('s/c/n fire when a selection exists', () => {
      const { onToggleQuote, onCreateCode, onCreateNote } = setup({ selectionCount: 1 })
      press('s'); press('c'); press('n')
      expect(onToggleQuote).toHaveBeenCalledOnce()
      expect(onCreateCode).toHaveBeenCalledOnce()
      expect(onCreateNote).toHaveBeenCalledOnce()
    })
  })

  describe('arrows', () => {
    it('Up/Down navigate when arrowNavEnabled; Shift = extend, Ctrl = jump', () => {
      const { onArrowNav } = setup({ arrowNavEnabled: true })
      press('ArrowDown')
      press('ArrowUp', { shiftKey: true })
      press('ArrowDown', { ctrlKey: true })
      press('ArrowUp', { ctrlKey: true, shiftKey: true })
      expect(onArrowNav.mock.calls).toEqual([
        [1, { extend: false, jump: false }],
        [-1, { extend: true, jump: false }],
        [1, { extend: false, jump: true }],
        [-1, { extend: true, jump: true }],
      ])
    })

    it('Up/Down are left alone when arrowNavEnabled is false (does not swallow, G-E)', () => {
      const { onArrowNav } = setup({ arrowNavEnabled: false })
      press('ArrowDown')
      expect(onArrowNav).not.toHaveBeenCalled()
    })

    it('Left/Right route to the horizontal handler', () => {
      const { onArrowHorizontal } = setup()
      press('ArrowLeft')
      press('ArrowRight')
      expect(onArrowHorizontal.mock.calls).toEqual([
        ['left', { shift: false, alt: false }],
        ['right', { shift: false, alt: false }],
      ])
    })
  })

  describe('extraKeys (workbench-specific, ungated + boolean-return — H-B / P3.1)', () => {
    it('fires an extra key (handler self-gates), even with no selection or list focus', () => {
      const onBracket = vi.fn(() => true)
      setup({ arrowNavEnabled: false, selectionCount: 0, extraKeys: { '[': onBracket } })
      press('[')
      expect(onBracket).toHaveBeenCalledOnce()
    })

    it('a handler returning false does not stop the key (no preventDefault, falls through)', () => {
      const onSpace = vi.fn(() => false)
      const { onToggleCode } = setup({ selectionCount: 1, extraKeys: { ' ': onSpace } })
      press(' ')
      expect(onSpace).toHaveBeenCalledOnce()
      expect(onToggleCode).not.toHaveBeenCalled()
    })

    it('cancels a pending chord then fires the extra key (cancel + passthrough)', () => {
      const onG = vi.fn(() => true)
      const { view, onToggleCode } = setup({ arrowNavEnabled: true, extraKeys: { g: onG } })
      press('2')
      press('g')
      expect(view.result.current.chordPrefix).toBeNull()
      expect(onToggleCode).not.toHaveBeenCalled()
      expect(onG).toHaveBeenCalledOnce()
    })
  })

  describe('enabled flag (P3.1)', () => {
    it('bails entirely when enabled is false', () => {
      const { onToggleCode, onJumpUncoded } = setup({ enabled: false })
      press('0')
      press('j')
      expect(onToggleCode).not.toHaveBeenCalled()
      expect(onJumpUncoded).not.toHaveBeenCalled()
    })
  })

  describe('undo / redo', () => {
    it('Ctrl+Z undoes; Ctrl+Y and Ctrl+Shift+Z redo (incl. uppercase Z, G-I)', () => {
      const { onUndo, onRedo } = setup()
      press('z', { ctrlKey: true })
      press('y', { ctrlKey: true })
      press('Z', { ctrlKey: true, shiftKey: true })
      expect(onUndo).toHaveBeenCalledOnce()
      expect(onRedo).toHaveBeenCalledTimes(2)
    })
  })

  describe('guards', () => {
    it('ignores keystrokes originating in an INPUT', () => {
      const { onToggleCode } = setup()
      const input = document.createElement('input')
      document.body.appendChild(input)
      act(() => {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: '0', bubbles: true }))
      })
      expect(onToggleCode).not.toHaveBeenCalled()
      document.body.removeChild(input)
    })

    it('bails entirely while isEditing', () => {
      const { onToggleCode, onJumpUncoded } = setup({ isEditing: true })
      press('0')
      press('j')
      expect(onToggleCode).not.toHaveBeenCalled()
      expect(onJumpUncoded).not.toHaveBeenCalled()
    })
  })
})

describe('slab-3d contract additions', () => {
  it('onEscapeMode sits between the chord layer and the overlay layer', () => {
    const order: string[] = []
    const { view } = setup({
      onEscapeMode: vi.fn(() => { order.push('mode'); return true }),
      onEscapeOverlay: vi.fn(() => { order.push('overlay'); return true }),
    })
    // No pending chord → mode is the first live layer and consumes the press.
    press('Escape')
    expect(order).toEqual(['mode'])
    view.unmount()
  })

  it('a chord still unwinds before the mode layer', () => {
    const onEscapeMode = vi.fn(() => true)
    const { view } = setup({ onEscapeMode })
    press('2')          // arm a chord (category 100)
    press('Escape')     // layer 1: clears the chord, never reaches the mode
    expect(onEscapeMode).not.toHaveBeenCalled()
    press('Escape')     // now the mode layer consumes it
    expect(onEscapeMode).toHaveBeenCalledTimes(1)
    view.unmount()
  })

  it('j falls through to extraKeys when the surface provides no onJumpUncoded (D4)', () => {
    const shuttle = vi.fn(() => true)
    const { view } = setup({ onJumpUncoded: undefined, extraKeys: { j: shuttle } })
    press('j')
    expect(shuttle).toHaveBeenCalledTimes(1)
    view.unmount()
  })

  it('j stays jump-to-uncoded on surfaces that provide it', () => {
    const shuttle = vi.fn(() => true)
    const { view, onJumpUncoded } = setup({ extraKeys: { j: shuttle } })
    press('j')
    expect(onJumpUncoded).toHaveBeenCalledTimes(1)
    expect(shuttle).not.toHaveBeenCalled()
    view.unmount()
  })

  it('onArrowHorizontal receives the shift/alt modifiers (boundary nudges)', () => {
    const { view, onArrowHorizontal } = setup()
    press('ArrowRight', { shiftKey: true })
    press('ArrowLeft', { altKey: true })
    expect(onArrowHorizontal.mock.calls).toEqual([
      ['right', { shift: true, alt: false }],
      ['left', { shift: false, alt: true }],
    ])
    view.unmount()
  })

  it('extraKeys handlers receive the KeyboardEvent (Shift-variant steps)', () => {
    const seen: boolean[] = []
    const { view } = setup({
      extraKeys: { ',': (e: KeyboardEvent) => { seen.push(e.shiftKey); return true } },
    })
    press(',')
    press(',', { shiftKey: true })
    expect(seen).toEqual([false, true])
    view.unmount()
  })
})

/**
 * #784 — the two stand-down rules.
 *
 * Both were found by a screen-reader pass and then MEASURED in Chrome, and neither is
 * visible to a test that only dispatches keys at a bare window: the first needs a real
 * focused control, the second needs a real event that something else already handled.
 */
describe('#784 stand-down rules', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  /** A real focused control, because `document.activeElement` is what the guard reads. */
  function focusButton(): HTMLButtonElement {
    const b = document.createElement('button')
    b.textContent = 'Fit'
    document.body.appendChild(b)
    b.focus()
    return b
  }

  /** Dispatch and hand back the event, so the harm (`preventDefault`) is assertable. */
  function pressReturning(key: string, from: EventTarget = window): KeyboardEvent {
    const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    act(() => { from.dispatchEvent(e) })
    return e
  }

  describe('stand-down 1 — the focused control owns activation keys', () => {
    // Population over the activation set, so a workbench that adds `Enter` to its
    // extraKeys tomorrow is covered without anyone widening this test.
    for (const key of ACTIVATION_KEYS) {
      it(`does not claim ${JSON.stringify(key)} while a button has focus`, () => {
        const handler = vi.fn(() => true)
        const { view } = setup({ extraKeys: { [key]: handler } })
        focusButton()

        const e = pressReturning(key)

        expect(handler).not.toHaveBeenCalled()
        // The real harm: a prevented default cancels the button's native activation.
        expect(e.defaultPrevented).toBe(false)
        view.unmount()
      })
    }

    it('STILL claims Space when the list container has focus — the primary interaction', () => {
      const handler = vi.fn(() => true)
      const { view } = setup({ extraKeys: { ' ': handler } })
      const list = document.createElement('div')
      list.setAttribute('role', 'listbox')
      list.tabIndex = 0
      document.body.appendChild(list)
      list.focus()

      pressReturning(' ')

      expect(handler).toHaveBeenCalledTimes(1)
      view.unmount()
    })

    it('leaves the chord layer global — `c` still fires with a button focused', () => {
      const { view, onCreateCode } = setup()
      focusButton()

      pressReturning('c')

      expect(onCreateCode).toHaveBeenCalledTimes(1)
      view.unmount()
    })
  })

  describe('stand-down 2 — another widget already handled the key', () => {
    /**
     * Mirrors the real flow: a Radix menu item handles the key and calls
     * `preventDefault` on the way up, so the window-bubble listener sees it marked.
     * MEASURED against an open DropdownMenu — ArrowDown and Escape both arrive with
     * `defaultPrevented` set.
     */
    function pressThroughHandledWidget(key: string): void {
      const widget = document.createElement('div')
      widget.setAttribute('role', 'menu')
      document.body.appendChild(widget)
      widget.addEventListener('keydown', ev => ev.preventDefault())
      pressReturning(key, widget)
    }

    it('does not move the list selection for an ArrowDown the menu consumed', () => {
      const { view, onArrowNav } = setup()
      pressThroughHandledWidget('ArrowDown')
      expect(onArrowNav).not.toHaveBeenCalled()
      view.unmount()
    })

    it('does not run the Escape ladder for an Escape the menu consumed', () => {
      const { view, clearSelection } = setup({ selectionCount: 2 })
      pressThroughHandledWidget('Escape')
      expect(clearSelection).not.toHaveBeenCalled()
      view.unmount()
    })

    // Positive control: without the consuming widget both keys still work, so the two
    // assertions above are pinning the guard rather than a broken harness.
    it('still acts on the same keys when nothing consumed them', () => {
      const { view, onArrowNav, clearSelection } = setup({ selectionCount: 2 })
      pressReturning('ArrowDown')
      pressReturning('Escape')
      expect(onArrowNav).toHaveBeenCalledTimes(1)
      expect(clearSelection).toHaveBeenCalledTimes(1)
      view.unmount()
    })
  })
})

/**
 * #789 — arrows ask where focus IS, not which panel is "active".
 *
 * ⚠️ Half of these assert that navigation KEEPS working. That is not padding: the failure
 * mode of this guard is the keyboard quietly going dead, which looks like nothing at all
 * and is exactly how the defect it fixes survived.
 */
describe('#789 arrow keys follow real focus', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    // jsdom leaves the removed node focused; put focus back on body explicitly.
    document.body.focus()
  })

  function focusEl(html: string): HTMLElement {
    const host = document.createElement('div')
    host.innerHTML = html
    const el = host.firstElementChild as HTMLElement
    document.body.appendChild(el)
    el.focus()
    return el
  }

  describe('vertical — the list selection', () => {
    it('does NOT move the selection while a toolbar button has focus', () => {
      const { view, onArrowNav } = setup({ arrowNavEnabled: true })
      focusEl('<button>Fit</button>')
      press('ArrowDown')
      expect(onArrowNav).not.toHaveBeenCalled()
      view.unmount()
    })

    // MEASURED: on a fresh page load `document.activeElement` is BODY and ArrowDown
    // selects the first clip. This is how the surface is picked up — arrive, press Down.
    it('STILL moves the selection when nothing is focused (the entry path)', () => {
      const { view, onArrowNav } = setup({ arrowNavEnabled: true })
      expect(document.activeElement).toBe(document.body)
      press('ArrowDown')
      expect(onArrowNav).toHaveBeenCalledTimes(1)
      view.unmount()
    })

    it('STILL moves the selection when the list container has focus', () => {
      const { view, onArrowNav } = setup({ arrowNavEnabled: true })
      focusEl('<div role="listbox" tabindex="0"></div>')
      press('ArrowDown')
      expect(onArrowNav).toHaveBeenCalledTimes(1)
      view.unmount()
    })
  })

  describe('horizontal — panel switching and boundary nudges', () => {
    /**
     * The one that mutates. On Observations this reaches `nudgeBoundary`, which EDITS a
     * clip's boundary and commits 600 ms later. Proven reachable on the frozen
     * observation, where the same path raised the frozen refusal with focus on `Fit`.
     */
    it('does NOT reach the handler while a toolbar button has focus', () => {
      const { view, onArrowHorizontal } = setup()
      focusEl('<button>Fit</button>')
      press('ArrowRight')
      expect(onArrowHorizontal).not.toHaveBeenCalled()
      view.unmount()
    })

    /**
     * ⚠️ Panel-return depends on this. MEASURED: ArrowRight from the transcript lands
     * focus on CodePanel's container — `DIV`, `role: null`, `tabIndex: 0` — and ArrowLeft
     * must still reach the hook from there. A containment-based guard would strand the
     * user in the panel with no way back.
     */
    it('STILL reaches the handler from a plain container div (panel focus)', () => {
      const { view, onArrowHorizontal } = setup()
      focusEl('<div tabindex="0" class="h-full flex flex-col"></div>')
      press('ArrowLeft')
      expect(onArrowHorizontal).toHaveBeenCalledTimes(1)
      view.unmount()
    })

    /**
     * ⚠️ Horizontal is deliberately NOT gated on `arrowNavEnabled` — panel switching has
     * to work FROM a rail panel, which is precisely when that flag is false. Pinning it
     * so the "make the two branches symmetrical" edit fails loudly.
     */
    it('is NOT gated on arrowNavEnabled — panel switching works with it false', () => {
      const { view, onArrowHorizontal } = setup({ arrowNavEnabled: false })
      press('ArrowLeft')
      expect(onArrowHorizontal).toHaveBeenCalledTimes(1)
      view.unmount()
    })
  })
})

describe('#870 (a) — the focused rating strip claims its keys, so the chord layer stands down', () => {
  // The REAL component, not a stand-in `div role="radiogroup"`: the stand-down
  // rides on the strip calling `preventDefault`, and a fixture that prevents on
  // the test's behalf would pass with the fix deleted (the #784 lesson — a
  // stand-down guard that passes by breaking the feature is the easy failure).
  afterEach(() => {
    cleanup()
    document.body.innerHTML = ''
  })

  // 0–1 by 1: the digit 2 is NOT a value here, and IS a chord prefix in CODES
  // (category 100 numbers 2). That is the collision the defect lived on.
  const SCALE = { min: 0, max: 1, step: 1, anchors: [] }

  function mountStrip() {
    return render(createElement(MagnitudeStrip, {
      codeName: 'Joy', scale: SCALE, value: null, onCommit: vi.fn(), onSkip: vi.fn(),
    }))
  }

  function pressOnFocused(key: string) {
    const target = document.activeElement
    expect(target).not.toBe(document.body)
    act(() => {
      ;(target as Element).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    })
  }

  it('an unmatched digit typed into the strip does not arm a chord', () => {
    const { view, onToggleCode } = setup()
    mountStrip()
    pressOnFocused('2')
    expect(view.result.current.chordPrefix).toBeNull()
    expect(onToggleCode).not.toHaveBeenCalled()
    view.unmount()
  })

  // #2168 — the 1 of 10 closed the strip, and the 0 then toggled the universal code 0 on the passage.
  it('🔴 10 typed into the strip is one rating, and applies no code', () => {
    const { view, onToggleCode } = setup()
    const onCommit = vi.fn(() => strip.unmount())
    const strip = render(createElement(MagnitudeStrip, {
      codeName: 'Joy', scale: { ...SCALE, max: 10 }, value: null, onCommit, onSkip: vi.fn(),
    }))
    pressOnFocused('1')
    pressOnFocused('0')
    expect(onCommit.mock.calls).toEqual([[10]])
    expect(onToggleCode).not.toHaveBeenCalled()
    expect(view.result.current.chordPrefix).toBeNull()
    view.unmount()
  })

  it('a letter verb typed into the strip does not fire', () => {
    const { view, onCreateNote, onCreateCode, onToggleQuote } = setup()
    mountStrip()
    pressOnFocused('n')
    pressOnFocused('c')
    pressOnFocused('s')
    expect(onCreateNote).not.toHaveBeenCalled()
    expect(onCreateCode).not.toHaveBeenCalled()
    expect(onToggleQuote).not.toHaveBeenCalled()
    view.unmount()
  })

  it('POSITIVE CONTROL — with the strip gone, the same keys reach the hook', () => {
    const { view, onCreateNote } = setup()
    const strip = mountStrip()
    strip.unmount()
    expect(document.activeElement).toBe(document.body)
    press('n')
    expect(onCreateNote).toHaveBeenCalledTimes(1)
    press('2')
    expect(view.result.current.chordPrefix).toBe(2)
    view.unmount()
  })
})

/**
 * #1940 — a one-key shortcut acts on a BARE key.
 *
 * MEASURED on a scratch install before the fix (2026-12-10h), a passage selected on each
 * of the four coding pages: Ctrl+C, Cmd+C and Alt+C opened *Create code* and no copy ran
 * (the browser's `copy` event never fired — the hook had cancelled the keydown); Ctrl+S
 * quoted the passage; Ctrl+N opened *Create note*; Ctrl+J jumped to the next uncoded
 * passage; and on the observation page Ctrl+P cut a new clip. The digits had always asked
 * about the modifiers; the letters, F2 and every `extraKeys` handler had not.
 *
 * ⚠️ Each case asserts BOTH halves — the action did not run AND the keydown was left
 * alone (`defaultPrevented` false) — because the second is what gives the key back to
 * the browser: a verb that is skipped but still cancelled copies nothing either.
 */
describe('#1940 — the shortcuts stand down for Ctrl, Cmd and Alt', () => {
  function pressed(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
    const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
    act(() => { window.dispatchEvent(e) })
    return e
  }

  const MODIFIERS = [
    ['Ctrl', { ctrlKey: true }],
    ['Cmd', { metaKey: true }],
    ['Alt', { altKey: true }],
  ] as const

  /** The hook's own verbs: the key, and the callback it runs on a bare press. */
  const VERBS = [
    ['c', 'onCreateCode'],
    ['s', 'onToggleQuote'],
    ['n', 'onCreateNote'],
    ['j', 'onJumpUncoded'],
    ['F2', 'onEditOrRename'],
  ] as const

  describe('population: every verb × every modifier', () => {
    for (const [key, callback] of VERBS) {
      for (const [name, init] of MODIFIERS) {
        it(`${name}+${key} runs nothing and leaves the key to the browser`, () => {
          const spies = setup()
          const e = pressed(key, init)
          expect(spies[callback]).not.toHaveBeenCalled()
          expect(e.defaultPrevented).toBe(false)
        })
      }
    }
  })

  it('POSITIVE CONTROL — the same keys, bare, still run their verbs and claim the key', () => {
    const spies = setup()
    for (const [key, callback] of VERBS) {
      const e = pressed(key)
      expect(spies[callback], key).toHaveBeenCalledTimes(1)
      expect(e.defaultPrevented, key).toBe(true)
    }
  })

  describe('extraKeys — one dispatcher, so every page’s own keys follow', () => {
    // What the four pages bind: g r (all) · i o p s u j k l (observation) · Space.
    const EXTRA = ['g', 'r', 'p', 'i', 'o', 'u', 'k', 'l', ' ']

    for (const [name, init] of MODIFIERS) {
      it(`${name} + a page’s own key never reaches its handler`, () => {
        const handlers = Object.fromEntries(EXTRA.map(k => [k, vi.fn(() => true)]))
        setup({ extraKeys: handlers })
        for (const key of EXTRA) {
          const e = pressed(key, init)
          expect(handlers[key], `${name}+${JSON.stringify(key)}`).not.toHaveBeenCalled()
          expect(e.defaultPrevented, `${name}+${JSON.stringify(key)}`).toBe(false)
        }
      })
    }

    it('POSITIVE CONTROL — bare, and with Shift, each reaches its handler', () => {
      const handlers = Object.fromEntries(EXTRA.map(k => [k, vi.fn(() => true)]))
      setup({ extraKeys: handlers })
      for (const key of EXTRA) {
        expect(pressed(key).defaultPrevented, JSON.stringify(key)).toBe(true)
        expect(handlers[key], JSON.stringify(key)).toHaveBeenCalledTimes(1)
      }
      // Shift is how `<` and `>` are typed, and `,` / `.` read it for the bigger step.
      const step = vi.fn(() => true)
      setup({ extraKeys: { ',': step } })
      pressed(',', { shiftKey: true })
      expect(step).toHaveBeenCalledTimes(1)
    })

    // Text Coding's `[` / `]` (previous / next column). `[` is Option+5 on a German Mac
    // keyboard and AltGr+8 on a German Windows one (which Windows may report as
    // Ctrl+Alt): on those keyboards the modifier is how the key is TYPED.
    it('a bracket typed through Option or AltGr still moves the column; Ctrl+[ and Cmd+[ do not', () => {
      const prev = vi.fn(() => true)
      setup({ extraKeys: { '[': prev } })
      pressed('[', { altKey: true })
      pressed('[', { altKey: true, ctrlKey: true })
      expect(prev).toHaveBeenCalledTimes(2)
      expect(pressed('[', { ctrlKey: true }).defaultPrevented).toBe(false)
      expect(pressed('[', { metaKey: true }).defaultPrevented).toBe(false)
      expect(prev).toHaveBeenCalledTimes(2)
    })
  })

  it('what reads a modifier ON PURPOSE is untouched: undo, redo, the arrow jump, the nudge', () => {
    const { onUndo, onRedo, onArrowNav, onArrowHorizontal } = setup()
    pressed('z', { ctrlKey: true })
    pressed('z', { metaKey: true })
    expect(onUndo).toHaveBeenCalledTimes(2)
    pressed('y', { ctrlKey: true })
    expect(onRedo).toHaveBeenCalledTimes(1)
    pressed('ArrowDown', { ctrlKey: true })
    expect(onArrowNav).toHaveBeenLastCalledWith(1, { extend: false, jump: true })
    pressed('ArrowLeft', { altKey: true })
    expect(onArrowHorizontal).toHaveBeenLastCalledWith('left', { shift: false, alt: true })
  })

  it('a pending chord is not completed by Ctrl+digit, and Ctrl+C does not leave it armed', () => {
    const { view, onToggleCode } = setup()
    pressed('2')
    expect(view.result.current.chordPrefix).toBe(2)
    pressed('c', { ctrlKey: true })
    expect(view.result.current.chordPrefix).toBeNull()
    pressed('2')
    pressed('1', { ctrlKey: true })
    expect(onToggleCode).not.toHaveBeenCalled()
    // …and Ctrl+1 CANCELLED the chord, as any non-digit key does: were it still armed,
    // the next bare digit would apply a code from category 2 the coder no longer meant.
    expect(view.result.current.chordPrefix).toBeNull()
  })
})
