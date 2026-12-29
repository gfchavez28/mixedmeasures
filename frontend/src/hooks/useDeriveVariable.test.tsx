/** What is said once the new variable exists (#2125): the window's own words, never a loss that did not happen. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'

const api = vi.hoisted(() => ({ derivePlan: vi.fn(), deriveColumn: vi.fn() }))
vi.mock('@/lib/api', () => ({ recodeApi: api }))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('sonner', () => ({ toast }))

import { useDeriveVariable } from './useDeriveVariable'

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
)

async function derive(output_type: 'numeric' | 'categorical', unmapped_values: string[]) {
  api.derivePlan.mockResolvedValue({ output_type, unmapped_values, mapped: [['a', 'b']] })
  api.deriveColumn.mockResolvedValue({ created_column_id: 9, values_written: 120, unmapped_values })
  const { result } = renderHook(() => useDeriveVariable(1, 2), { wrapper })
  type Target = Parameters<typeof result.current.open>[0]
  await act(() => result.current.open({ columnId: 3, definition: { id: 4, name: 'Rule' } } as Target))
  act(() => result.current.dialogProps.onConfirm('New', false))
  await waitFor(() => expect(toast.success).toHaveBeenCalled())
  return toast.success.mock.calls[0][0]
}

beforeEach(() => vi.clearAllMocks())

describe('the message after a new variable', () => {
  it('🔴 #2125 — says nothing was lost to a category rule that names one group', async () => {
    expect(await derive('categorical', ['Adams', 'Baker'])).toBe('Variable created (120 values).')
  })

  it('still counts the responses a scale gave no number', async () => {
    expect(await derive('numeric', ['Adams', 'Baker']))
      .toBe('Variable created (120 values). 2 responses had no value under this rule.')
  })
})
