/**
 * #1994 — a dialog opened by a Select ITEM opens only once the Select has closed.
 *
 * Mounted with the app's own `components/ui` Select and Dialog (Radix 2.2.6 under
 * them), so the timing under test is Radix's: the Select returns focus in its
 * FocusScope's unmount step, through `SelectContent`'s `onCloseAutoFocus`.
 * The Chrome drive (2026-12-13d, the Canvas picker, keyboard and mouse) is the
 * evidence for the real page; this file pins the hook's contract, and a source
 * check pins the Canvas picker's wiring of all three parts.
 */
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { useCallback, useState } from 'react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { stripComments } from '@/lib/strip-comments'
import { useDialogFromSelectItem } from './useDialogFromSelectItem'

beforeAll(() => {
  Element.prototype.scrollIntoView ??= vi.fn()
  Element.prototype.hasPointerCapture ??= vi.fn(() => false)
  Element.prototype.releasePointerCapture ??= vi.fn()
})

afterEach(cleanup)

function Picker({ onOpen }: { onOpen?: (activeAtOpen: Element | null) => void }) {
  const [open, setOpen] = useState(false)
  const openDialog = useCallback(() => {
    onOpen?.(document.activeElement)
    setOpen(true)
  }, [onOpen])
  const fromPicker = useDialogFromSelectItem(openDialog)
  const [chosen, setChosen] = useState('a')
  return (
    <>
      <Select value={chosen} onValueChange={(v) => { if (v === '__new__') fromPicker.request(); else setChosen(v) }}>
        <SelectTrigger ref={fromPicker.triggerRef} aria-label="Pick a canvas">
          <SelectValue />
        </SelectTrigger>
        <SelectContent onCloseAutoFocus={fromPicker.onCloseAutoFocus}>
          <SelectItem value="a">Canvas A</SelectItem>
          <SelectItem value="b">Canvas B</SelectItem>
          <SelectItem value="__new__">New canvas...</SelectItem>
        </SelectContent>
      </Select>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>Create Canvas</DialogTitle>
          <input aria-label="Canvas name" autoFocus />
        </DialogContent>
      </Dialog>
    </>
  )
}

function choose(name: string) {
  fireEvent.keyDown(screen.getByRole('combobox', { name: 'Pick a canvas' }), { key: 'Enter' })
  fireEvent.click(screen.getByRole('option', { name }))
}

describe('useDialogFromSelectItem (#1994)', () => {
  it('opens the dialog after the Select has closed, with focus on the trigger, and the field then takes focus', async () => {
    const onOpen = vi.fn()
    render(<Picker onOpen={onOpen} />)
    choose('New canvas...')
    // Not on the choice: the Select is still closing.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    const field = await screen.findByRole('textbox', { name: 'Canvas name' })
    // Opened from the Select's close, with the TRIGGER focused — so the
    // dialog's focus-return captures the trigger as its opener.
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(onOpen.mock.calls[0][0]).toBe(screen.getByRole('combobox', { name: 'Pick a canvas', hidden: true }))
    await waitFor(() => expect(field).toHaveFocus())
    // …and it STAYS there: nothing hands focus back to the trigger afterwards.
    await new Promise(r => setTimeout(r, 80))
    expect(field).toHaveFocus()
  })

  it('a close with no request is left to the Select: choosing a canvas opens nothing and focus returns to the trigger', async () => {
    const onOpen = vi.fn()
    render(<Picker onOpen={onOpen} />)
    choose('Canvas B')
    const trigger = screen.getByRole('combobox', { name: 'Pick a canvas' })
    await waitFor(() => expect(trigger).toHaveFocus())
    expect(trigger).toHaveTextContent('Canvas B')
    expect(onOpen).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('a request is spent once: closing the dialog and choosing a canvas does not re-open it', async () => {
    const onOpen = vi.fn()
    render(<Picker onOpen={onOpen} />)
    choose('New canvas...')
    await screen.findByRole('textbox', { name: 'Canvas name' })
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Canvas name' }), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    choose('Canvas B')
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Pick a canvas' })).toHaveTextContent('Canvas B'))
    await new Promise(r => setTimeout(r, 50))
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

describe('the Canvas picker wires all three parts (#1994)', () => {
  const src = stripComments(readFileSync(resolve(__dirname, '../pages/CanvasView.tsx'), 'utf8'))

  it("*New canvas…* only REQUESTS the dialog; the Select's close opens it", () => {
    const branch = src.match(/if \(value === '__new__'\) \{([\s\S]*?)\}/)
    expect(branch, 'the picker handler\'s __new__ branch').not.toBeNull()
    expect(branch![1]).toMatch(/requestNewCanvasFromPicker\(\)/)
    expect(branch![1]).not.toMatch(/setNewCanvasDialogOpen\(true\)/)
  })

  it('the picker trigger carries the ref and its content the close handler', () => {
    // The class list holds `[&>span]`, so the tag is matched attribute by attribute.
    expect(src).toMatch(/<SelectTrigger\s+ref=\{newCanvasFromPicker\.triggerRef\}\s+className="[^"]*"\s+aria-label="Select canvas"/)
    expect(src).toMatch(/<SelectContent onCloseAutoFocus=\{newCanvasFromPicker\.onCloseAutoFocus\}>/)
  })
})
