/**
 * #1607 session E (D416) — the hook records what the page SHOWS, per person: a coder switch (a new
 * signed-in user) starts a fresh list, and switching back finds the first person's list.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useAuth } from '@/lib/auth-context'
import { resetTriedCacheForTests } from '@/lib/groupings-tried'
import { useGroupingsTried } from './useGroupingsTried'

vi.mock('@/lib/auth-context', () => ({ useAuth: vi.fn() }))
const as = (id: number | null) => vi.mocked(useAuth).mockReturnValue({ user: id == null ? null : { id } } as never)

beforeEach(() => {
  sessionStorage.clear()
  resetTriedCacheForTests()
  as(7)
})

type P = { token: string | null; name: string | null; vars?: string }
const mount = (initial: P) => renderHook(
  (p: P) => useGroupingsTried(1, 'comparisons', p.token, p.name, p.vars ?? ''),
  { initialProps: initial },
)

describe('useGroupingsTried', () => {
  it('records a grouping once it is shown, and each new one after it', () => {
    const { result, rerender } = mount({ token: null, name: null })
    expect(result.current.groupings).toEqual([])
    rerender({ token: '14', name: 'School', vars: 'column:1,column:2' })
    rerender({ token: '13', name: 'Returned', vars: 'column:1' })
    expect(result.current.groupings.map(g => g.name)).toEqual(['School', 'Returned'])
    expect(result.current.variables).toEqual(['column:1', 'column:2'])
  })

  it('nothing is recorded without a name (the variables still loading) or while not shown', () => {
    const { result, rerender } = mount({ token: '14', name: null })
    rerender({ token: null, name: 'School' })
    expect(result.current.groupings).toEqual([])
  })

  it('a coder switch starts a fresh list; switching back finds the first', () => {
    const { result, rerender } = mount({ token: '14', name: 'School' })
    expect(result.current.groupings).toHaveLength(1)
    as(8)
    rerender({ token: null, name: null })
    expect(result.current.groupings).toEqual([])
    as(7)
    rerender({ token: null, name: null })
    expect(result.current.groupings.map(g => g.name)).toEqual(['School'])
  })

  it('records nothing with nobody signed in', () => {
    as(null)
    const { result } = mount({ token: '14', name: 'School' })
    expect(result.current.groupings).toEqual([])
    expect(sessionStorage.length).toBe(0)
  })
})
