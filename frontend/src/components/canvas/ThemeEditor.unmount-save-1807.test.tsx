/**
 * #1807 — a change still waiting for `ThemeEditor`'s 3 s debounce is SENT when the editor
 * unmounts, never dropped. Only a blur flushed it before, and a write made from outside the editor
 * (a hosted dialog's `commitDisplay`, a node view's button, every guided-flow step) never blurs
 * it — so closing the Writing view, opening Spatial or following a link within 3 s lost it.
 *
 * Mounted with the REAL editor (Tiptap in jsdom), as the 2026-11-26b audit's probe was: the
 * change is an `insertImage` through the imperative handle, which — like a dialog's write — is
 * not typed into the editor.
 */
import { describe, expect, it, vi, afterEach } from 'vitest'
import { render, act } from '@testing-library/react'
import { createRef, type MutableRefObject } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import ThemeEditor, { type InsertNodeHandle } from './ThemeEditor'
import { themeSaveFailureIsSaid } from './canvas-utils'

vi.mock('@/layouts/ProjectLayout', () => ({
  useProjectLayout: () => ({ projectId: '1', project: null, isCompact: false }),
}))

// ProseMirror measures the DOM; jsdom has none of these.
const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() {} }
for (const P of [Range.prototype, Element.prototype] as unknown as Record<string, unknown>[]) {
  if (!(P as { getClientRects?: unknown }).getClientRects) P.getClientRects = () => [] as unknown as DOMRectList
  if (!(P as { getBoundingClientRect?: unknown }).getBoundingClientRect) P.getBoundingClientRect = () => rect
}
if (!document.elementFromPoint) (document as unknown as Record<string, unknown>).elementFromPoint = () => null

const CONTENT = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Prose.' }] }] }

afterEach(() => { vi.useRealTimers() })

async function mountEditor() {
  const onUpdate = vi.fn<(json: Record<string, unknown>, cause?: string) => void>()
  const insertNodeRef = createRef<InsertNodeHandle | null>() as MutableRefObject<InsertNodeHandle | null>
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <ThemeEditor content={CONTENT} onUpdate={onUpdate} onSlashCommand={() => {}} insertNodeRef={insertNodeRef} />
    </QueryClientProvider>,
  )
  await act(async () => { await new Promise(r => setTimeout(r, 50)) })
  expect(insertNodeRef.current).not.toBeNull()
  vi.useFakeTimers()
  onUpdate.mockClear()
  return { onUpdate, insertNodeRef, view }
}

const holdsTheImage = (json: unknown) => JSON.stringify(json).includes('"image-embed"')

describe('#1807 — a waiting save is sent when the editor closes', () => {
  it('a change, then an unmount inside the debounce: the change is saved once, as a closing save', async () => {
    const { onUpdate, insertNodeRef, view } = await mountEditor()
    act(() => { insertNodeRef.current!.insertImage({ imageId: 7 }) })
    act(() => { vi.advanceTimersByTime(500) })
    expect(onUpdate).not.toHaveBeenCalled()
    view.unmount()
    expect(onUpdate).toHaveBeenCalledTimes(1)
    expect(holdsTheImage(onUpdate.mock.calls[0][0])).toBe(true)
    expect(onUpdate.mock.calls[0][1]).toBe('closing')
    // The timer was dropped with the flush, so nothing is sent a second time.
    act(() => { vi.advanceTimersByTime(5000) })
    expect(onUpdate).toHaveBeenCalledTimes(1)
  })

  it('CONTROL: with no unmount the debounce saves it, as an ordinary save', async () => {
    const { onUpdate, insertNodeRef, view } = await mountEditor()
    act(() => { insertNodeRef.current!.insertImage({ imageId: 7 }) })
    act(() => { vi.advanceTimersByTime(3000) })
    expect(onUpdate).toHaveBeenCalledTimes(1)
    expect(holdsTheImage(onUpdate.mock.calls[0][0])).toBe(true)
    expect(onUpdate.mock.calls[0][1]).toBeUndefined()
    view.unmount()
    // The debounce already sent it: closing sends nothing more.
    expect(onUpdate).toHaveBeenCalledTimes(1)
  })

  it('a blur saves at once, and leaves nothing for the unmount to send (no second save)', async () => {
    const { onUpdate, insertNodeRef, view } = await mountEditor()
    act(() => { insertNodeRef.current!.insertImage({ imageId: 7 }) })
    const dom = document.querySelector('.ProseMirror') as HTMLElement
    act(() => { dom.dispatchEvent(new FocusEvent('focus')); dom.dispatchEvent(new FocusEvent('blur')) })
    expect(onUpdate).toHaveBeenCalledTimes(1)
    expect(onUpdate.mock.calls[0][1]).toBeUndefined()   // the blur's own save, not a closing one
    view.unmount()
    expect(onUpdate).toHaveBeenCalledTimes(1)
  })

  it('nothing waiting: an unmount sends no save', async () => {
    const { onUpdate, view } = await mountEditor()
    view.unmount()
    act(() => { vi.advanceTimersByTime(5000) })
    expect(onUpdate).not.toHaveBeenCalled()
  })
})

describe('#1807 — which failure of a section save is said', () => {
  const notFound = Object.assign(new Error('Not found'), { status: 404 })
  const serverError = Object.assign(new Error('Boom'), { status: 500 })
  const noAnswer = new TypeError('Failed to fetch')

  it('a closing save refused with 404 (the section left the canvas first) says nothing', () => {
    expect(themeSaveFailureIsSaid(notFound, 'closing')).toBe(false)
  })

  it('every other closing failure is said', () => {
    expect(themeSaveFailureIsSaid(serverError, 'closing')).toBe(true)
    expect(themeSaveFailureIsSaid(noAnswer, 'closing')).toBe(true)
  })

  it('an ordinary save is said on every failure, a 404 included (removed elsewhere while writing)', () => {
    expect(themeSaveFailureIsSaid(notFound)).toBe(true)
    expect(themeSaveFailureIsSaid(serverError)).toBe(true)
    expect(themeSaveFailureIsSaid(noAnswer)).toBe(true)
  })
})
