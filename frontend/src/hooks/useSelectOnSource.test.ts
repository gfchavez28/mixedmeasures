/**
 * #1800 — `useSelectOnSource` writes a selection only while the source the act
 * captured is the one open. The page wiring: `pages/undo-selects-on-source-1800.test.ts`
 * and the three page harnesses' #1800 blocks.
 */
import { describe, it, expect, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useSelectOnSource } from './useSelectOnSource'

describe('useSelectOnSource', () => {
  it('selects on the source the act was made on, and nothing once another is open', () => {
    const select = vi.fn()
    const { result, rerender } = renderHook(({ open }) => useSelectOnSource(open, select), {
      initialProps: { open: 5 },
    })
    const selectAsAct = result.current   // what an entry made on 5 holds
    selectAsAct(5, [51])
    expect(select).toHaveBeenCalledWith([51])

    rerender({ open: 6 })
    select.mockClear()
    selectAsAct(5, [52])                  // the replay lands on 6
    expect(select).not.toHaveBeenCalled()
    result.current(6, [61])               // an act made on 6 still selects
    expect(select).toHaveBeenCalledWith([61])
  })

  it('runs `alongside` only when it selects', () => {
    const select = vi.fn()
    const alongside = vi.fn()
    const { result, rerender } = renderHook(({ open }) => useSelectOnSource(open, select), {
      initialProps: { open: 5 },
    })
    result.current(5, [1], alongside)
    expect(alongside).toHaveBeenCalledTimes(1)
    rerender({ open: 6 })
    result.current(5, [1], alongside)
    expect(alongside).toHaveBeenCalledTimes(1)
  })
})
