import { describe, it, expect } from 'vitest'
import { useState, type RefObject } from 'react'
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

/**
 * #1892 — what Text Coding's two hand-built tablists had that the primitive lacked: an icon
 * beside a label, the tab → panel relation, and a handle on the tab a Retry lands on.
 */
describe('SegmentedControl — icon, panel and the selected tab\'s ref (#1892)', () => {
  type View = 'coding' | 'analysis'
  const VIEW_OPTIONS = [
    { value: 'coding' as const, label: 'Coding', panelId: 'panel-coding' },
    {
      value: 'analysis' as const,
      label: 'Cross-Analysis',
      icon: <svg data-testid="chart-icon" aria-hidden="true" />,
      panelId: 'panel-analysis',
    },
  ]

  function Views({ tabRef }: { tabRef?: RefObject<HTMLButtonElement | null> }) {
    const [value, setValue] = useState<View>('coding')
    return (
      <>
        <SegmentedControl<View>
          options={VIEW_OPTIONS}
          value={value}
          onChange={setValue}
          ariaLabel="Main view"
          idPrefix="v"
          selectedTabRef={tabRef}
        />
        {/* One panel at a time, as the page mounts them. */}
        <div role="tabpanel" id={`panel-${value}`} aria-labelledby={`v-${value}`} />
      </>
    )
  }

  it('an icon is drawn inside its tab, and the tab is still named by its label alone', () => {
    render(<Views />)
    const analysis = tab('Cross-Analysis')
    expect(analysis).toContainElement(screen.getByTestId('chart-icon'))
    expect(analysis).toHaveAccessibleName('Cross-Analysis')
  })

  it('only the SELECTED tab names a panel, and that panel is mounted — no dangling reference', async () => {
    render(<Views />)
    expect(tab('Coding')).toHaveAttribute('aria-controls', 'panel-coding')
    expect(tab('Cross-Analysis')).not.toHaveAttribute('aria-controls')
    expect(document.getElementById('panel-coding')).not.toBeNull()

    act(() => tab('Coding').focus())
    fireEvent.keyDown(tab('Coding'), { key: 'ArrowRight' })
    await waitFor(() => expect(document.activeElement).toBe(tab('Cross-Analysis')))
    expect(tab('Cross-Analysis')).toHaveAttribute('aria-controls', 'panel-analysis')
    expect(tab('Coding')).not.toHaveAttribute('aria-controls')
    for (const t of screen.getAllByRole('tab')) {
      const id = t.getAttribute('aria-controls')
      if (id) expect(document.getElementById(id), `${t.textContent} → #${id}`).not.toBeNull()
    }
  })

  it('tabWidth="content" sizes each tab to its label and paints the SELECTED tab itself', async () => {
    function Fit() {
      const [value, setValue] = useState<View>('coding')
      return (
        <SegmentedControl<View>
          tabWidth="content" options={VIEW_OPTIONS} value={value} onChange={setValue} ariaLabel="Main view"
        />
      )
    }
    const { container } = render(<Fit />)
    const list = screen.getByRole('tablist', { name: 'Main view' })
    expect(list.style.gridTemplateColumns).toBe('repeat(2, auto)')
    // No sliding indicator: its arithmetic assumes equal tabs.
    expect(container.querySelector('[data-seg-indicator]')).toBeNull()
    // The tint and ring move with the selection, on the tab.
    expect(tab('Coding').className).toMatch(/ring-1/)
    expect(tab('Cross-Analysis').className).not.toMatch(/ring-1/)
    act(() => tab('Coding').focus())
    fireEvent.keyDown(tab('Coding'), { key: 'ArrowRight' })
    await waitFor(() => expect(document.activeElement).toBe(tab('Cross-Analysis')))
    expect(tab('Cross-Analysis').className).toMatch(/ring-1/)
    expect(tab('Coding').className).not.toMatch(/ring-1/)
  })

  it('a count is read after its label; hidden, it keeps its room and is not read (#1949)', () => {
    const show = (hidden: boolean) => (
      <SegmentedControl tabWidth="content" ariaLabel="Which" value="a" onChange={() => {}} options={[
        { value: 'a', label: 'Rated', count: { text: '1,204', hidden } }, { value: 'b', label: 'All' },
      ]} />
    )
    const { rerender } = render(show(false))
    // The whole name: a space typed inside the span would give "Rated1,204" (#908).
    expect(screen.getAllByRole('tab')[0]).toHaveAccessibleName('Rated 1,204')
    expect(screen.getAllByRole('tab')[1]).toHaveAccessibleName('All')
    rerender(show(true))
    expect(screen.getAllByRole('tab')[0]).toHaveAccessibleName('Rated')
    expect(screen.getByText('1,204')).toHaveClass('invisible')
  })

  it('the default (equal) keeps the sliding indicator and equal columns (positive control)', () => {
    const { container } = render(<Views />)
    expect(screen.getByRole('tablist', { name: 'Main view' }).style.gridTemplateColumns).toBe('repeat(2, 1fr)')
    expect(container.querySelector('[data-seg-indicator]')).not.toBeNull()
    expect(tab('Coding').className).not.toMatch(/ring-1/)
  })

  it('selectedTabRef holds the selected tab, and follows the selection', async () => {
    const ref = { current: null as HTMLButtonElement | null }
    render(<Views tabRef={ref} />)
    expect(ref.current).toBe(tab('Coding'))
    fireEvent.click(tab('Cross-Analysis'))
    await waitFor(() => expect(ref.current).toBe(tab('Cross-Analysis')))
  })
})
