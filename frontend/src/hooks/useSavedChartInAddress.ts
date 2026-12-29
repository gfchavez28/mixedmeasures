import { useCallback, useEffect, useRef } from 'react'

/**
 * #2227 — a saved chart named by the address (`?material=5`) is restored ONCE each time the address comes to
 * name it: arriving from a Canvas, the page loaded again, Back. Both analysis pages use it.
 *
 * `restore` decides how much: an address that already holds a chart keeps what it holds, because a change made
 * after the chart was opened lives there, and only what no address holds is put back. Skipping the chart
 * altogether, as both pages did, drew other percentages under the same name.
 *
 * Call the function it returns with the id whenever the PAGE itself puts a chart in the address (one chosen in
 * *Materials*, one just saved): it is on the page already, and restoring it would undo whatever was changed since.
 *
 * ⚠️ Two refs, not one: an address renders a transition after it is written (`url-state.md` §2), so for a moment
 * the old id is still the active one, and with one ref a list answering just then would restore the old chart.
 */
export function useSavedChartInAddress<T extends { id: number }>(
  activeId: number | null, saved: readonly T[], restore: (chart: T) => void,
): (id: number) => void {
  const settled = useRef<number | null>(null)
  const placedHere = useRef<number | null>(null)

  useEffect(() => {
    if (!activeId || settled.current === activeId) return
    const chart = saved.find(x => x.id === activeId)
    const here = placedHere.current === activeId
    if (!here && !chart) return   // the list has not answered, or holds no such chart
    settled.current = activeId
    placedHere.current = null
    if (!here && chart) restore(chart)
  }, [activeId, saved, restore])

  return useCallback((id: number) => { placedHere.current = id === settled.current ? null : id }, [])
}
