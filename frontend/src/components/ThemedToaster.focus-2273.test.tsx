/**
 * #2273 — where the keyboard is once a message has gone with the pressed button in it.
 *
 * The REAL message library: what is under test is what it does, and does not, hear.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { toast } from 'sonner'

vi.mock('@/lib/theme-context', () => ({ useTheme: () => ({ isDark: false }) }))
import { ThemedToaster } from './ThemedToaster'

const rest = (ms: number) => act(() => new Promise<void>(resolve => { setTimeout(resolve, ms) }))
/** Longer than sonner takes to remove a message (200 ms). */
const GONE = 350

beforeEach(() => {
  render(
    <>
      <main id="main-content" tabIndex={-1}>
        <div><button>Archive</button><button>Next in line</button></div>
        <input aria-label="Search" />
      </main>
      <ThemedToaster />
    </>,
  )
})
afterEach(async () => { act(() => { toast.dismiss() }); await rest(GONE); cleanup() })

const archive = () => screen.queryByRole('button', { name: 'Archive' })!
const messages = () => document.querySelectorAll('[data-sonner-toast]').length
/** Two messages, one of them with *Undo*; the keyboard goes from `from` to it, and presses it. */
async function undo(from: HTMLElement | null, onUndo = () => {}) {
  act(() => {
    toast('Quotes copied', { duration: 900 })
    toast('Memo archived', { duration: 60_000, action: { label: 'Undo', onClick: onUndo } })
  })
  await rest(50)
  act(() => from?.focus())
  const button = screen.getByRole('button', { name: 'Undo' })
  act(() => button.focus())
  fireEvent.click(button)
  await rest(GONE)
  expect(messages()).toBe(1)
}

describe('#2273 — a message that goes with its pressed button', () => {
  it('🔴 gives the keyboard back, though another message is still up', async () => {
    await undo(archive())
    expect(archive()).toHaveFocus()
  })

  it('🔴 …and does so once: the last message to go takes nothing from where the researcher is by then', async () => {
    await undo(archive())
    const search = screen.getByRole('textbox', { name: 'Search' })
    act(() => search.focus())
    await rest(1100)
    expect(messages()).toBe(0)
    expect(search).toHaveFocus()
  })

  it('what had it is gone: to what took its place', async () => {
    await undo(archive(), () => archive().remove())
    expect(screen.getByRole('button', { name: 'Next in line' })).toHaveFocus()
  })

  it('the act put it somewhere itself: left there', async () => {
    await undo(archive(), () => screen.getByRole('textbox', { name: 'Search' }).focus())
    expect(screen.getByRole('textbox', { name: 'Search' })).toHaveFocus()
  })

  it('nothing had it before: nothing takes it', async () => {
    await undo(null)
    expect(document.body).toHaveFocus()
  })

  it('CONTROL — the only message of all: sonner gives it back by itself', async () => {
    act(() => { toast('Memo archived', { duration: 60_000, action: { label: 'Undo', onClick: () => {} } }) })
    await rest(50)
    act(() => archive().focus())
    act(() => screen.getByRole('button', { name: 'Undo' }).focus())
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await rest(GONE)
    expect(messages()).toBe(0)
    expect(archive()).toHaveFocus()
  })
})
