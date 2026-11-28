/**
 * #1766 — the selection drops what the list no longer shows, and says so once.
 *
 * `setupControlled` echoes the emitted selection back into the prop, like the
 * workbench that owns it, so a test sees the state a researcher would.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useState } from 'react'

const toastInfo = vi.fn()
vi.mock('sonner', () => ({ toast: { info: (...args: unknown[]) => toastInfo(...args) } }))

import { useDropHiddenSelection, hiddenSelectionMessage, HIDDEN_SELECTION_TOAST_ID } from './useDropHiddenSelection'

const CLIPS = { one: 'clip', many: 'clips' }

interface Props {
  shown: number[]
  known?: number[]
  selected: number[]
}

type ListProps = Omit<Props, 'selected'>

function setupControlled(initial: Props) {
  const emitted: number[][] = []
  let setSelected: (ids: number[]) => void = () => {}
  let latest = initial.selected
  const { selected: initialSelected, ...initialList } = initial
  let list: ListProps = initialList
  const view = renderHook((p: ListProps) => {
    const [selected, set] = useState<number[]>(initialSelected)
    setSelected = set
    latest = selected
    useDropHiddenSelection({
      shownIds: new Set(p.shown),
      knownIds: p.known ? new Set(p.known) : undefined,
      selectedIds: selected,
      units: CLIPS,
      onSelectionChange: (ids) => { emitted.push(ids); set(ids) },
    })
  }, { initialProps: initialList })
  const update = (next: Partial<Props>) => {
    const { selected, ...rest } = next
    list = { ...list, ...rest }
    act(() => {
      if (selected) setSelected(selected)
      view.rerender(list)
    })
  }
  return { emitted, update, selected: () => latest }
}

beforeEach(() => toastInfo.mockReset())

describe('useDropHiddenSelection (#1766)', () => {
  it('drops a selected id the narrowed list hides, keeping the shown ones in order', () => {
    const h = setupControlled({ shown: [1, 2, 3], known: [1, 2, 3], selected: [3, 1] })
    expect(h.emitted).toEqual([])
    h.update({ shown: [1, 2] })
    expect(h.selected()).toEqual([1])
    expect(toastInfo).toHaveBeenCalledTimes(1)
    expect(toastInfo.mock.calls[0][0]).toBe('Deselected 1 hidden clip.')
    expect(toastInfo.mock.calls[0][1]).toMatchObject({ id: HIDDEN_SELECTION_TOAST_ID })
  })

  it('the driven route: select, search hides it, Ctrl-click another — the selection holds only the shown one', () => {
    const h = setupControlled({ shown: [12, 13], known: [12, 13], selected: [13] })
    h.update({ shown: [12] })            // the search hides clip 13
    expect(h.selected()).toEqual([])
    h.update({ selected: [...h.selected(), 12] }) // Ctrl-click appends to what is left
    expect(h.selected()).toEqual([12])
  })

  it('leaves alone an id the source does not hold (merged away, created and not yet re-read)', () => {
    const h = setupControlled({ shown: [1, 2], known: [1, 2], selected: [99] })
    h.update({ shown: [1] })
    expect(h.emitted).toEqual([])
    expect(h.selected()).toEqual([99])
    expect(toastInfo).not.toHaveBeenCalled()
  })

  it('without knownIds, every unshown id counts as hidden (a paged list)', () => {
    const h = setupControlled({ shown: [1, 2], selected: [2, 7] })
    expect(h.selected()).toEqual([2])
    expect(toastInfo.mock.calls[0][0]).toBe('Deselected 1 hidden clip.')
  })

  it('does nothing when the selection is all shown — no emit, no notice', () => {
    const h = setupControlled({ shown: [1, 2, 3], known: [1, 2, 3], selected: [1, 2] })
    h.update({ shown: [1, 2] })
    expect(h.emitted).toEqual([])
    expect(toastInfo).not.toHaveBeenCalled()
  })

  it('one notice while it is on screen, counting every drop since it appeared', () => {
    const h = setupControlled({ shown: [1, 2, 3, 4], known: [1, 2, 3, 4], selected: [1, 2, 3] })
    h.update({ shown: [1, 2, 4] })        // first letter hides 3
    h.update({ shown: [1, 4] })           // second letter hides 2
    expect(h.selected()).toEqual([1])
    expect(toastInfo).toHaveBeenCalledTimes(2)
    expect(toastInfo.mock.calls[1][0]).toBe('Deselected 2 hidden clips.')
    expect(toastInfo.mock.calls[1][1].id).toBe(HIDDEN_SELECTION_TOAST_ID)
    // The notice closes: the next drop starts its own count.
    act(() => toastInfo.mock.calls[1][1].onAutoClose())
    h.update({ shown: [4] })
    expect(toastInfo.mock.calls[2][0]).toBe('Deselected 1 hidden clip.')
  })

  it('says the count in the surface’s own word, both forms', () => {
    expect(hiddenSelectionMessage(1, { one: 'segment', many: 'segments' })).toBe('Deselected 1 hidden segment.')
    expect(hiddenSelectionMessage(3, { one: 'text', many: 'texts' })).toBe('Deselected 3 hidden texts.')
  })
})
