/**
 * #1952 — `useKeepInView`: the observation workbench's backstop that keeps an
 * open rating strip on screen when the column cannot hold it.
 *
 * jsdom has neither layout, `ResizeObserver` nor `scrollIntoView`, so both are
 * faked here and the test pins the CONTRACT: reveal on open, reveal again when
 * something above the target changes size, watch nothing once closed, and never
 * watch the target itself (its own size is not a reason to scroll). Whether the
 * page actually lands right is measured in the kit (the internal design notes,
 * git-ignored) — 1366×768, 1280×720, 640×360 and 1920×1080.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useRef } from 'react'
import { cleanup, render } from '@testing-library/react'
import { useKeepInView } from './useKeepInView'

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = []
  observed: Element[] = []
  disconnected = false
  constructor(public callback: ResizeObserverCallback) {
    FakeResizeObserver.instances.push(this)
  }
  observe(el: Element) { this.observed.push(el) }
  unobserve() {}
  disconnect() { this.disconnected = true }
  fire() { this.callback([], this as unknown as ResizeObserver) }
}

let scrollCalls: Array<{ el: Element; arg: unknown }> = []

beforeEach(() => {
  FakeResizeObserver.instances = []
  scrollCalls = []
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  Element.prototype.scrollIntoView = function (this: Element, arg?: unknown) {
    scrollCalls.push({ el: this, arg })
  } as Element['scrollIntoView']
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  delete (Element.prototype as Partial<Element>).scrollIntoView
})

function Column({ openKey }: { openKey: string | null }) {
  const columnRef = useRef<HTMLDivElement | null>(null)
  const targetRef = useRef<HTMLDivElement | null>(null)
  useKeepInView(targetRef, columnRef, openKey)
  return (
    <div ref={columnRef} data-testid="column">
      <div data-testid="pane" />
      <div data-testid="timeline" />
      <div data-testid="list" />
      {openKey !== null && <div ref={targetRef} data-testid="strip" />}
    </div>
  )
}

const byId = (id: string) => document.querySelector(`[data-testid="${id}"]`)!

describe('useKeepInView (#1952)', () => {
  it('reveals the target when it opens, with `block: nearest` (nothing moves when it is already in view)', () => {
    render(<Column openKey="1-7" />)
    expect(scrollCalls).toHaveLength(1)
    expect(scrollCalls[0].el).toBe(byId('strip'))
    expect(scrollCalls[0].arg).toEqual({ block: 'nearest' })
  })

  it('watches everything ELSE in the column, never the target itself', () => {
    render(<Column openKey="1-7" />)
    expect(FakeResizeObserver.instances).toHaveLength(1)
    const observed = FakeResizeObserver.instances[0].observed
    expect(observed).toEqual([byId('pane'), byId('timeline'), byId('list')])
    expect(observed).not.toContain(byId('strip'))
  })

  it('reveals it again when something above it changes size (a lane drawn after the apply)', () => {
    render(<Column openKey="1-7" />)
    FakeResizeObserver.instances[0].fire()
    expect(scrollCalls).toHaveLength(2)
    expect(scrollCalls[1].el).toBe(byId('strip'))
  })

  it('does nothing while closed, and stops watching once it closes', () => {
    const { rerender } = render(<Column openKey={null} />)
    expect(scrollCalls).toHaveLength(0)
    expect(FakeResizeObserver.instances).toHaveLength(0)

    rerender(<Column openKey="1-7" />)
    const ro = FakeResizeObserver.instances[0]
    rerender(<Column openKey={null} />)
    expect(ro.disconnected).toBe(true)
  })

  it('a NEW target (another clip, another code) is revealed again, though the strip never closed', () => {
    const { rerender } = render(<Column openKey="1-7" />)
    rerender(<Column openKey="2-7" />)
    expect(scrollCalls).toHaveLength(2)
    // …and the first target's watcher is gone with it.
    expect(FakeResizeObserver.instances[0].disconnected).toBe(true)
  })

  it('stands down where there is no ResizeObserver (jsdom) after the opening reveal', () => {
    vi.stubGlobal('ResizeObserver', undefined)
    render(<Column openKey="1-7" />)
    expect(scrollCalls).toHaveLength(1)
  })
})
