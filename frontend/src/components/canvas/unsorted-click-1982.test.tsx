/**
 * #1982 — an *Unsorted* item's insert button answers a click and Enter.
 *
 * The inbox renders OUTSIDE the sections' drag context, so its draggable wrapper registers with
 * `CanvasView`'s context around the whole body — which passed no sensors until 1.9.0. dnd-kit's
 * defaults then took over: an unconstrained `PointerSensor` started a drag on pointer-DOWN and
 * swallowed the click after it (a capture-phase `stopPropagation` added on activation), and a
 * `KeyboardSensor` took the button's Enter (bubbling to the wrapper) as "pick up", cancelling the
 * button's own activation. Measured in both browsers and by the developer's real mouse
 * (2026-12-13), then re-driven after this fix on a scratch install: a click and an Enter each
 * inserted the quote, and a stepped pointer drag onto an outline theme still did.
 *
 * Mounted for real (`ThemeEditor` stood in for), inside a `DndContext` as `CanvasView` mounts it.
 * Each case runs under the Canvas's drag setup AND under dnd-kit's defaults — the defaults arm is
 * the negative control: it reproduces #1982, so a test that cannot see the defect fails there.
 * `CanvasView`'s own `DndContext` taking that setup is pinned by `pending-items-a11y.test.tsx`
 * (a page with six queries is not mounted for one prop).
 */
import { describe, expect, it, vi } from 'vitest'
import { render, fireEvent, screen } from '@testing-library/react'
import { DndContext } from '@dnd-kit/core'
import type { ReactNode } from 'react'
import type { CanvasDetail, PendingItem } from '@/lib/api'
import WritingCanvas from './WritingCanvas'
import { useCanvasDragSensors } from './canvas-drag-sensors'

vi.mock('./ThemeEditor', () => ({
  default: function ThemeEditorStandIn() { return <div /> },
}))

const ITEM: PendingItem = {
  id: 7, canvas_id: 5, item_type: 'excerpt', source_id: 3, created_at: '2026-12-13T00:00:00Z',
  source_label: 'Same for me. The training was three full days',
} as PendingItem
const CANVAS = {
  id: 5, name: 'C', introduction: null, pending_items: [ITEM], relationships: [],
  themes: [{
    id: 3, canvas_id: 5, name: 'Introduction', section_type: 'prose', color: null, doc_order: 0,
    parent_theme_id: null, content: { type: 'doc', content: [] }, viz_x: null, viz_y: null,
    description: null, table_column_order: 0,
  }],
} as unknown as CanvasDetail

function CanvasDrag({ children }: { children: ReactNode }) {
  return <DndContext sensors={useCanvasDragSensors()}>{children}</DndContext>
}
function DefaultDrag({ children }: { children: ReactNode }) {
  return <DndContext>{children}</DndContext>
}

function mount(Context: typeof CanvasDrag) {
  const onInsert = vi.fn()
  render(
    <Context>
      <WritingCanvas
        projectId="1"
        canvas={CANVAS}
        onCreateTheme={() => {}}
        onUpdateTheme={() => {}}
        onDeleteTheme={() => {}}
        onReorderThemes={() => {}}
        pendingItems={[ITEM]}
        onRemovePendingItem={() => {}}
        onInsertPendingItem={onInsert}
        focusedEditorRef={{ current: null }}
        themeInsertNodeRefs={new Map()}
        savesRef={{ current: null }}
      />
    </Context>,
  )
  const button = screen.getByRole('button', { name: ITEM.source_label! })
  return { onInsert, button }
}

/** A mouse click as a browser sends it: pointer down and up on the button, then the click. */
function mouseClick(el: HTMLElement) {
  const at = { clientX: 40, clientY: 40, isPrimary: true, button: 0, pointerId: 1 }
  fireEvent.pointerDown(el, at)
  fireEvent.pointerUp(el, at)
  fireEvent.click(el)
}

describe('#1982 — a click on an Unsorted item reaches its insert', () => {
  it('under the Canvas drag setup, the click inserts the item', () => {
    const { onInsert, button } = mount(CanvasDrag)
    mouseClick(button)
    expect(onInsert).toHaveBeenCalledTimes(1)
    expect(onInsert).toHaveBeenCalledWith(ITEM)
  })

  it('negative control: under dnd-kit’s defaults the click is swallowed (#1982 as shipped)', () => {
    const { onInsert, button } = mount(DefaultDrag)
    mouseClick(button)
    expect(onInsert).not.toHaveBeenCalled()
  })
})

describe('#1982 — Enter on an Unsorted item is the button’s, not a drag’s', () => {
  // A browser turns Enter on a <button> into a click only when the keydown is not default-
  // prevented; dnd-kit's KeyboardSensor prevents it as it picks the item up. `fireEvent` returns
  // false exactly when the event was default-prevented.
  it('under the Canvas drag setup, nothing claims the key and no drag starts', () => {
    const { button } = mount(CanvasDrag)
    expect(fireEvent.keyDown(button, { key: 'Enter', code: 'Enter' })).toBe(true)
    expect(screen.queryByText(/Picked up draggable item/)).toBeNull()
  })

  it('negative control: under dnd-kit’s defaults Enter picks the item up', () => {
    const { button } = mount(DefaultDrag)
    expect(fireEvent.keyDown(button, { key: 'Enter', code: 'Enter' })).toBe(false)
    expect(screen.getByText(/Picked up draggable item pending-item-7/)).toBeTruthy()
  })
})
