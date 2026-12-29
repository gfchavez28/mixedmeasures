/**
 * #2016 — typing inside a popover, a dialog or a menu still counts as activity.
 *
 * Every overlay now stops a bare key from leaving it (`lib/keyboard-scope.ts::keepKeyInOverlay`),
 * so a `window` listener in the bubble phase never hears it. The inactivity timer must, or
 * someone writing a long memo in a dialog is warned, then signed out, while typing. It listens in
 * the CAPTURE phase, which reaches `window` before anything can stop the key.
 */
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { toast } from 'sonner'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

vi.mock('sonner', () => ({ toast: vi.fn() }))
vi.mock('./api', async () => {
  const actual = await vi.importActual<typeof import('./api')>('./api')
  return {
    ...actual,
    setCsrfToken: vi.fn(),
    authApi: {
      ...actual.authApi,
      // A three-minute timeout warns after one minute without activity.
      getStatus: vi.fn(async () => ({ authenticated: true, user: { id: 1, username: 'Dana' }, inactivity_timeout_minutes: 3 })),
    },
  }
})

import { AuthProvider } from './auth-context'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { cleanup(); vi.useRealTimers(); vi.mocked(toast).mockReset() })

async function showMemoInPopover() {
  render(
    <AuthProvider>
      <Popover open>
        <PopoverTrigger>Open</PopoverTrigger>
        <PopoverContent aria-label="Memo"><textarea aria-label="Memo text" /></PopoverContent>
      </Popover>
    </AuthProvider>,
  )
  await act(async () => {})   // the status call resolves; the timer starts
  return screen.getByLabelText('Memo text')
}

describe('#2016 — the inactivity timer hears keys an overlay keeps', () => {
  it('typing in a popover for three minutes is activity: no warning', async () => {
    const memo = await showMemoInPopover()
    for (let s = 0; s < 180; s += 20) {
      fireEvent.keyDown(memo, { key: 'a' })
      await act(async () => { vi.advanceTimersByTime(20_000) })
    }
    expect(toast).not.toHaveBeenCalled()
  })

  it('POSITIVE CONTROL — with no activity the warning comes', async () => {
    await showMemoInPopover()
    await act(async () => { vi.advanceTimersByTime(90_000) })
    expect(toast).toHaveBeenCalledWith('Your session will expire due to inactivity.', expect.anything())
  })
})
