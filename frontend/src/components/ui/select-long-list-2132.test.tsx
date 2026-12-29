/**
 * #2132 — a list longer than the window ran off its edge, and the wheel did not move it.
 *
 * jsdom lays nothing out, so this holds the two declarations that do it; what they do was driven in Chrome with
 * 46 entries, by wheel, End, Home and typing, at 1366×860 and 640×360.
 */
import { afterEach, expect, it } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './select'

afterEach(cleanup)

const open = (className?: string) => {
  render(
    <Select open value="a">
      <SelectTrigger aria-label="Pick"><SelectValue /></SelectTrigger>
      <SelectContent className={className}><SelectItem value="a">A</SelectItem></SelectContent>
    </Select>,
  )
  return screen.getByRole('listbox')
}

it('is no taller than the room there is, and scrolls', () => {
  const list = open()
  expect(list).toHaveClass('max-h-[var(--radix-select-content-available-height)]', 'overflow-y-auto')
  expect(list).not.toHaveClass('overflow-hidden')
})

it('lets a caller ask for less', () => {
  const list = open('max-h-60')
  expect(list).toHaveClass('max-h-60', 'overflow-y-auto')
  expect(list).not.toHaveClass('max-h-[var(--radix-select-content-available-height)]')
})
