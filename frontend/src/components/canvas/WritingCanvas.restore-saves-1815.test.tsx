/**
 * #1815 — the Writing view's half of a snapshot restore (`writing-saves.ts`): `settle` sends
 * every section's waiting save and waits for every save in flight; `close` drops every later
 * save from this view, whose editors hold the content from before the restore; the view that
 * mounts after the restore saves again.
 *
 * Mounted for real, with `ThemeEditor` stood in for: the stand-in registers a flush through the
 * prop the real editor uses (`registerFlush`) and exposes its `onUpdate`, so the test decides
 * when a section saves. The real editor's flush is pinned in `ThemeEditor.flush-1815.test.tsx`.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, act } from '@testing-library/react'
import { useEffect, type MutableRefObject } from 'react'
import type { CanvasDetail } from '@/lib/api'
import type { WritingSaves } from './writing-saves'
import WritingCanvas from './WritingCanvas'

type OnUpdate = (json: Record<string, unknown>, cause?: string) => void
interface StandIn {
  onUpdate: OnUpdate
  /** A change waiting for its debounce: sent by the flush. */
  waiting: Record<string, unknown> | null
  /** What the editor shows: the last content it sent (a forced flush sends it, #1884). */
  current: Record<string, unknown> | null
}
const { editors, updateTheme } = vi.hoisted(() => ({
  editors: new Map<string, StandIn>(),
  updateTheme: vi.fn(),
}))

vi.mock('./ThemeEditor', () => ({
  default: function ThemeEditorStandIn(props: {
    ariaLabel?: string
    onUpdate: OnUpdate
    registerFlush?: (flush: (force: boolean) => void) => () => void
  }) {
    const name = props.ariaLabel ?? '?'
    const entry: StandIn = editors.get(name) ?? { onUpdate: props.onUpdate, waiting: null, current: null }
    entry.onUpdate = (json, cause) => { entry.current = json; props.onUpdate(json, cause) }
    editors.set(name, entry)
    const { registerFlush } = props
    useEffect(() => {
      if (!registerFlush) return
      return registerFlush((force) => {
        const e = editors.get(name)
        if (e?.waiting) {
          const json = e.waiting
          e.waiting = null
          e.onUpdate(json)
        } else if (force && e?.current) {
          e.onUpdate(e.current)
        }
      })
    }, [registerFlush, name])
    return <div data-testid={`editor-${name}`} />
  },
}))

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  canvasApi: { updateTheme: (...a: unknown[]) => updateTheme(...a), uploadImage: vi.fn() },
}))

const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })
const theme = (id: number, name: string, order: number, text: string) => ({
  id, canvas_id: 5, name, section_type: 'prose', color: null, doc_order: order, parent_theme_id: null,
  content: doc(text), viz_x: null, viz_y: null, description: null, table_column_order: 0,
})
const CANVAS = {
  id: 5, name: 'C', introduction: null, pending_items: [], relationships: [],
  themes: [theme(3, 'S-one', 1, 'AAA'), theme(4, 'S-two', 0, 'CCC')],
} as unknown as CanvasDetail

const A = 'Edit section: S-one'
const B = 'Edit section: S-two'

function deferred() {
  let resolve: () => void = () => {}
  const promise = new Promise<void>(r => { resolve = r })
  return { promise, resolve }
}

function mount(savesRef: MutableRefObject<WritingSaves | null>) {
  return render(
    <WritingCanvas
      projectId="1"
      canvas={CANVAS}
      onCreateTheme={() => {}}
      onUpdateTheme={() => {}}
      onDeleteTheme={() => {}}
      onReorderThemes={() => {}}
      pendingItems={[]}
      onRemovePendingItem={() => {}}
      onInsertPendingItem={() => {}}
      focusedEditorRef={{ current: null }}
      themeInsertNodeRefs={new Map()}
      savesRef={savesRef}
    />,
  )
}

beforeEach(() => {
  editors.clear()
  updateTheme.mockReset()
  updateTheme.mockResolvedValue({})
})

describe('#1815 — settle: every waiting save is sent, and every save in flight is waited for', () => {
  it('a section’s waiting change is sent at once, and settle waits for it and for one already in flight', async () => {
    const savesRef: MutableRefObject<WritingSaves | null> = { current: null }
    mount(savesRef)
    expect(savesRef.current).not.toBeNull()

    const inFlight = deferred()
    const flushed = deferred()
    updateTheme.mockReturnValueOnce(inFlight.promise).mockReturnValueOnce(flushed.promise)
    // S-two's blur save is in flight; S-one has a change still inside its debounce.
    act(() => { editors.get(B)!.onUpdate(doc('CCC edited')) })
    editors.get(A)!.waiting = doc('AAA edited')

    let settled = false
    const settling = savesRef.current!.settle().then(() => { settled = true })
    expect(updateTheme).toHaveBeenCalledTimes(2)
    expect(updateTheme.mock.calls[1].slice(2)).toEqual([3, { content: doc('AAA edited') }])

    inFlight.resolve()
    await act(async () => { await Promise.resolve() })
    expect(settled).toBe(false)          // the flushed save has not answered yet
    flushed.resolve()
    await act(async () => { await settling })
    expect(settled).toBe(true)
  })

  it('a save that fails still settles (the restore is not held back forever)', async () => {
    const savesRef: MutableRefObject<WritingSaves | null> = { current: null }
    mount(savesRef)
    updateTheme.mockRejectedValueOnce(Object.assign(new Error('Boom'), { status: 500 }))
    act(() => { editors.get(A)!.onUpdate(doc('AAA edited')) })
    await act(async () => { await savesRef.current!.settle() })
  })

  it('nothing waiting and nothing in flight: settle sends nothing', async () => {
    const savesRef: MutableRefObject<WritingSaves | null> = { current: null }
    mount(savesRef)
    let unsaved: number[] | null = null
    await act(async () => { unsaved = await savesRef.current!.settle() })
    expect(updateTheme).not.toHaveBeenCalled()
    expect(unsaved).toEqual([])
  })
})

const boom = (status: number) => Object.assign(new Error('Boom'), { status })

describe('🔴 #1884 — a section whose last save FAILED is sent again, and still unsaved it is named', () => {
  async function failOnce(status = 500) {
    const savesRef: MutableRefObject<WritingSaves | null> = { current: null }
    const view = mount(savesRef)
    updateTheme.mockRejectedValueOnce(boom(status))
    act(() => { editors.get(A)!.onUpdate(doc('AAA, typed then failed')) })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    updateTheme.mockClear()
    return { savesRef, view }
  }

  it('nothing waits, but settle re-sends the failed section’s content; when that lands, nothing is unsaved', async () => {
    const { savesRef } = await failOnce()
    let unsaved: number[] | null = null
    await act(async () => { unsaved = await savesRef.current!.settle() })
    expect(updateTheme).toHaveBeenCalledTimes(1)
    expect(updateTheme.mock.calls[0].slice(2)).toEqual([3, { content: doc('AAA, typed then failed') }])
    expect(unsaved).toEqual([])
  })

  it('the re-send fails too: settle names the section (the restore stops on it)', async () => {
    const { savesRef } = await failOnce()
    updateTheme.mockRejectedValueOnce(boom(500))
    let unsaved: number[] | null = null
    await act(async () => { unsaved = await savesRef.current!.settle() })
    expect(unsaved).toEqual([3])
  })

  it('a 404 is not held against the restore: the section left the canvas, so nothing can save it', async () => {
    const { savesRef } = await failOnce(404)
    let unsaved: number[] | null = null
    await act(async () => { unsaved = await savesRef.current!.settle() })
    expect(updateTheme).not.toHaveBeenCalled()
    expect(unsaved).toEqual([])
  })

  it('a later save that lands clears it; only the LATEST save’s answer counts', async () => {
    const savesRef: MutableRefObject<WritingSaves | null> = { current: null }
    mount(savesRef)
    const first = deferred()
    updateTheme.mockReturnValueOnce(first.promise.then(() => { throw boom(500) }))
    act(() => { editors.get(A)!.onUpdate(doc('one')) })
    act(() => { editors.get(A)!.onUpdate(doc('two')) })     // lands at once
    await act(async () => { await Promise.resolve() })
    first.resolve()                                            // the OLDER save fails after it
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
    updateTheme.mockClear()
    let unsaved: number[] | null = null
    await act(async () => { unsaved = await savesRef.current!.settle() })
    expect(updateTheme).not.toHaveBeenCalled()
    expect(unsaved).toEqual([])
  })

  it('a section no longer on the page is not named: its editor holds nothing left to save', async () => {
    const { savesRef, view } = await failOnce()
    const withoutA = { ...CANVAS, themes: CANVAS.themes.filter(t => t.id !== 3) } as CanvasDetail
    view.rerender(
      <WritingCanvas
        projectId="1" canvas={withoutA} onCreateTheme={() => {}} onUpdateTheme={() => {}}
        onDeleteTheme={() => {}} onReorderThemes={() => {}} pendingItems={[]}
        onRemovePendingItem={() => {}} onInsertPendingItem={() => {}}
        focusedEditorRef={{ current: null }} themeInsertNodeRefs={new Map()} savesRef={savesRef}
      />,
    )
    updateTheme.mockClear()
    let unsaved: number[] | null = null
    await act(async () => { unsaved = await savesRef.current!.settle() })
    expect(unsaved).toEqual([])

    // Back on the page, its new editor shows the server's content: nothing to send again.
    view.rerender(
      <WritingCanvas
        projectId="1" canvas={CANVAS} onCreateTheme={() => {}} onUpdateTheme={() => {}}
        onDeleteTheme={() => {}} onReorderThemes={() => {}} pendingItems={[]}
        onRemovePendingItem={() => {}} onInsertPendingItem={() => {}}
        focusedEditorRef={{ current: null }} themeInsertNodeRefs={new Map()} savesRef={savesRef}
      />,
    )
    updateTheme.mockClear()
    await act(async () => { unsaved = await savesRef.current!.settle() })
    expect(updateTheme).not.toHaveBeenCalled()
    expect(unsaved).toEqual([])
  })
})

describe('#1815 — close: no save from this view reaches the server after it', () => {
  it('CONTROL: before close, a section’s save is sent to its own id', () => {
    const savesRef: MutableRefObject<WritingSaves | null> = { current: null }
    mount(savesRef)
    act(() => { editors.get(A)!.onUpdate(doc('AAA edited')) })
    expect(updateTheme).toHaveBeenCalledTimes(1)
    expect(updateTheme.mock.calls[0].slice(1)).toEqual([5, 3, { content: doc('AAA edited') }])
  })

  it('🔴 after close, an ordinary save and a closing save are both dropped', () => {
    const savesRef: MutableRefObject<WritingSaves | null> = { current: null }
    const view = mount(savesRef)
    act(() => { savesRef.current!.close() })
    act(() => {
      editors.get(A)!.onUpdate(doc('AAA, the pre-restore prose'))
      editors.get(B)!.onUpdate(doc('CCC, the pre-restore prose'), 'closing')
    })
    view.unmount()
    expect(updateTheme).not.toHaveBeenCalled()
  })

  it('the view mounted after the restore saves again, and owns the handle', () => {
    const savesRef: MutableRefObject<WritingSaves | null> = { current: null }
    const before = mount(savesRef)
    const old = savesRef.current
    act(() => { old!.close() })
    before.unmount()
    expect(savesRef.current).toBeNull()

    editors.clear()
    mount(savesRef)
    expect(savesRef.current).not.toBeNull()
    expect(savesRef.current).not.toBe(old)
    act(() => { editors.get(A)!.onUpdate(doc('restored, then edited')) })
    expect(updateTheme).toHaveBeenCalledTimes(1)
  })

  it('an older view unmounting after a newer one mounted leaves the newer handle in place', () => {
    const savesRef: MutableRefObject<WritingSaves | null> = { current: null }
    const first = mount(savesRef)
    mount(savesRef)
    const newer = savesRef.current
    first.unmount()
    expect(savesRef.current).toBe(newer)
  })
})
