/**
 * #1757 AQ-15 — a Group Aggregate is never SENT a grouping.
 *
 * The server refuses every grouping of one (`routers/metrics.py::_validate_grouping`).
 * Before, a deep link or switching to Group Aggregate with a Group by already set sent
 * it anyway: the refusal drew no chart, so the page's effect that clears a grouping it
 * cannot use (it waits for a chart type) never ran, and the panel showed the refusal's
 * wire wording until the researcher found the grouping themselves (driven 2026-11-24c
 * on the Ferncrest example). Harness: `useQuickCompute-1615.test.ts`'s.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

const quickCompute = vi.hoisted(() => vi.fn())
vi.mock('../lib/api', () => ({ metricsApi: { quickCompute } }))

import { useQuickCompute } from './useQuickCompute'

beforeEach(() => {
  vi.useFakeTimers()
  quickCompute.mockResolvedValue({ metrics: [], computed_count: 0, reused_count: 0 })
})
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks() })

async function send(metricType: string, groupingMode: 'column' | 'dataset') {
  const { result } = renderHook(() => useQuickCompute(1))
  act(() => {
    result.current.compute({
      columnIds: [], domainIds: [4], metricType,
      groupingColumnId: groupingMode === 'column' ? 7 : null,
      groupingColumnId2: groupingMode === 'column' ? 8 : null,
      groupingMode,
    })
  })
  await act(async () => { await vi.advanceTimersByTimeAsync(400) })
  expect(quickCompute).toHaveBeenCalledTimes(1)
  return quickCompute.mock.calls[0][1] as Record<string, unknown>
}

describe('#1757 AQ-15 — the request a Group Aggregate sends', () => {
  it('carries no grouping by a variable', async () => {
    const body = await send('domain_aggregate', 'column')
    expect(body.grouping_column_id).toBeNull()
    expect(body.grouping_column_id_2).toBeNull()
  })

  it('carries no grouping by dataset', async () => {
    expect((await send('domain_aggregate', 'dataset')).grouping_mode).toBeNull()
  })

  it('positive control: a Mean over the same variable group keeps its grouping', async () => {
    const body = await send('mean', 'column')
    expect(body.grouping_column_id).toBe(7)
    expect(body.grouping_column_id_2).toBe(8)
    expect(body.grouping_mode).toBe('column')
  })
})
