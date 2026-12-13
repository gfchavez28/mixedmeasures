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
import { cleanup, fireEvent, render } from '@testing-library/react'
import { useRef } from 'react'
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
