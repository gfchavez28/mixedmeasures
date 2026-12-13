/**
 * #854(d) — the canvas inbox must not nest real buttons inside a fake one.
 *
 * `DraggablePendingItem` spread dnd-kit's `attributes` onto a wrapper `<div>`
 * that CONTAINS the insert and dismiss buttons. Those defaults are
 * `role: 'button'`, `tabIndex: 0` and `aria-roledescription: 'draggable'`, so
 * every item exposed interactive content inside an interactive role and cost
 * THREE tab stops instead of two — measured live at 18 stops on a six-item
 * inbox. #2008: stripping those three and spreading the rest left dnd-kit's
 * keyboard instructions as the wrapper's description (Chrome's tree, name-sweep
 * run 21) — so now NONE of the attributes is spread.
 *
 * 🔴 **Nothing is traded away, and that is the argument for the shape.** The
 * wrapper registers with its NEAREST `DndContext`, which is `CanvasView`'s around
 * the whole body — NOT `WritingCanvas`'s around the sections (#1982: this test
 * read the sections' context, and the premise was false of the inbox's, which
 * ran dnd-kit's defaults and so HAD a KeyboardSensor). Both contexts now take
 * `canvas-drag-sensors.ts::useCanvasDragSensors` — `PointerSensor` ONLY — so
 * there is no KeyboardSensor for that tab stop to activate: it was a stop that
 * did nothing, wrapping two controls that do. The pointer sensor drives off
 * `listeners`, which are still spread.
 *
 * ⚠️ **This is a SOURCE scan rather than a mount**, deliberately. The component
 * is a private function inside a 2,000-line canvas that needs a `DndContext`, an
 * editor and six queries to render; a mount test here would exercise the harness
 * far more than the rule. What has to hold is structural — which attributes
 * reach the wrapper — and a scan can see that. ⚠️ The `PointerSensor`-only
 * premise is asserted too: if a `KeyboardSensor` is ever added, the reasoning
 * above expires and this must become a real drag HANDLE (the crosswalk's
 * `Bracket` pattern, #327) rather than silently losing keyboard drag.
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stripComments } from '@/lib/strip-comments'

const FILE = join(__dirname, 'WritingCanvas.tsx')
const src = stripComments(readFileSync(FILE, 'utf8'), FILE)
const SENSORS = join(__dirname, 'canvas-drag-sensors.ts')
const sensorsSrc = stripComments(readFileSync(SENSORS, 'utf8'), SENSORS)
const PAGE = join(__dirname, '..', '..', 'pages', 'CanvasView.tsx')
const pageSrc = stripComments(readFileSync(PAGE, 'utf8'), PAGE)

/** The wrapper's body — narrowed, with its own self-check (#814). */
function draggableWrapper(): string {
  const start = src.indexOf('function DraggablePendingItem')
  expect(start, 'DraggablePendingItem no longer resolves — re-anchor this scan')
    .toBeGreaterThan(-1)
  const end = src.indexOf('\n}', start)
  expect(end, 'could not find the end of DraggablePendingItem').toBeGreaterThan(start)
  const body = src.slice(start, end)
  // Self-check per NARROWING, not per file: the slice must contain the thing
  // being asserted about, or every assertion below passes by finding nothing.
  expect(body, 'the slice lost the useDraggable call — the scan is vacuous')
    .toContain('useDraggable')
  return body
}

describe('#854(d) — the pending-item wrapper is not a fake button', () => {
  it('read a real file', () => {
    expect(src.length).toBeGreaterThan(20_000)
    expect(src).toContain('DraggablePendingItem')
  })

  it('🔴 does NOT spread dnd-kit attributes wholesale onto the wrapper', () => {
    // `{...attributes}` is what carried role/tabIndex/aria-roledescription in.
    expect(draggableWrapper()).not.toContain('{...attributes}')
  })

  it('🔴 #2008 — spreads NONE of dnd-kit’s attributes: listeners are the only spread on the wrapper', () => {
    // #854(d) stripped role, tabIndex and aria-roledescription and spread the
    // REST — which still held aria-describedby (dnd-kit's "press the space bar to
    // pick up" instructions, untrue once #1982 removed the KeyboardSensor),
    // aria-disabled and, while dragging, aria-pressed: a drag handle's ARIA on a
    // role-less div. All six attributes are ARIA; the pointer drag needs none.
    const body = draggableWrapper()
    expect(body, 'useDraggable’s `attributes` must not be read here at all')
      .not.toMatch(/\battributes\b/)
    const spreads = body.match(/\{\.\.\.\w+\}/g) ?? []
    expect(spreads, 'the wrapper may spread the drag listeners and nothing else')
      .toEqual(['{...listeners}'])
    for (const attr of ['aria-describedby', 'aria-disabled', 'aria-pressed', 'aria-roledescription', 'role=', 'tabIndex']) {
      expect(body, `${attr} must not be set on the wrapper`).not.toContain(attr)
    }
  })

  it('keeps the drag LISTENERS, so pointer drag still works', () => {
    // The half that must NOT be removed — this is what makes the row draggable.
    expect(draggableWrapper()).toContain('{...listeners}')
  })

  it('🔴 the PointerSensor-only premise still holds — in the ONE drag setup', () => {
    // The whole justification for dropping the tab stop. If a KeyboardSensor
    // arrives, this test fails and the remedy is a real drag handle — not
    // putting the attributes back on a wrapper full of buttons.
    expect(sensorsSrc).toContain('useSensor(PointerSensor')
    // #1982: a drag starts only after the pointer MOVES, or a click is a drag.
    expect(sensorsSrc).toContain('activationConstraint: { distance:')
    for (const [name, text] of [['canvas-drag-sensors.ts', sensorsSrc], ['WritingCanvas.tsx', src], ['CanvasView.tsx', pageSrc]]) {
      expect(text, `${name}: a KeyboardSensor was added — see this test's docstring`)
        .not.toContain('KeyboardSensor')
    }
  })

  it('🔴 #1982 — EVERY Canvas DndContext takes that setup (the inbox registers with the page’s)', () => {
    for (const [name, text] of [['WritingCanvas.tsx', src], ['CanvasView.tsx', pageSrc]]) {
      const opens = text.match(/<DndContext\b[^>]*>/g) ?? []
      expect(opens.length, `${name}: no <DndContext> found — re-anchor this scan`).toBeGreaterThan(0)
      for (const open of opens) {
        // No `sensors` = dnd-kit's defaults: a click becomes a drag, Enter a pick-up.
        expect(open, `${name}: ${open} runs dnd-kit's default sensors`).toMatch(/\bsensors=\{/)
      }
      expect(text, `${name} must build its sensors from the one setup`).toContain('useCanvasDragSensors()')
      expect(text, `${name} must not build sensors of its own`).not.toMatch(/\buseSensors?\(/)
    }
  })

  it('names the dismiss button after ITS OWN item', () => {
    // N identical "Dismiss pending item" say nothing about which (#559/#785),
    // and this list is exactly that shape.
    expect(src).toContain('aria-label={`Dismiss ${item.source_label?.trim()')
  })
})
