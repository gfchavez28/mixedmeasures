/**
 * #2229 — the Audit Trail's *From* and *To*. The page's own tests are in `AuditTrailPage.test.tsx`; here the
 * address answers one write at a time, as a browser's can and a jsdom router's never does.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import DateBox from './DateBox'

afterEach(cleanup)

function mount(value = '') {
  const onDate = vi.fn()
  const box = (v: string) => <label>From:<DateBox value={v} onDate={onDate} /></label>
  const { rerender } = render(box(value))
  return {
    input: () => screen.getByLabelText('From:'),
    type: (v: string) => fireEvent.change(screen.getByLabelText('From:'), { target: { value: v } }),
    addressSays: (v: string) => rerender(box(v)),
    written: () => onDate.mock.calls.map(([date]) => date),
  }
}

describe('a date box and the address it writes', () => {
  it('an earlier write arriving late does not take the later date out of the box', () => {
    const box = mount()
    box.type('2026-12-25')
    box.type('2027-12-25')
    box.addressSays('2026-12-25')
    expect(box.input()).toHaveValue('2027-12-25')
    box.addressSays('2027-12-25')
    expect(box.input()).toHaveValue('2027-12-25')
    expect(box.written()).toEqual(['2026-12-25', '2027-12-25'])
  })

  it('what something else wrote is read into it, a date it once wrote itself included', () => {
    const box = mount()
    box.type('2026-12-25')
    box.addressSays('2026-12-25')
    box.addressSays('')
    expect(box.input()).toHaveValue('')
    box.addressSays('2026-12-25')
    expect(box.input()).toHaveValue('2026-12-25')
  })

  it('leaving it, or Enter, writes nothing that is written already', () => {
    const box = mount('2026-12-01')
    fireEvent.blur(box.input())
    fireEvent.keyDown(box.input(), { key: 'Enter' })
    box.type('2026-12-02')
    fireEvent.blur(box.input())
    expect(box.written()).toEqual(['2026-12-02'])
  })
})
