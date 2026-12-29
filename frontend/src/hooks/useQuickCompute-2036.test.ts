/**
 * #2036 — the charts' answer says whether they read a participant table marked out of date, and
 * the hook keeps the LATEST answer's word: a later answer that does not say so takes it back, and
 * clearing the selection does too.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

const quickCompute = vi.hoisted(() => vi.fn())
vi.mock('../lib/api', () => ({ metricsApi: { quickCompute } }))

import { useQuickCompute } from './useQuickCompute'

const answer = (outOfDate?: boolean) => ({
  metrics: [], computed_count: 0, reused_count: 0,
  ...(outOfDate === undefined ? {} : { participant_table_out_of_date: outOfDate }),
})

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks() })

async function ask(result: { current: ReturnType<typeof useQuickCompute> }) {
  act(() => { result.current.compute({ columnIds: [10], domainIds: [], metricType: 'mean', groupingColumnId: 91 }) })
  await act(async () => { await vi.advanceTimersByTimeAsync(400) })
}

describe('#2036 — quick compute keeps the latest answer’s word', () => {
  it('false before any answer', () => {
    const { result } = renderHook(() => useQuickCompute(1))
    expect(result.current.participantTableOutOfDate).toBe(false)
  })

  it('true from an answer that says so; a later answer without it takes it back', async () => {
    quickCompute.mockResolvedValueOnce(answer(true)).mockResolvedValueOnce(answer())
    const { result } = renderHook(() => useQuickCompute(1))
    await ask(result)
    expect(result.current.participantTableOutOfDate).toBe(true)
    await ask(result)
    expect(result.current.participantTableOutOfDate).toBe(false)
  })

  it('clearing the selection takes it back', async () => {
    quickCompute.mockResolvedValueOnce(answer(true))
    const { result } = renderHook(() => useQuickCompute(1))
    await ask(result)
    expect(result.current.participantTableOutOfDate).toBe(true)
    act(() => { result.current.clear() })
    expect(result.current.participantTableOutOfDate).toBe(false)
  })
})
