/**
 * #1815 — `ThemeEditor`'s `registerFlush`: before a snapshot restore the Writing view asks every
 * editor to send its WAITING save now (`writing-saves.ts`), so the change reaches the server —
 * and the automatic *Pre-restore* snapshot — before the restore replaces the section.
 *
 * Mounted with the REAL editor (Tiptap in jsdom), as #1807's test is: the change is an
 * `insertImage` through the imperative handle, which — like a hosted dialog's write — is not
 * typed into the editor, so no blur saves it first.
 */
import { describe, expect, it, vi, afterEach } from 'vitest'
import { render, act } from '@testing-library/react'
import { createRef, type MutableRefObject } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import ThemeEditor, { type InsertNodeHandle, type ThemeFlush } from './ThemeEditor'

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
  const flushes = new Set<ThemeFlush>()
  const registerFlush = (flush: ThemeFlush) => { flushes.add(flush); return () => { flushes.delete(flush) } }
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <ThemeEditor
        content={CONTENT}
        onUpdate={onUpdate}
        onSlashCommand={() => {}}
        insertNodeRef={insertNodeRef}
        registerFlush={registerFlush}
      />
    </QueryClientProvider>,
  )
  await act(async () => { await new Promise(r => setTimeout(r, 50)) })
  expect(insertNodeRef.current).not.toBeNull()
  expect(flushes.size).toBe(1)
  vi.useFakeTimers()
  onUpdate.mockClear()
  const flushAll = (force = false) => { for (const f of [...flushes]) f(force) }
  return { onUpdate, insertNodeRef, view, flushes, flushAll }
}

const holdsTheImage = (json: unknown) => JSON.stringify(json).includes('"image-embed"')

describe('#1815 — a flush sends the waiting save now', () => {
  it('a change inside its debounce is sent at once, as an ordinary save, and only once', async () => {
    const { onUpdate, insertNodeRef, view, flushAll } = await mountEditor()
    act(() => { insertNodeRef.current!.insertImage({ imageId: 7 }) })
    act(() => { vi.advanceTimersByTime(500) })
    expect(onUpdate).not.toHaveBeenCalled()
    flushAll()
    expect(onUpdate).toHaveBeenCalledTimes(1)
    expect(holdsTheImage(onUpdate.mock.calls[0][0])).toBe(true)
    expect(onUpdate.mock.calls[0][1]).toBeUndefined()
    // Neither the debounce's timer nor the unmount (#1807's closing save) sends it again.
    act(() => { vi.advanceTimersByTime(5000) })
    view.unmount()
    expect(onUpdate).toHaveBeenCalledTimes(1)
  })

  it('nothing waiting: a flush sends nothing', async () => {
    const { onUpdate, flushAll } = await mountEditor()
    flushAll()
    expect(onUpdate).not.toHaveBeenCalled()
  })

  it('🔴 #1884 — a FORCED flush sends the editor’s content though nothing waits (its last save failed)', async () => {
    const { onUpdate, insertNodeRef, flushAll } = await mountEditor()
    act(() => { insertNodeRef.current!.insertImage({ imageId: 7 }) })
    act(() => { vi.advanceTimersByTime(5000) })    // the debounce sent it (and, say, it failed)
    expect(onUpdate).toHaveBeenCalledTimes(1)
    flushAll(false)
    expect(onUpdate, 'unforced, nothing waits').toHaveBeenCalledTimes(1)
    flushAll(true)
    expect(onUpdate).toHaveBeenCalledTimes(2)
    expect(holdsTheImage(onUpdate.mock.calls[1][0])).toBe(true)
    expect(onUpdate.mock.calls[1][1]).toBeUndefined()
  })

  it('an unmounted editor unregisters its flush', async () => {
    const { view, flushes } = await mountEditor()
    view.unmount()
    expect(flushes.size).toBe(0)
  })
})
