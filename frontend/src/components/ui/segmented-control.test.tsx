import { describe, it, expect } from 'vitest'
import { useState } from 'react'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import SegmentedControl from './segmented-control'

/**
 * #1838 — an arrow key moved the SELECTION but left keyboard focus on the tab you left. The
 * handler focused the new tab in a frame that read the event's `currentTarget`, which React
 * has set to null once the handler returns, so the frame threw and focus never moved (measured
 * in Chrome on the Qualitative page's *Coding layer*: `Uncaught TypeError … reading
 * 'querySelector'`). Focus now follows the selected tab in an effect after the commit.
 *
 * Each assertion WAITS (`waitFor`), so a frame-based landing gets every chance to run after the
 * handler has returned — the timing that broke it live; a synchronous check would fail any frame
 * for the wrong reason.
 */

const OPTIONS = [
  { value: 'coders', label: 'Coders' },
  { value: 'consensus', label: 'Consensus' },
  { value: 'machine', label: 'Machine' },
] as const
type Layer = typeof OPTIONS[number]['value']

function Harness({ refuse = false }: { refuse?: boolean }) {
  const [value, setValue] = useState<Layer>('coders')
  return (
    <>
      <SegmentedControl<Layer>
        options={[...OPTIONS]}
        value={value}
        onChange={v => { if (!refuse) setValue(v) }}
        ariaLabel="Coding layer"
        idPrefix="layer"
      />
      <button type="button" onClick={() => setValue('machine')}>Elsewhere</button>
    </>
  )
}

const tab = (name: string) => screen.getByRole('tab', { name })

describe('SegmentedControl — focus follows the selected tab (#1838)', () => {
  it('ArrowRight moves focus WITH the selection', async () => {
    render(<Harness />)
    act(() => tab('Coders').focus())
    fireEvent.keyDown(tab('Coders'), { key: 'ArrowRight' })
    expect(tab('Consensus')).toHaveAttribute('aria-selected', 'true')
    await waitFor(() => expect(document.activeElement).toBe(tab('Consensus')))
    expect(tab('Consensus')).toHaveAttribute('tabindex', '0')
  })

  it('ArrowLeft wraps, and Home / End land on the ends — focus with each', async () => {
    render(<Harness />)
    act(() => tab('Coders').focus())
    fireEvent.keyDown(tab('Coders'), { key: 'ArrowLeft' })
    await waitFor(() => expect(document.activeElement).toBe(tab('Machine')))
    expect(tab('Machine')).toHaveAttribute('aria-selected', 'true')

    fireEvent.keyDown(tab('Machine'), { key: 'Home' })
    await waitFor(() => expect(document.activeElement).toBe(tab('Coders')))

    fireEvent.keyDown(tab('Coders'), { key: 'End' })
    await waitFor(() => expect(document.activeElement).toBe(tab('Machine')))
    expect(tab('Machine')).toHaveAttribute('aria-selected', 'true')
  })

  it('a change the parent refuses leaves focus on the selected tab', async () => {
    render(<Harness refuse />)
    act(() => tab('Coders').focus())
    fireEvent.keyDown(tab('Coders'), { key: 'ArrowRight' })
    // Let any deferred landing run before asserting nothing moved.
    await act(() => new Promise(resolve => setTimeout(resolve, 50)))
    expect(tab('Coders')).toHaveAttribute('aria-selected', 'true')
    expect(document.activeElement).toBe(tab('Coders'))
  })

  it('a change made from outside the tablist does not pull focus into it', async () => {
    render(<Harness />)
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' })
    act(() => elsewhere.focus())
    fireEvent.click(elsewhere)
    await act(() => new Promise(resolve => setTimeout(resolve, 50)))
    expect(tab('Machine')).toHaveAttribute('aria-selected', 'true')
    expect(document.activeElement).toBe(elsewhere)
  })
})
