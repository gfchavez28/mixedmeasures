/**
 * #2227 — a saved chart the address names is restored once each time the address comes to name it, and never
 * one the page itself put there. The pages' own tests are `AnalysisView.saved-chart-reload-2227.test.tsx` and
 * `QualitativeAnalysisView.saved-chart-reload-2227.test.tsx`; the order of the two moments below (the id chosen,
 * then the address that names it) is one no page test can hold still.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, renderHook } from '@testing-library/react'
import { useSavedChartInAddress } from './useSavedChartInAddress'

afterEach(cleanup)

const A = { id: 3 }, B = { id: 7 }
function mount(activeId: number | null, saved: { id: number }[]) {
  const restore = vi.fn()
  const view = renderHook(
    (p: { activeId: number | null; saved: { id: number }[] }) => useSavedChartInAddress(p.activeId, p.saved, restore),
    { initialProps: { activeId, saved } })
  const restored = () => restore.mock.calls.map(([chart]) => chart.id)
  return { restored, show: view.rerender, placeHere: (id: number) => view.result.current(id) }
}

describe('useSavedChartInAddress', () => {
  it('waits for the list, restores the chart, and does so once', () => {
    const page = mount(3, [])
    expect(page.restored()).toEqual([])
    page.show({ activeId: 3, saved: [A] })
    page.show({ activeId: 3, saved: [A, B] })   // the list fetched again
    expect(page.restored()).toEqual([3])
  })

  it('an address that comes to name another chart, or the first one again (Back), restores it', () => {
    const page = mount(3, [A, B])
    page.show({ activeId: 7, saved: [A, B] })
    page.show({ activeId: 3, saved: [A, B] })
    expect(page.restored()).toEqual([3, 7, 3])
  })

  it('a chart the page itself opened or saved is left alone, also before the list holds it', () => {
    const page = mount(3, [A])
    page.placeHere(7)
    page.show({ activeId: 7, saved: [A] })
    page.show({ activeId: 7, saved: [A, B] })
    expect(page.restored()).toEqual([3])
  })

  it('a list that answers between the choice and the address does not bring the old chart back', () => {
    const page = mount(3, [A])
    page.placeHere(7)
    page.show({ activeId: 3, saved: [A, B] })   // the address still names the old one
    page.show({ activeId: 7, saved: [A, B] })
    expect(page.restored()).toEqual([3])
  })

  it('a chart opened here and left by Back is restored when the address comes to name it again', () => {
    const page = mount(3, [A, B])
    page.placeHere(7)
    page.show({ activeId: 7, saved: [A, B] })
    page.show({ activeId: 3, saved: [A, B] })
    page.show({ activeId: 7, saved: [A, B] })
    expect(page.restored()).toEqual([3, 3, 7])
  })

  it('the chart already open, chosen again, leaves nothing behind for a later visit', () => {
    const page = mount(3, [A, B])
    page.placeHere(3)
    page.show({ activeId: 7, saved: [A, B] })
    page.show({ activeId: 3, saved: [A, B] })
    expect(page.restored()).toEqual([3, 7, 3])
  })

  it('no chart named: nothing', () => {
    expect(mount(null, [A]).restored()).toEqual([])
  })
})
