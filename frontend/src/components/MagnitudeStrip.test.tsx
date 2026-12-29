import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import MagnitudeStrip from './MagnitudeStrip'
import type { MagnitudeScale } from '@/lib/magnitude'

const BIPOLAR: MagnitudeScale = {
  min: -1,
  max: 1,
  step: 0.5,
  anchors: [
    { value: -1, label: 'strongly negative' },
    { value: 0, label: 'neither' },
    { value: 1, label: 'strongly positive' },
  ],
}

const ZERO_TEN: MagnitudeScale = { min: 0, max: 10, step: 1, anchors: [] }

afterEach(cleanup)

/**
 * Press a key on whatever the strip focused on mount.
 *
 * ⚠️ Dispatched on `document.activeElement`, not on a queried node, because the
 * strip's autoFocus IS the mechanism under test: focusing the control is what
 * stands the window-level chord layer down. Targeting the group directly would
 * pass even if autoFocus were removed.
 */
function press(key: string) {
  const target = document.activeElement
  expect(target).not.toBe(document.body)
  fireEvent.keyDown(target as Element, { key, bubbles: true })
}

function setup(scale: MagnitudeScale = BIPOLAR, value: number | null = null) {
  const onCommit = vi.fn()
  const onSkip = vi.fn()
  render(
    <MagnitudeStrip
      codeName="District support"
      scale={scale}
      value={value}
      onCommit={onCommit}
      onSkip={onSkip}
    />,
  )
  return { onCommit, onSkip }
}

describe('MagnitudeStrip — the instrument is on screen', () => {
  it('is ONE tab stop, not one per tick', () => {
    // A 0–10 scale is 11 ticks. Eleven tab stops per rating would make the
    // keyboard path slower than the mouse — the #771/#701b rule.
    setup(ZERO_TEN)
    const group = screen.getByRole('radiogroup')
    expect(group).toHaveAttribute('tabindex', '0')
    for (const tick of screen.getAllByRole('radio')) {
      expect(tick).toHaveAttribute('tabindex', '-1')
    }
  })

  it('names the group with the code AND its range — `−1 to 1`, never `−1–1` (#1520 d)', () => {
    setup()
    expect(screen.getByRole('radiogroup')).toHaveAccessibleName(
      'Rate District support, −1 to 1',
    )
    // The header prints the same range the marker does (one format, `scaleRange`).
    expect(screen.getByText('−1 to 1')).toBeInTheDocument()
  })

  it('speaks a tick as its value plus its anchor label', () => {
    setup()
    // The anchors are the whole point: a number judged against a stated scale is
    // an instrument reading, one judged against nothing is a vibe.
    expect(screen.getByRole('radio', { name: '0, neither' })).toBeInTheDocument()
  })

  it('marks only the committed value as checked', () => {
    setup(BIPOLAR, 0)
    expect(screen.getByRole('radio', { name: '0, neither' })).toBeChecked()
    expect(screen.getByRole('radio', { name: '1, strongly positive' })).not.toBeChecked()
  })

  it('🔴 shows a ZERO rating as checked — it is a rating, not an absence', () => {
    setup(BIPOLAR, 0)
    const checked = screen.getAllByRole('radio').filter(r => r.getAttribute('aria-checked') === 'true')
    expect(checked).toHaveLength(1)
  })

  it('names the skip so an honest way out is discoverable', () => {
    setup()
    expect(screen.getByText(/leave unrated/i)).toBeInTheDocument()
  })
})

describe('MagnitudeStrip — its hidden status line stays inside it (#1955)', () => {
  it('the strip is the containing block for the absolutely positioned live region', () => {
    // Without a positioned ancestor the `sr-only` line was placed against the
    // PAGE: in a scrolled column it lay below the window and lengthened the
    // document — a second scrollbar (66 px, measured at 1280×720). #878's rule.
    setup()
    const strip = screen.getByTestId('magnitude-strip')
    expect(strip.className.split(/\s+/)).toContain('relative')
    const live = strip.querySelector('.sr-only[aria-live="polite"]')
    expect(live, 'the live region moved — re-point this case').not.toBeNull()
    expect(live!.closest('.relative')).toBe(strip)
  })
})

describe('MagnitudeStrip — keyboard', () => {
  it('commits a value in ONE keypress via its digit', async () => {
    // The reason variant A is viable at 264 applications.
    const { onCommit } = setup(ZERO_TEN)
    press('7')
    expect(onCommit).toHaveBeenCalledWith(7)
  })

  it('maps a digit to the VALUE, never the tick index', async () => {
    // On 0–10, index 8 is value 7. A coder typing "7" means seven.
    const { onCommit } = setup(ZERO_TEN)
    press('0')
    expect(onCommit).toHaveBeenCalledWith(0)
  })

  it('ignores a digit that is not a value on this scale', async () => {
    const { onCommit } = setup(BIPOLAR) // values are −1, −0.5, 0, 0.5, 1
    press('7')
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('moves the cursor with arrows WITHOUT committing', async () => {
    // Arrowing is browsing. Committing on every arrow would fire a request per
    // keystroke and make a scan through the scale look like ten ratings.
    const { onCommit } = setup()
    press('ArrowRight'); press('ArrowRight')
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('commits the cursor on Enter', async () => {
    const { onCommit } = setup(BIPOLAR, null)
    // Unrated opens at the midpoint (index 2 = value 0); one right is 0.5.
    press('ArrowRight'); press('Enter')
    expect(onCommit).toHaveBeenCalledWith(0.5)
  })

  it('🔴 Escape skips AND marks the event, so the workbench does not also act', async () => {
    // `useCodeChordShortcuts` listens on `window` and stands down on
    // `e.defaultPrevented`. Its input guard ALSO has a carve-out that calls
    // `onEscapeFallback()` for Escape inside a field — so an un-prevented press
    // would leave the rating unset AND dismiss a side panel: two layers for one
    // keystroke. Asserting `defaultPrevented` is asserting that stand-down.
    const { onSkip, onCommit } = setup()

    let seenAtWindow: KeyboardEvent | null = null
    const spy = (e: KeyboardEvent) => { if (e.key === 'Escape') seenAtWindow = e }
    window.addEventListener('keydown', spy)
    try {
      press('Escape')
    } finally {
      window.removeEventListener('keydown', spy)
    }

    expect(onSkip).toHaveBeenCalledTimes(1)
    expect(onCommit).not.toHaveBeenCalled()
    // stopPropagation means the window listener should not see it at all; if a
    // future change drops that, defaultPrevented must still be true.
    if (seenAtWindow) expect((seenAtWindow as KeyboardEvent).defaultPrevented).toBe(true)
  })

  it('Home and End reach the ends of the scale', async () => {
    const { onCommit } = setup()
    press('End'); press('Enter')
    expect(onCommit).toHaveBeenCalledWith(1)
  })
})

describe('MagnitudeStrip — a scale too fine to tick', () => {
  it('renders a number input instead of 101 targets', () => {
    // 0–100 by 1 is unhittable at 640×360, so the control changes shape rather
    // than shipping a row nobody can use.
    setup({ min: 0, max: 100, step: 1, anchors: [] })
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument()
    expect(screen.getByRole('spinbutton')).toHaveAccessibleName(
      'Rate District support, 0–100',
    )
  })

  it('Escape still skips from the input', async () => {
    const { onSkip } = setup({ min: 0, max: 100, step: 1, anchors: [] })
    press('Escape')
    expect(onSkip).toHaveBeenCalledTimes(1)
  })

  it('refuses an out-of-range entry on Enter', async () => {
    const { onCommit } = setup({ min: 0, max: 100, step: 1, anchors: [] })
    const input = screen.getByRole('spinbutton') as HTMLInputElement
    fireEvent.change(input, { target: { value: '999' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onCommit).not.toHaveBeenCalled()
  })

  // #2167 — `Number('')` is 0, and 0 is in range. 200 was the only wrong entry ever tried here.
  it('🔴 Enter in an EMPTY box saves nothing and says what to enter', () => {
    const { onCommit } = setup({ min: 0, max: 100, step: 1, anchors: [] })
    press('Enter')
    expect(onCommit).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a value between 0 and 100.')
  })

  it('🔴 emptying a rating of 40 and pressing Enter does not make it 0, nor do spaces', () => {
    const { onCommit } = setup({ min: 0, max: 100, step: 1, anchors: [] }, 40)
    for (const value of ['', '  ']) {
      fireEvent.change(screen.getByRole('spinbutton'), { target: { value } })
      press('Enter')
    }
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('a 0 that was TYPED is a rating', () => {
    const { onCommit } = setup({ min: 0, max: 100, step: 1, anchors: [] })
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '0' } })
    press('Enter')
    expect(onCommit).toHaveBeenCalledWith(0)
  })
})

/**
 * #2168 — *10* is two keys. The 1 was saved as it was pressed, and the 0 went to whatever had the
 * keyboard next: a rating of 0 on a passage nobody had read. A digit that begins a longer number on
 * THIS scale waits; every other one still saves in one press.
 */
describe('MagnitudeStrip — a number of two digits (#2168)', () => {
  const says = () => screen.queryByTestId('magnitude-waiting')?.textContent ?? null
  const scale = (min: number, max: number, step = 1): MagnitudeScale => ({ min, max, step, anchors: [] })

  it('🔴 1 then 0 is ONE rating of 10, and the 1 alone saves nothing', () => {
    const { onCommit } = setup(ZERO_TEN)
    press('1')
    expect(onCommit).not.toHaveBeenCalled()
    expect(says()).toBe('Press Enter for 1, or go on typing for 10.')
    press('0')
    expect(onCommit.mock.calls).toEqual([[10]])
    expect(says()).toBeNull()
  })

  it('1 then Enter is 1, and Space does what Enter does', () => {
    for (const key of ['Enter', ' ']) {
      const { onCommit } = setup(ZERO_TEN)
      press('1')
      press(key)
      expect(onCommit.mock.calls).toEqual([[1]])
      expect(says()).toBeNull()
      cleanup()
    }
  })

  it('every other digit of 0–10 still saves in one press', () => {
    const { onCommit } = setup(ZERO_TEN)
    for (const key of '023456789') press(key)
    expect(onCommit.mock.calls.flat()).toEqual([0, 2, 3, 4, 5, 6, 7, 8, 9])
  })

  it('🔴 a digit that cannot follow is refused with its reason: it is neither 5 here nor on the next one', () => {
    const { onCommit } = setup(ZERO_TEN)
    press('1')
    press('5')
    expect(onCommit).not.toHaveBeenCalled()
    expect(says()).toBe('15 is not on this scale. Press Enter for 1, or go on typing for 10.')
    press('0')
    expect(onCommit.mock.calls).toEqual([[10]])
  })

  it('an arrow, a click, Home and Esc each end the wait, and the 1 is forgotten', () => {
    const { onCommit, onSkip } = setup(ZERO_TEN)
    press('1')
    press('ArrowRight')
    expect(says()).toBeNull()
    expect(screen.getByRole('radiogroup')).toHaveAttribute('aria-activedescendant', screen.getByRole('radio', { name: '2' }).id)
    press('0')
    press('1')
    fireEvent.click(screen.getByRole('radio', { name: '4' }))
    expect(says()).toBeNull()
    press('1')
    press('Home')
    expect(says()).toBeNull()
    expect(onCommit.mock.calls).toEqual([[0], [4]])
    press('1')
    press('Escape')
    expect(onSkip).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenCalledTimes(2)
  })

  it('Backspace takes the 1 back: the cursor is where it began', () => {
    const { onCommit } = setup(ZERO_TEN)
    const group = screen.getByRole('radiogroup')
    const began = group.getAttribute('aria-activedescendant')
    press('1')
    expect(group).not.toHaveAttribute('aria-activedescendant', began)
    press('Backspace')
    expect(says()).toBeNull()
    expect(group).toHaveAttribute('aria-activedescendant', began)
    press('0')
    expect(onCommit.mock.calls).toEqual([[0]])
  })

  // 🔴 #2226 — six times on five pages, in both browsers: the 7 was refused, never held, and Backspace took the 1.
  it('🔴 after a refused digit Backspace takes back the refusal alone: 1, 7, Backspace, 0 is 10', () => {
    const { onCommit } = setup(ZERO_TEN, 3)
    press('1')
    press('7')
    expect(says()).toMatch(/^17 is not on this scale/)
    press('Backspace')
    expect(says()).toBe('Press Enter for 1, or go on typing for 10.')
    press('0')
    expect(onCommit.mock.calls).toEqual([[10]])
  })

  it('…a second Backspace takes the 1, and a digit then rates by itself', () => {
    const { onCommit } = setup(ZERO_TEN)
    for (const key of ['1', '7', 'Backspace', 'Backspace']) press(key)
    expect(says()).toBeNull()
    press('0')
    expect(onCommit.mock.calls).toEqual([[0]])
  })

  it('what Enter refused IS held (the 1 of 10 by tens), so there the first Backspace takes it', () => {
    setup(scale(0, 100, 10))
    press('1')
    press('Enter')
    expect(says()).toMatch(/^1 is not on this scale/)
    press('Backspace')
    expect(says()).toBeNull()
  })

  it('a key HELD down is typed once: 1 does not become 11, nor 7 a second rating', () => {
    const { onCommit } = setup(scale(0, 20))
    pressReturning('1')
    pressReturning('1', { repeat: true })
    expect(onCommit).not.toHaveBeenCalled()
    pressReturning('Backspace')
    pressReturning('7')
    expect(pressReturning('7', { repeat: true }).defaultPrevented).toBe(true)
    expect(onCommit.mock.calls).toEqual([[7]])
  })

  it('to 20, 1 and 2 both begin longer numbers', () => {
    const { onCommit } = setup(scale(0, 20))
    press('1')
    expect(says()).toBe('Press Enter for 1, or go on typing for 10 to 19.')
    press('7')
    press('2')
    expect(says()).toBe('Press Enter for 2, or go on typing for 20.')
    press('0')
    expect(onCommit.mock.calls).toEqual([[17], [20]])
  })

  it('🔴 by tens: 5 then 0 is 50 (it saved 0), and Enter after a 1 that is no point saves NOTHING', () => {
    const { onCommit } = setup(scale(0, 100, 10))
    press('1')
    expect(says()).toBe('Go on typing for 10 or 100.')
    expect(screen.getByRole('radiogroup')).not.toHaveAttribute('aria-activedescendant')
    press('Enter')
    expect(onCommit).not.toHaveBeenCalled()
    expect(says()).toBe('1 is not on this scale. Go on typing for 10 or 100.')
    press('0')
    expect(says()).toBe('Press Enter for 10, or go on typing for 100.')
    press('0')
    press('5')
    press('0')
    expect(onCommit.mock.calls).toEqual([[100], [50]])
  })

  it('🔴 −1 typed with its minus is −1 (it saved +1)', () => {
    const { onCommit } = setup(scale(-2, 2))
    press('-')
    expect(says()).toBe('Go on typing for −2 or −1.')
    press('Enter')
    expect(onCommit).not.toHaveBeenCalled()
    press('5')
    expect(says()).toBe('−5 is not on this scale. Go on typing for −2 or −1.')
    press('1')
    press('1')
    expect(onCommit.mock.calls).toEqual([[-1], [1]])
  })

  it('a scale by halves keeps its one press, and a minus means nothing where no point is below zero', () => {
    const { onCommit } = setup(scale(0, 5, 0.5))
    press('-')
    expect(says()).toBeNull()
    for (const key of '0125') press(key)
    expect(onCommit.mock.calls.flat()).toEqual([0, 1, 2, 5])
  })

  it('the sweep has no cursor: a 1 waits there too, and Backspace leaves none again', () => {
    const { onCommit } = setupNoPreselect(ZERO_TEN)
    press('1')
    expect(onCommit).not.toHaveBeenCalled()
    press('Backspace')
    press('Enter')
    expect(onCommit).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('Choose a value first')
  })

  it('the sentence stands in the anchors’ line, is no error, and is spoken by the line that was there', () => {
    setup({ ...ZERO_TEN, anchors: [{ value: 0, label: 'none' }, { value: 10, label: 'complete' }] }, 7)
    const live = screen.getByTestId('magnitude-strip').querySelector('[aria-live="polite"]')
    press('1')
    expect(screen.queryByTestId('magnitude-anchors')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(live).toHaveTextContent('Press Enter for 1, or go on typing for 10.')
    press('Backspace')
    expect(screen.getByTestId('magnitude-anchors')).toBeInTheDocument()
    expect(live).toHaveTextContent('7 out of 10')
  })
})

// ── #870 — the keys the strip CLAIMS, the cursor it ANNOUNCES, the hint it GIVES ──

/**
 * Dispatch on the focused element and hand the event back, so `defaultPrevented`
 * — the signal the window-level chord layer stands down on — is assertable.
 */
function pressReturning(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const target = document.activeElement
  expect(target).not.toBe(document.body)
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  // A hand-built dispatch is outside testing-library's `act`, so the state
  // update it causes would not be flushed before the next assertion.
  act(() => { (target as Element).dispatchEvent(e) })
  return e
}

describe('MagnitudeStrip — every printable key is claimed (#870 a)', () => {
  it('marks a digit that is NOT a value on this scale as handled, and commits nothing', () => {
    // On −1…+1 the digit 7 is no tick. Unclaimed, it reached the window handler
    // with the segment still selected and ARMED CHORD 7 — the next digit then
    // applied a code from category 7 from inside the rating control.
    const { onCommit } = setup(BIPOLAR)
    const e = pressReturning('7')
    expect(e.defaultPrevented).toBe(true)
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('marks a letter verb as handled', () => {
    // `n` opened a note, `c` a code dialog, `s` toggled a quote — all from a
    // keystroke aimed at the rating.
    setup(BIPOLAR)
    for (const key of ['n', 'c', 's', 'j']) {
      expect(pressReturning(key).defaultPrevented, key).toBe(true)
    }
  })

  it('leaves a modifier chord alone — Ctrl+Z is still undo while a rating is pending', () => {
    setup(BIPOLAR)
    expect(pressReturning('z', { ctrlKey: true }).defaultPrevented).toBe(false)
    expect(pressReturning('z', { metaKey: true }).defaultPrevented).toBe(false)
  })

  it('still commits a matched digit in one press (the claim did not break the fast path)', () => {
    const { onCommit } = setup(ZERO_TEN)
    const e = pressReturning('7')
    expect(e.defaultPrevented).toBe(true)
    expect(onCommit).toHaveBeenCalledWith(7)
  })
})

describe('MagnitudeStrip — the cursor is announced (#870 b)', () => {
  it('aria-activedescendant on the group follows the arrow cursor', () => {
    setup(BIPOLAR)
    const group = screen.getByRole('radiogroup')
    // Unrated → the cursor opens in the middle of five ticks: 0, "neither".
    const at = () => document.getElementById(group.getAttribute('aria-activedescendant') ?? '')
    expect(at()).toHaveAccessibleName('0, neither')
    expect(at()).toHaveAttribute('role', 'radio')

    pressReturning('ArrowRight')
    expect(at()).toHaveAccessibleName('0.5')
    pressReturning('End')
    expect(at()).toHaveAccessibleName('1, strongly positive')
    // The cursor moved; nothing was committed and nothing is checked.
    expect(screen.queryByRole('radio', { checked: true })).not.toBeInTheDocument()
  })

  it('does NOT declare setsize/posinset — the DOM holds the whole set (#758/#772)', () => {
    setup(ZERO_TEN)
    for (const tick of screen.getAllByRole('radio')) {
      expect(tick).not.toHaveAttribute('aria-setsize')
      expect(tick).not.toHaveAttribute('aria-posinset')
    }
  })
})

describe('MagnitudeStrip — the number input says why Enter did nothing', () => {
  it('an out-of-range Enter shows the range and marks the field invalid; typing clears it', () => {
    const { onCommit } = setup({ min: 0, max: 100, step: 1, anchors: [] })
    const input = screen.getByRole('spinbutton')
    fireEvent.change(input, { target: { value: '200' } })
    pressReturning('Enter')
    expect(onCommit).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a value between 0 and 100.')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAccessibleDescription('Enter a value between 0 and 100.')

    fireEvent.change(input, { target: { value: '20' } })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(input).not.toHaveAttribute('aria-invalid')
  })
})

/**
 * 🔴 The sweep's mode (#35 variant B). Variant A parks the cursor mid-scale so
 * one keypress finishes the judgement the coder has just started; a SWEEP over
 * many unrated applications turns that same keypress into a way to stamp the
 * midpoint on everything, which is the default-stamping mistake this feature
 * exists to avoid.
 *
 * ⚠️ Every test here has a VARIANT-A twin above or beside it. The default must
 * not move: the pair is what proves the new mode is a mode rather than a
 * change of behaviour.
 */
function setupNoPreselect(scale: MagnitudeScale = BIPOLAR, value: number | null = null) {
  const onCommit = vi.fn()
  const onSkip = vi.fn()
  render(
    <MagnitudeStrip
      codeName="District support"
      scale={scale}
      value={value}
      onCommit={onCommit}
      onSkip={onSkip}
      preselectMidpoint={false}
    />,
  )
  return { onCommit, onSkip }
}

describe('MagnitudeStrip — the sweep starts with no cursor (#35 variant B)', () => {
  it('🔴 Enter commits NOTHING when nothing has been chosen', () => {
    const { onCommit } = setupNoPreselect()
    press('Enter')
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('🔴 and the DEFAULT still commits the midpoint — variant A is unchanged', () => {
    const { onCommit } = setup()
    press('Enter')
    expect(onCommit).toHaveBeenCalledWith(0)
  })

  it('says why Enter did nothing, rather than refusing in silence', () => {
    setupNoPreselect()
    press('Enter')
    expect(screen.getByRole('alert')).toHaveTextContent(/choose a value first/i)
    expect(screen.getByRole('alert')).toHaveTextContent(/Esc/)
  })

  it('declares NO active descendant while there is no cursor', () => {
    setupNoPreselect()
    // A dangling `aria-activedescendant` claims an active item a reader cannot
    // resolve, which is worse than claiming none.
    expect(screen.getByRole('radiogroup')).not.toHaveAttribute('aria-activedescendant')
  })

  it('the first forward arrow lands on the FIRST tick, and then Enter commits it', () => {
    const { onCommit } = setupNoPreselect()
    press('ArrowRight')
    expect(screen.getByRole('radiogroup')).toHaveAttribute('aria-activedescendant')
    press('Enter')
    expect(onCommit).toHaveBeenCalledWith(-1)
  })

  it('🔴 the first BACKWARD arrow lands on the LAST tick, not on the minimum', () => {
    // A clamp to zero would silently select the scale's floor — a rating
    // nobody chose, which is the exact failure this mode prevents.
    const { onCommit } = setupNoPreselect()
    press('ArrowLeft')
    press('Enter')
    expect(onCommit).toHaveBeenCalledWith(1)
  })

  it('a digit still commits in one press — the fast path is untouched', () => {
    const { onCommit } = setupNoPreselect(ZERO_TEN)
    press('7')
    expect(onCommit).toHaveBeenCalledWith(7)
  })

  it('moving the cursor clears the hint it no longer describes', () => {
    setupNoPreselect()
    press('Enter')
    expect(screen.queryByRole('alert')).toBeInTheDocument()
    press('ArrowRight')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('Escape still skips — the honest way out does not depend on the mode', () => {
    const { onSkip, onCommit } = setupNoPreselect()
    press('Escape')
    expect(onSkip).toHaveBeenCalled()
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('an EXISTING rating still takes the cursor, so re-rating starts where it is', () => {
    // Nothing can be stamped accidentally here: the value is already there,
    // and Enter re-commits what the coder already chose.
    const { onCommit } = setupNoPreselect(BIPOLAR, 0.5)
    expect(screen.getByRole('radiogroup')).toHaveAttribute('aria-activedescendant')
    press('Enter')
    expect(onCommit).toHaveBeenCalledWith(0.5)
  })

  it('🔴 a rating of ZERO takes the cursor too — zero is a rating, not an absence', () => {
    const { onCommit } = setupNoPreselect(BIPOLAR, 0)
    press('Enter')
    expect(onCommit).toHaveBeenCalledWith(0)
  })
})

/**
 * #1113 — the anchor line printed the two END labels only. BIPOLAR above has
 * always declared a middle anchor ("neither"), and nothing asserted it was on
 * screen: it reached the tick's accessible name and no sighted coder.
 */
describe('MagnitudeStrip — every anchor is on screen (#1113)', () => {
  const line = () => screen.getByTestId('magnitude-anchors')

  it('shows the middle anchor beside the two ends, in order, each with its full text as a title', () => {
    setup(BIPOLAR)
    const labels = [...line().querySelectorAll('span')]
    expect(labels.map(s => s.textContent)).toEqual([
      '−1 · strongly negative', '0 · neither', '1 · strongly positive',
    ])
    for (const s of labels) expect(s).toHaveAttribute('title', s.textContent)
    // The middle label sits under the middle of five equal ticks.
    const mid = labels[1] as HTMLElement
    expect(parseFloat(mid.style.left) + parseFloat(mid.style.width) / 2).toBeCloseTo(50)
  })

  it('the number-input arm (a scale too dense to tick) shows its anchors too', () => {
    setup({ min: 0, max: 100, step: 1, anchors: [{ value: 0, label: 'none' }, { value: 50, label: 'half' }, { value: 100, label: 'all' }] })
    expect(screen.getByRole('spinbutton')).toBeInTheDocument()
    expect([...line().querySelectorAll('span')].map(s => s.textContent)).toEqual(['0 · none', '50 · half', '100 · all'])
  })

  it('a scale with no anchors renders no anchor line at all', () => {
    setup(ZERO_TEN)
    expect(screen.queryByTestId('magnitude-anchors')).toBeNull()
  })
})

/**
 * #1112's other half: a rating given before the step changed can fall BETWEEN
 * the points (3 on a step-2 scale). No tick is selected then, and the strip
 * read as unrated — the header now says what is stored.
 */
describe('MagnitudeStrip — a rating between the points is named, not hidden (#1112)', () => {
  it('says the stored rating when it is not one of the ticks', () => {
    setup({ min: 0, max: 10, step: 2, anchors: [] }, 3)
    expect(screen.getByText(/rated 3, not a point on this scale/)).toBeInTheDocument()
    for (const tick of screen.getAllByRole('radio')) expect(tick).toHaveAttribute('aria-checked', 'false')
  })

  it('says nothing extra for a rating ON a tick, or for an unrated application', () => {
    setup({ min: 0, max: 10, step: 2, anchors: [] }, 4)
    expect(screen.queryByText(/not a point on this scale/)).toBeNull()
    cleanup()
    setup({ min: 0, max: 10, step: 2, anchors: [] }, null)
    expect(screen.queryByText(/not a point on this scale/)).toBeNull()
    expect(screen.getByText(/how much\?/)).toBeInTheDocument()
  })

  it('a rating of ZERO between the points is still a rating (the falsy-zero rule)', () => {
    setup({ min: -1, max: 1, step: 2, anchors: [] }, 0)
    expect(screen.getByText(/rated 0, not a point on this scale/)).toBeInTheDocument()
  })
})

/**
 * #2113 — Esc writes nothing, so over a stored rating it KEEPS one. The strip said *Esc leave unrated* there, on
 * all five pages that draw it.
 */
describe('MagnitudeStrip — what Esc does is said of what is stored (#2113)', () => {
  const esc = () => screen.getByText('Esc').parentElement!.textContent

  it('over nothing it leaves unrated; over a rating — ZERO too — it keeps it', () => {
    setup()
    expect(esc()).toMatch(/Esc leave unrated$/)
    cleanup()
    setup(BIPOLAR, 0)
    expect(esc()).toMatch(/Esc keep 0$/)
    cleanup()
    setup(BIPOLAR, -0.5)
    expect(esc()).toMatch(/Esc keep −0\.5$/)
  })

  it('a rating between the points is kept by its number, and Enter with no point chosen says so', () => {
    render(<MagnitudeStrip codeName="A" scale={{ min: 0, max: 10, step: 2, anchors: [] }} value={3} onCommit={vi.fn()}
      onSkip={vi.fn()} preselectMidpoint={false} />)
    expect(esc()).toMatch(/Esc keep 3$/)
    press('Enter')
    expect(screen.getByRole('alert')).toHaveTextContent('Choose a value first, or press Esc to keep 3.')
  })

  it('a group holding two numbers has no one value: the page says what Esc keeps, and what it is rated', () => {
    render(<MagnitudeStrip codeName="A" scale={BIPOLAR} value={null} escKeeps="−1 and 1" onCommit={vi.fn()} onSkip={vi.fn()} />)
    expect(esc()).toMatch(/Esc keep −1 and 1$/)
    expect(document.querySelector('[aria-live="polite"]')).toHaveTextContent('rated −1 and 1')
  })
})

/**
 * #2221 — the passage the scale is for, while it is not the one selected. In the header's one line (the height
 * is budgeted), and a DESCRIPTION of the scale: its name must not change under a coder who is answering (#770).
 */
describe('MagnitudeStrip — which passage it is for (#2221)', () => {
  const strip = (passage: string | undefined, s = ZERO_TEN, value: number | null = null) => (
    <MagnitudeStrip codeName="Ten" scale={s} value={value} onCommit={vi.fn()} onSkip={vi.fn()} passage={passage} />)
  const header = () => screen.getByText('Ten').parentElement!.textContent

  it('says it in place of the question, describes the scale with it, and leaves the name and the cursor alone', () => {
    const { rerender } = render(strip(undefined))
    const group = screen.getByRole('radiogroup')
    press('ArrowRight')
    const [name, at] = [group.getAttribute('aria-label'), group.getAttribute('aria-activedescendant')]
    expect(header()).toBe('Ten — how much?')
    expect(group).not.toHaveAttribute('aria-describedby')

    rerender(strip('Ana: “Turn 1 of the talk”'))   // the recording moves on
    expect(header()).toBe('Ten — for Ana: “Turn 1 of the talk”')
    expect(screen.getByRole('radiogroup')).toBe(group)
    expect(group).toHaveAccessibleDescription('Ana: “Turn 1 of the talk”')
    expect(group.getAttribute('aria-label')).toBe(name)
    expect(group.getAttribute('aria-activedescendant')).toBe(at)
    expect(group).toHaveFocus()
  })

  it('beside a rating that is no point of the scale it says both', () => {
    render(strip('“A paragraph”', { min: 0, max: 10, step: 2, anchors: [] }, 3))
    expect(header()).toBe('Ten — rated 3, not a point on this scale — for “A paragraph”')
  })

  it('the box of a fine scale is described by it too, together with its own refusal', () => {
    render(strip('R0002: “…”', { min: 0, max: 100, step: 1, anchors: [] }))
    const box = screen.getByRole('spinbutton')
    expect(box).toHaveAccessibleDescription('R0002: “…”')
    fireEvent.change(box, { target: { value: '900' } })
    press('Enter')
    expect(box).toHaveAccessibleDescription('R0002: “…” Enter a value between 0 and 100.')
  })

  it('#2270 — words already on the page describe both kinds of scale, and the header prints none of them', () => {
    const page = (s: MagnitudeScale) => (
      <>
        <blockquote id="words">All they said.</blockquote>
        <MagnitudeStrip codeName="Ten" scale={s} value={null} onCommit={vi.fn()} onSkip={vi.fn()} passageElementId="words" />
      </>)
    render(page(ZERO_TEN))
    expect(screen.getByRole('radiogroup')).toHaveAccessibleDescription('All they said.')
    expect(header()).toBe('Ten — how much?')
    cleanup()

    render(page({ min: 0, max: 100, step: 1, anchors: [] }))
    const box = screen.getByRole('spinbutton')
    fireEvent.change(box, { target: { value: '900' } })
    press('Enter')
    expect(box).toHaveAccessibleDescription('All they said. Enter a value between 0 and 100.')
  })
})

/** #1949 — a page where the researcher may be typing elsewhere is asked, as the strip mounts. */
describe('MagnitudeStrip — a page can keep the keyboard', () => {
  it.each([[true, true], [false, false]])('asked, and answered %s', (answer, takes) => {
    render(<MagnitudeStrip codeName="A" scale={BIPOLAR} value={null} onCommit={vi.fn()} onSkip={vi.fn()} autoFocus={() => answer} />)
    expect(document.activeElement === screen.getByRole('radiogroup')).toBe(takes)
  })
})

/**
 * #1940 — the digit fast path is a BARE key, like the coding pages' own digits. A digit
 * with Ctrl, Cmd or Alt is the browser's or the app's (Ctrl+0 resets the zoom): it
 * committed a rating as well, in one press, from a key that was not aimed at the strip.
 */
describe('MagnitudeStrip — a digit with Ctrl, Cmd or Alt is not a rating (#1940)', () => {
  for (const [name, init] of [['Ctrl', { ctrlKey: true }], ['Cmd', { metaKey: true }], ['Alt', { altKey: true }]] as const) {
    it(`${name}+digit commits nothing and leaves the key alone`, () => {
      const { onCommit } = setup(ZERO_TEN)
      const e = pressReturning('7', init)
      expect(onCommit).not.toHaveBeenCalled()
      expect(e.defaultPrevented).toBe(false)
    })
  }

  it('POSITIVE CONTROL — the bare digit still commits in one press', () => {
    const { onCommit } = setup(ZERO_TEN)
    pressReturning('7')
    expect(onCommit).toHaveBeenCalledWith(7)
  })
})
