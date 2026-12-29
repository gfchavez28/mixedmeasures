/**
 * #2221 — an open rating scale closes when the RESEARCHER chooses another passage, and only then.
 *
 * Driven in Chrome on all four coding pages before the fix: the scale opened on row 1, row 2 clicked,
 * 3 pressed on the scale, and row 1 had the 3. And with a recording playing, a scale that closed on
 * EVERY change of the selection was gone at the next turn: the two cases below that must not close are
 * as load-bearing as the ones that must.
 */
import { act, renderHook } from '@testing-library/react'
import { useCallback, useState } from 'react'
import { describe, expect, it } from 'vitest'
import { useScaleClosesOnChoice } from './useScaleClosesOnChoice'

/** A page as the four hold it: its selection, its scale, and the two setters the hook hands back. */
function usePage(selectedAtFirst: number[], ratedAtFirst: number | null) {
  const [selected, setSelected] = useState(selectedAtFirst)
  const [rated, setRated] = useState(ratedAtFirst)
  const closeScale = useCallback(() => setRated(null), [])
  const { choose, follow } = useScaleClosesOnChoice({
    selectedIds: selected, setSelectedIds: setSelected, ratedId: rated, closeScale,
  })
  return { selected, rated, setSelected, setRated, choose, follow }
}
const page = (selected: number[], rated: number | null) => renderHook(() => usePage(selected, rated)).result

describe('#2221 — what closes an open scale', () => {
  it('another passage chosen', () => {
    const p = page([1], 1)
    act(() => p.current.choose([2]))
    expect(p.current).toMatchObject({ selected: [2], rated: null })
  })

  it('more passages chosen beside it, and none (Escape, a Ctrl-click on the only one)', () => {
    for (const ids of [[1, 2], []]) {
      const p = page([1], 1)
      act(() => p.current.choose(ids))
      expect(p.current.rated, JSON.stringify(ids)).toBeNull()
    }
  })

  it('🔴 the passage a recording had already moved on to, clicked: the selection does not change then', () => {
    const p = page([1], 1)
    act(() => p.current.follow([2]))
    expect(p.current.rated).toBe(1)
    act(() => p.current.choose([2]))
    expect(p.current).toMatchObject({ selected: [2], rated: null })
  })

  it('a jump that writes the selection itself: a note’s passage, a search pick, an undo', () => {
    const p = page([1], 1)
    act(() => p.current.setSelected([3]))
    expect(p.current.rated).toBeNull()
  })
})

describe('#2221 — what leaves it open', () => {
  it('🔴 a playing recording that moves on, turn after turn, and into a gap between clips', () => {
    const p = page([1], 1)
    for (const ids of [[2], [2, 3], [], [4]]) act(() => p.current.follow(ids))
    expect(p.current).toMatchObject({ selected: [4], rated: 1 })
  })

  it('🔴 a filter that hides the passage just coded, which empties the selection', () => {
    const p = page([1], 1)
    act(() => p.current.setSelected([]))
    expect(p.current.rated).toBe(1)
    // …and the next passage chosen still closes it.
    act(() => p.current.choose([2]))
    expect(p.current.rated).toBeNull()
  })

  it('the passage it is for, chosen — also when the scale came from the `+` on a row that was not selected', () => {
    const own = page([1], 1)
    act(() => own.current.choose([1]))
    expect(own.current.rated).toBe(1)
    const other = page([2], null)
    act(() => other.current.setRated(1))
    expect(other.current.rated, 'opened for a row that is not selected').toBe(1)
    act(() => other.current.choose([1]))
    expect(other.current.rated).toBe(1)
  })

  it('a scale opened in the same act as the choice (right-click › Rate, Apply Code)', () => {
    const p = page([1], 1)
    act(() => { p.current.choose([2]); p.current.setRated(2) })
    expect(p.current).toMatchObject({ selected: [2], rated: 2 })
    act(() => { p.current.setSelected([3]); p.current.setRated(3) })
    expect(p.current).toMatchObject({ selected: [3], rated: 3 })
  })
})
