/**
 * #1776 — the app's REAL QueryClient: what a save with no `onError` of its own
 * says when it fails. Before, the default took no argument and said "Something
 * went wrong. Please try again." over every reason the engine gave (79 of 189
 * mutations, 2026-11-23d).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { MutationObserver } from '@tanstack/react-query'

const toastError = vi.fn()
vi.mock('sonner', () => ({ toast: { error: (...a: unknown[]) => toastError(...a) } }))

import { createAppQueryClient } from './query-client'
import { ApiError } from './api/client'
import { SAVE_FAILED_SENTENCE } from './api/error-utils'

beforeEach(() => { toastError.mockClear() })

async function failSave(err: unknown, own?: { onError: () => void }): Promise<void> {
  const observer = new MutationObserver(createAppQueryClient(), {
    mutationFn: () => Promise.reject(err),
    ...own,
  })
  await observer.mutate().catch(() => {})
}

describe('createAppQueryClient — the mutation default (#1776)', () => {
  it("a save the engine refused says the engine's sentence", async () => {
    await failSave(new ApiError(409, { detail: 'A code named "Joy" already exists.' }, { 'content-type': 'application/json' }))
    expect(toastError).toHaveBeenCalledWith('A code named "Joy" already exists.')
  })

  it('a crash says the fallback sentence, once', async () => {
    // A crash as `client.ts` builds it: the plain-text body was consumed by the JSON read.
    await failSave(new ApiError(500, {}, { 'content-type': 'text/plain; charset=utf-8' }))
    expect(toastError).toHaveBeenCalledTimes(1)
    expect(toastError).toHaveBeenCalledWith(SAVE_FAILED_SENTENCE)
  })

  it("a mutation's own onError REPLACES the default — the count of 79 rests on this", async () => {
    const own = vi.fn()
    await failSave(new ApiError(409, { detail: 'x' }, {}), { onError: own })
    expect(own).toHaveBeenCalledTimes(1)
    expect(toastError).not.toHaveBeenCalled()
  })
})
