/**
 * #1821 — the Data grid's NUMBER editor opens on a labelled cell's CODE, never blank.
 *
 * Measured 2026-11-26f (install B, a manual numeric variable labelled 3 = "Third grade"): the
 * cell *Third grade (3)* opened EMPTY, with *'The specified value "Third grade" cannot be parsed'*
 * in the console, and Backspace then Enter left it unchanged — the editor's state still held the
 * label, so the cell could not be cleared that way. Since #1796 a typed code is stored as its
 * label, so a cell just typed `3` reopened blank too.
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { ThemeProvider } from '@/lib/theme-context'
import EditableCell, { numberEditorSeed } from './EditableCell'
import type { DatasetColumn, DatasetValueCell } from '@/lib/api'

const FULL = { scale_labels: ['First grade', 'Second grade', 'Third grade'], scale_values: [1, 2, 3] }
const PART = { scale_labels: ['Third grade'], scale_values: [3] }
const NONE = { scale_labels: null, scale_values: null }

describe('#1821 — numberEditorSeed', () => {
  it('a fully labelled cell opens on its code', () => {
    expect(numberEditorSeed('Third grade', FULL)).toBe('3')
    expect(numberEditorSeed('First grade', FULL)).toBe('1')
  })

  it('the server’s rule: the stripped text, then without case', () => {
    expect(numberEditorSeed('  Third grade ', FULL)).toBe('3')
    expect(numberEditorSeed('third GRADE', FULL)).toBe('3')
  })

  it('a partly labelled column: the labelled answer opens on its code, a bare code as typed', () => {
    expect(numberEditorSeed('Third grade', PART)).toBe('3')
    expect(numberEditorSeed('5', PART)).toBe('5')
  })

  it('an unlabelled column keeps the number as typed (no reformatting)', () => {
    expect(numberEditorSeed('7', NONE)).toBe('7')
    expect(numberEditorSeed('2.50', NONE)).toBe('2.50')
    expect(numberEditorSeed('-0.5', NONE)).toBe('-0.5')
  })

  it('a decimal code is written as JavaScript writes the number', () => {
    expect(numberEditorSeed('Half', { scale_labels: ['Half'], scale_values: [2.5] })).toBe('2.5')
  })

  it('a folded spelling two labels share with DIFFERENT codes names neither (the resolver’s rule)', () => {
    const both = { scale_labels: ['Yes', 'yes'], scale_values: [1, 2] }
    expect(numberEditorSeed('YES', both)).toBe('YES')
    // …while an EXACT spelling still names its own.
    expect(numberEditorSeed('yes', both)).toBe('2')
  })

  it('a label is asked BEFORE the bare number, as the server asks it ("10" labelled code 1 opens on 1)', () => {
    expect(numberEditorSeed('10', { scale_labels: ['10', 'Two'], scale_values: [1, 2] })).toBe('1')
  })

  it('text that is no label and no number is left as it was (a declared-missing word)', () => {
    expect(numberEditorSeed('Refused', FULL)).toBe('Refused')
    expect(numberEditorSeed('', FULL)).toBe('')
    expect(numberEditorSeed(null, FULL)).toBe('')
  })
})

describe('#1821 — the mounted number editor', () => {
  const stubMatchMedia = () =>
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({
        matches: false, media: query, onchange: null,
        addEventListener: () => {}, removeEventListener: () => {},
        addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
      }),
    })

  const renderEditor = (answer: { value_text: string | null; value_numeric: number | null }, column: Partial<DatasetColumn> = {}) => {
    stubMatchMedia()
    const onSave = vi.fn()
    const onCancel = vi.fn()
    const col = {
      id: 3, source: 'manual', column_text: 'Grade', column_type: 'numeric', ...FULL, ...column,
    } as unknown as DatasetColumn
    render(
      <ThemeProvider><table><tbody><tr>
        <EditableCell
          answer={{ id: 11, ...answer } as unknown as DatasetValueCell}
          column={col}
          activeDef={null}
          isSelected
          isEditing
          onSelect={() => {}}
          onStartEdit={() => {}}
          onSave={onSave}
          onCancel={onCancel}
          onTabNav={() => {}}
          onEnterNav={() => {}}
          onOpenText={() => {}}
        />
      </tr></tbody></table></ThemeProvider>,
    )
    return { onSave, onCancel, input: screen.getByRole('spinbutton', { name: 'Edit Grade' }) as HTMLInputElement }
  }

  it('🔴 opens holding the code, not blank', () => {
    const { input } = renderEditor({ value_text: 'Third grade', value_numeric: 3 })
    expect(input.value).toBe('3')
  })

  // ⚠️ The positive path only: jsdom fires `change` even on a field that already SHOWS empty,
  // which a browser's Backspace does not, so this passes with the old seed too (mutant-checked).
  // The test above — the value the editor OPENS with — is the one that discriminates.
  it('Backspace then Enter clears the cell', () => {
    const { input, onSave } = renderEditor({ value_text: 'Third grade', value_numeric: 3 })
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSave).toHaveBeenCalledWith(11, null)
  })

  it('🔴 Enter or a click out with no change WRITES NOTHING — it closes as a cancel', () => {
    const { input, onSave, onCancel } = renderEditor({ value_text: 'Third grade', value_numeric: 3 })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSave).not.toHaveBeenCalled()
    expect(onCancel).toHaveBeenCalledTimes(1)
    fireEvent.blur(input)
    expect(onSave).not.toHaveBeenCalled()
  })

  it('🔴 a CASE VARIANT of a label is not rewritten by opening and leaving it (#1332: stored cells keep their text)', () => {
    // Sent, the code would come back stored as the label's own spelling, "Third grade".
    const { input, onSave } = renderEditor({ value_text: 'third grade', value_numeric: 3 })
    expect(input.value).toBe('3')
    fireEvent.blur(input)
    expect(onSave).not.toHaveBeenCalled()
  })

  it('CONTROL: a changed code is saved; an unlabelled number left unchanged saves as before', () => {
    const changed = renderEditor({ value_text: 'Third grade', value_numeric: 3 })
    fireEvent.change(changed.input, { target: { value: '2' } })
    fireEvent.keyDown(changed.input, { key: 'Enter' })
    expect(changed.onSave).toHaveBeenCalledWith(11, '2')
    cleanup()
    const plain = renderEditor({ value_text: '7', value_numeric: 7 }, { ...NONE })
    fireEvent.keyDown(plain.input, { key: 'Enter' })
    expect(plain.onSave).toHaveBeenCalledWith(11, '7')
  })

  it('🔴 the code comes from the LABEL, never value_numeric (a reverse rule stores the reflection)', () => {
    const { input } = renderEditor({ value_text: 'Third grade', value_numeric: 1 })
    expect(input.value).toBe('3')
  })

  it('a percentage editor seeds the same way', () => {
    const { input } = renderEditor({ value_text: 'Third grade', value_numeric: 3 }, { column_type: 'percentage' })
    expect(input.value).toBe('3')
  })
})
