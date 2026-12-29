/**
 * `useFocusTrap` stands down for a key something else already handled
 * (2026-12-11e, found driving #1946's slide-out door).
 *
 * Measured in Chrome: Escape in the rating-scale dialog opened from the Codebook
 * slide-out closed the dialog AND the slide-out, so the researcher lost their
 * place; the slide-out's own delete-category dialog did the same. A Radix
 * overlay answers Escape on `document` in the CAPTURE phase and marks the event
 * handled (`preventDefault`) before dismissing; this hook listened in the bubble
 * phase and closed its panel regardless — #1041's rule, which it predated.
 *
 * The positive control is load-bearing: a guard that passed by never closing
 * would pass the negative case.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef, useState } from 'react'
import { useFocusTrap } from './useFocusTrap'

afterEach(cleanup)

function Panel({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useFocusTrap(ref, onClose)
  return <div ref={ref}><button type="button">inside</button></div>
}

describe('useFocusTrap and an Escape another layer handled', () => {
  it('POSITIVE CONTROL: a plain Escape closes the panel', () => {
    const onClose = vi.fn()
    render(<Panel onClose={onClose} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('an Escape a capture-phase listener marked handled (Radix\'s dismiss) leaves the panel open', () => {
    const onClose = vi.fn()
    render(<Panel onClose={onClose} />)
    // Radix's `useEscapeKeydown`: document, capture phase, `preventDefault` then dismiss.
    const radixLike = (e: KeyboardEvent) => { if (e.key === 'Escape') e.preventDefault() }
    document.addEventListener('keydown', radixLike, { capture: true })
    try {
      fireEvent.keyDown(document, { key: 'Escape' })
    } finally {
      document.removeEventListener('keydown', radixLike, { capture: true })
    }
    expect(onClose).not.toHaveBeenCalled()
  })
})

/**
 * #2046 (2026-12-20): a parent that re-renders on every key must not re-run the trap.
 *
 * Measured in Chrome on the bundled example: *Quick jot* kept the first character typed and
 * focus went back to the top bar's *Jot a thought* button, so the rest of the thought was lost
 * — and with a turn selected, a digit typed next toggled a coding on the turn behind. The
 * scratchpad's draft lives in `ProjectLayout`, which passes an inline `onClose`, new on every
 * render; the hook's effect listed `onClose`, so each key re-ran it, and its cleanup returned
 * focus to the element saved when the trap opened. The fix is in the hook (every caller, no
 * `useCallback` to forget): `onClose` is read through a ref, and the trap runs once per open.
 */
describe('useFocusTrap and a parent that re-renders on every key (#2046)', () => {
  function Jot({ draft, onDraftChange, onClose }: {
    draft: string
    onDraftChange: (value: string) => void
    onClose: () => void
  }) {
    const ref = useRef<HTMLDivElement>(null)
    useFocusTrap(ref, onClose)
    return (
      <div ref={ref} role="dialog" aria-label="Quick jot">
        <textarea aria-label="Thought" value={draft} onChange={e => onDraftChange(e.target.value)} />
        <button type="button">Save</button>
      </div>
    )
  }

  // The draft is held ABOVE the trap and `onClose` is inline, as `ProjectLayout` does.
  function Host({ onClosed }: { onClosed: (draft: string) => void }) {
    const [open, setOpen] = useState(false)
    const [draft, setDraft] = useState('')
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>Jot a thought</button>
        {open && (
          <Jot
            draft={draft}
            onDraftChange={setDraft}
            onClose={() => { onClosed(draft); setOpen(false) }}
          />
        )}
      </>
    )
  }

  // Opened as the app opens it: the button has focus, then the text box takes it.
  function openJot(onClosed = vi.fn()) {
    render(<Host onClosed={onClosed} />)
    const opener = screen.getByRole('button', { name: 'Jot a thought' })
    opener.focus()
    fireEvent.click(opener)
    const box = screen.getByLabelText('Thought') as HTMLTextAreaElement
    box.focus()
    return { opener, box, onClosed }
  }

  // Types as a browser does: each key goes to whatever has focus when it is pressed.
  function type(text: string) {
    for (const ch of text) {
      const el = document.activeElement
      if (el instanceof HTMLTextAreaElement) fireEvent.change(el, { target: { value: el.value + ch } })
    }
  }

  it('every character typed stays in the box, and focus with it', () => {
    const { box } = openJot()
    type('abc')
    expect(box.value).toBe('abc')
    expect(document.activeElement).toBe(box)
  })

  it('Escape after typing calls the LATEST onClose, and focus returns to the opener (positive control)', () => {
    const { box, opener, onClosed } = openJot()
    type('abc')
    expect(document.activeElement).toBe(box)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClosed).toHaveBeenCalledTimes(1)
    expect(onClosed).toHaveBeenCalledWith('abc')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  // #2223 — a click on the panel's own words puts the keyboard on the PANEL (`tabIndex={-1}`), which stands before
  // its first control: Shift+Tab from there left the panel, and the next digit coded the passage behind it.
  it('🔴 Shift+Tab from the panel itself wraps to its last control', () => {
    openJot()
    const panel = screen.getByRole('dialog')
    panel.tabIndex = -1
    panel.focus()
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Save' }))
  })

  it('Tab still wraps inside the panel after the re-renders (positive control)', () => {
    const { box } = openJot()
    type('abc')
    screen.getByRole('button', { name: 'Save' }).focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(document.activeElement).toBe(box)
  })
})
