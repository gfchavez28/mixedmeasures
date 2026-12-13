/**
 * #1982 — the ONE drag setup for both of the Canvas's drag contexts.
 *
 * The Canvas has TWO dnd-kit contexts, and an element registers with its NEAREST one:
 * - `WritingCanvas`'s, around the sections (reordering them);
 * - `CanvasView`'s, around the whole body — so the *Unsorted* inbox, which renders OUTSIDE the
 *   sections' context, registers HERE (dragging an item onto an outline theme).
 *
 * Until #1982 only the sections' context passed sensors. `CanvasView`'s passed none, so it took
 * dnd-kit's defaults: an unconstrained `PointerSensor`, which starts a drag on pointer-DOWN and then
 * swallows the click that follows (a capture-phase `stopPropagation` it adds on activation), and a
 * `KeyboardSensor`, which took the Enter pressed on the insert button (it bubbles to the item's
 * wrapper) as "pick up". So an *Unsorted* item's one action did nothing by mouse or by keyboard.
 *
 * Both contexts now take this: pointer only, and a drag begins only once the pointer has MOVED
 * `CANVAS_DRAG_DISTANCE_PX` — a click stays a click, and dropping onto an outline theme still works.
 * ⚠️ No `KeyboardSensor`: the inbox wrapper holds two real buttons and carries no drag attributes
 * (#854 (d); since #2008 none of the six — its `aria-describedby` had kept dnd-kit's "press the
 * space bar" instructions); a keyboard drag would need a real drag HANDLE (`crosswalk/Bracket`'s
 * shape, #327). ⚠️ The SECTION handles in `WritingCanvas` still carry those instructions with no
 * keyboard sensor behind them (#1284's class, open).
 * The keyboard's way to place an item is its insert button.
 */
import { PointerSensor, useSensor, useSensors } from '@dnd-kit/core'

/** How far the pointer must move before a press becomes a drag. */
export const CANVAS_DRAG_DISTANCE_PX = 5

export function useCanvasDragSensors() {
  return useSensors(useSensor(PointerSensor, { activationConstraint: { distance: CANVAS_DRAG_DISTANCE_PX } }))
}
