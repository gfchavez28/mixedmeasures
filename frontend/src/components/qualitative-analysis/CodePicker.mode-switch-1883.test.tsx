/**
 * #1883 — the Lens sidebar's *Codes / Categories* switch changed the mode on an arrow key and
 * left focus on the tab it had just made unselected (`tabIndex=-1`): Chrome's tree read
 * `tab "Codes" … focused` beside `tab "Categories" … selected` (name-sweep run 20). It is the
 * house `SegmentedControl` now, so focus follows the mode, and Home / End work as on every other
 * switch.
 *
 * The harness holds the mode in state, as the page's URL state does, so a key press round-trips
 * through `onModeChange` exactly as it does live.
 */
import { describe, it, expect, afterEach } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import type { Code } from '@/lib/api'
import type { QualCodeMode } from '@/lib/qual-analysis-types'
import CodePicker from './CodePicker'

afterEach(cleanup)

const code = (id: number, name: string): Code => ({
  id, project_id: 1, numeric_id: id + 1, name, description: null, color: null,
  is_universal: false, is_active: true, created_at: '', updated_at: '',
  usage_count: 0, category_id: null, category_name: null, category_color: null, category_order: null,
})

function Harness() {
  const [mode, setMode] = useState<QualCodeMode>('codes')
  return (
    <MemoryRouter>
      <CodePicker
        mode={mode} onModeChange={setMode} selectedCodeIds={new Set()} onSelectionChange={() => {}}
        onViewCode={() => {}} codes={[code(10, 'Pacing')]} categories={[]} frequencies={[]} source="all"
      />
    </MemoryRouter>
  )
}

const tab = (name: string) => screen.getByRole('tab', { name })

describe('CodePicker — the Codes / Categories switch (#1883)', () => {
  it('is ONE Tab stop, on the selected mode', () => {
    render(<Harness />)
    expect(screen.getByRole('tablist', { name: 'Code view mode' })).toBeInTheDocument()
    expect(tab('Codes')).toHaveAttribute('tabindex', '0')
    expect(tab('Categories')).toHaveAttribute('tabindex', '-1')
  })

  it('ArrowRight changes the mode AND moves focus with it — the filed defect', async () => {
    render(<Harness />)
    act(() => tab('Codes').focus())
    fireEvent.keyDown(tab('Codes'), { key: 'ArrowRight' })
    expect(tab('Categories')).toHaveAttribute('aria-selected', 'true')
    await waitFor(() => expect(document.activeElement).toBe(tab('Categories')))
    expect(tab('Categories')).toHaveAttribute('tabindex', '0')
    expect(tab('Codes')).toHaveAttribute('tabindex', '-1')
    // The tree follows the mode it was switched to.
    expect(screen.getByRole('tree', { name: 'Category selection' })).toBeInTheDocument()
  })

  it('ArrowLeft, Home and End land on the mode they name, focus with each', async () => {
    render(<Harness />)
    act(() => tab('Codes').focus())
    fireEvent.keyDown(tab('Codes'), { key: 'ArrowLeft' })
    await waitFor(() => expect(document.activeElement).toBe(tab('Categories')))
    fireEvent.keyDown(tab('Categories'), { key: 'Home' })
    await waitFor(() => expect(document.activeElement).toBe(tab('Codes')))
    expect(tab('Codes')).toHaveAttribute('aria-selected', 'true')
    fireEvent.keyDown(tab('Codes'), { key: 'End' })
    await waitFor(() => expect(document.activeElement).toBe(tab('Categories')))
    expect(tab('Categories')).toHaveAttribute('aria-selected', 'true')
  })

  it('a click still switches the mode (positive control)', () => {
    render(<Harness />)
    fireEvent.click(tab('Categories'))
    expect(tab('Categories')).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tree', { name: 'Category selection' })).toBeInTheDocument()
  })
})
