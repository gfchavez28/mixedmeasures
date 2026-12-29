/**
 * #2036 — a result read from a participant table marked out of date says so, and offers the Data
 * view's own refresh: the same request, the same toast, and every result that reads the table
 * asked again.
 *
 * ⚠️ `fireEvent`, never `user-event` — it is not a dependency of this repo.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const api = vi.hoisted(() => ({ refresh: vi.fn() }))
const scope = vi.hoisted(() => ({ value: { coderScope: undefined as string | undefined, scopeReady: true } }))
const words = vi.hoisted(() => ({ toast: vi.fn((_report: unknown, _withholding: boolean) => 'Refreshed.') }))
vi.mock('@/lib/api', () => ({
  datasetsApi: { refreshParticipantsDataset: api.refresh },
  extractApiError: (_e: unknown, fallback: string) => fallback,
}))
vi.mock('@/hooks/useBlindScope', () => ({ useBlindScope: () => scope.value }))
vi.mock('@/lib/magnitude-rollup-basis', () => ({ refreshToastText: words.toast }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

import ParticipantTableOutOfDateNotice, {
  PARTICIPANT_TABLE_OUT_OF_DATE_SENTENCE, REFRESH_PARTICIPANT_TABLE,
} from './ParticipantTableOutOfDateNotice'

afterEach(() => {
  cleanup()
  api.refresh.mockReset()
  words.toast.mockClear()
  scope.value = { coderScope: undefined, scopeReady: true }
})

function mount(outOfDate: boolean | undefined, client = new QueryClient(), onRefreshed?: () => void) {
  render(
    <QueryClientProvider client={client}>
      <main id="main-content" tabIndex={-1}>
        <ParticipantTableOutOfDateNotice pid={3} outOfDate={outOfDate} onRefreshed={onRefreshed} />
      </main>
    </QueryClientProvider>,
  )
  return client
}

describe('#2036 — the participant table out-of-date line', () => {
  it('says it beside a result that says so, with the refresh', () => {
    mount(true)
    expect(screen.getByText(PARTICIPANT_TABLE_OUT_OF_DATE_SENTENCE)).toBeInTheDocument()
    expect(PARTICIPANT_TABLE_OUT_OF_DATE_SENTENCE).toMatch(/^Out of date: /)
    expect(screen.getByRole('button', { name: REFRESH_PARTICIPANT_TABLE })).toBeInTheDocument()
  })

  it.each([false, undefined])('is ABSENT when the result does not say so (%s): absence is no claim', (said) => {
    mount(said)
    expect(screen.queryByText(/Out of date/)).toBeNull()
    expect(screen.queryByRole('button', { name: REFRESH_PARTICIPANT_TABLE })).toBeNull()
  })

  it('refreshes, then asks again every result that reads the table, and nothing else', async () => {
    api.refresh.mockResolvedValue({})
    const onRefreshed = vi.fn()
    const client = new QueryClient()
    const readers = [
      ['group-comparison', 3, [1], [], 9, null],
      ['correlation-matrix', 3, [1, 2], [], 'pearson', 'holm', 'every-coder'],
      ['analysis-cross-tab', 3, '1', 9, 'every-coder'],
      ['qual-demographic-comparison', 3, 'column:9'],
      ['canvas-chart', 3, 5],
      ['dataset-data', 3, 12, 0, 'every-coder'],
    ]
    for (const key of [...readers, ['codes', 3]]) client.setQueryData(key, {})
    mount(true, client, onRefreshed)
    fireEvent.click(screen.getByRole('button', { name: REFRESH_PARTICIPANT_TABLE }))
    await waitFor(() => expect(onRefreshed).toHaveBeenCalledTimes(1))
    expect(api.refresh).toHaveBeenCalledWith(3, true)
    for (const key of readers) expect(client.getQueryState(key)?.isInvalidated).toBe(true)
    expect(client.getQueryState(['codes', 3])?.isInvalidated).toBe(false)
    expect(words.toast).toHaveBeenCalledWith({}, false)
  })

  it.each([
    ['blind', { coderScope: '7', scopeReady: true }],
    ['before blind mode settles', { coderScope: undefined, scopeReady: false }],
  ])('%s: colleagues’ progress is neither asked for nor said (fail closed)', async (_, blind) => {
    scope.value = blind
    api.refresh.mockResolvedValue({})
    mount(true)
    fireEvent.click(screen.getByRole('button', { name: REFRESH_PARTICIPANT_TABLE }))
    await waitFor(() => expect(words.toast).toHaveBeenCalled())
    expect(api.refresh).toHaveBeenCalledWith(3, false)
    expect(words.toast).toHaveBeenCalledWith({}, true)
  })

  it('busy: aria-disabled and refused, never `disabled` (focus stays, #959)', async () => {
    let resolve: (v: unknown) => void = () => {}
    api.refresh.mockReturnValue(new Promise(r => { resolve = r }))
    mount(true)
    fireEvent.click(screen.getByRole('button', { name: REFRESH_PARTICIPANT_TABLE }))
    const busy = await screen.findByRole('button', { name: 'Refreshing…' })
    expect(busy).toHaveAttribute('aria-disabled', 'true')
    expect(busy).not.toBeDisabled()
    fireEvent.click(busy)
    expect(api.refresh).toHaveBeenCalledTimes(1)
    resolve({})
  })
})
