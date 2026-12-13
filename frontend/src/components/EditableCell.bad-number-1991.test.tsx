/**
 * #1991 — text a NUMBER editor cannot read is refused, never saved as an erased cell.
 *
 * Measured 2026-12-13 (the pre-cut `/ux-audit`, D1): a manual numeric cell holding 42, typed
 * `4-2`, `1e400` or a 400-digit integer and Enter → `PATCH … {"value_text": null}`. A browser
 * hands React `""` for text a `type="number"` input cannot read — the value of a cell emptied on
 * purpose — so `doSave` sent null and the stored value was gone, with no message and no undo.
 * Re-driven in Chrome after the fix (scratch install): for `4-2` and `1e400` the input reported
 * `value ""`, `validity.badInput true`; Enter and Tab each sent NO request, left 42 stored and
 * shown, kept focus on the cell and said *"Drive score takes a number, so the cell was left as
 * it was."*; a typed number still saved.
 *
 * ⚠️ jsdom does not compute `badInput` (it sanitises the value and reports false), so the
 * mounted cases stand the browser's signal in with `validity`; the live drive is what shows the
 * browser gives it. `numberInputHasBadText` is checked against a real jsdom input for the
 * negative arms (wrong type, no element).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { ThemeProvider } from '@/lib/theme-context'
import EditableCell, { numberInputHasBadText } from './EditableCell'
import type { DatasetColumn, DatasetValueCell } from '@/lib/api'

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: toastError } }))

const stubMatchMedia = () =>
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      matches: false, media: query, onchange: null,
      addEventListener: () => {}, removeEventListener: () => {},
      addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    }),
  })

function renderEditor(columnType: 'numeric' | 'percentage' = 'numeric') {
  stubMatchMedia()
  const calls = { onSave: vi.fn(), onCancel: vi.fn(), onEnterNav: vi.fn(), onTabNav: vi.fn() }
  const col = {
    id: 3, source: 'manual', column_text: 'Drive score', column_type: columnType,
    scale_labels: null, scale_values: null,
  } as unknown as DatasetColumn
  render(
    <ThemeProvider><table><tbody><tr>
      <EditableCell
        answer={{ id: 11, value_text: '42', value_numeric: 42 } as unknown as DatasetValueCell}
        column={col}
        activeDef={null}
        isSelected
        isEditing
        onSelect={() => {}}
        onStartEdit={() => {}}
        onSave={calls.onSave}
        onCancel={calls.onCancel}
        onTabNav={calls.onTabNav}
        onEnterNav={calls.onEnterNav}
        onOpenText={() => {}}
      />
    </tr></tbody></table></ThemeProvider>,
  )
  const input = screen.getByRole('spinbutton', { name: 'Edit Drive score' }) as HTMLInputElement
  return { ...calls, input }
}

/** What the browser leaves after `4-2`: an empty value, and `badInput`. */
function typeUnreadable(input: HTMLInputElement) {
  fireEvent.change(input, { target: { value: '' } })
  Object.defineProperty(input, 'validity', { configurable: true, value: { badInput: true } })
}

const REFUSAL = 'Drive score takes a number, so the cell was left as it was.'

beforeEach(() => { toastError.mockReset() })

describe('#1991 — an unreadable number is refused, the stored value kept', () => {
  it('🔴 Enter: nothing is saved, the edit closes as a cancel, it is said, and the cursor stays', () => {
    const { input, onSave, onCancel, onEnterNav } = renderEditor()
    typeUnreadable(input)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSave).not.toHaveBeenCalled()
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onEnterNav).not.toHaveBeenCalled()
    expect(toastError).toHaveBeenCalledWith(REFUSAL)
  })

  it('🔴 Tab: the same, and the editor does not move on', () => {
    const { input, onSave, onCancel, onTabNav } = renderEditor('percentage')
    typeUnreadable(input)
    fireEvent.keyDown(input, { key: 'Tab' })
    expect(onSave).not.toHaveBeenCalled()
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onTabNav).not.toHaveBeenCalled()
  })

  it('🔴 a click out (blur): nothing is saved', () => {
    const { input, onSave, onCancel } = renderEditor()
    typeUnreadable(input)
    fireEvent.blur(input)
    expect(onSave).not.toHaveBeenCalled()
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('CONTROL: a cell emptied on PURPOSE (no bad text) still clears, and Enter moves on', () => {
    const { input, onSave, onEnterNav } = renderEditor()
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSave).toHaveBeenCalledWith(11, null)
    expect(onEnterNav).toHaveBeenCalledTimes(1)
    expect(toastError).not.toHaveBeenCalled()
  })

  it('CONTROL: a typed number saves, and Tab moves on', () => {
    const { input, onSave, onTabNav } = renderEditor()
    fireEvent.change(input, { target: { value: '7' } })
    fireEvent.keyDown(input, { key: 'Tab' })
    expect(onSave).toHaveBeenCalledWith(11, '7')
    expect(onTabNav).toHaveBeenCalledWith('next')
  })
})

describe('#1991 — numberInputHasBadText asks only a number input', () => {
  it('no element, or a text input, is never bad number text', () => {
    expect(numberInputHasBadText(null)).toBe(false)
    const text = document.createElement('input')
    text.type = 'text'
    Object.defineProperty(text, 'validity', { value: { badInput: true } })
    expect(numberInputHasBadText(text)).toBe(false)
  })

  it('a number input reports what its validity says', () => {
    const num = document.createElement('input')
    num.type = 'number'
    expect(numberInputHasBadText(num)).toBe(false)
    Object.defineProperty(num, 'validity', { value: { badInput: true } })
    expect(numberInputHasBadText(num)).toBe(true)
  })
})
