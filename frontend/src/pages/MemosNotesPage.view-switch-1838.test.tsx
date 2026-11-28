import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router'
import { forwardRef } from 'react'

/**
 * #1838 — Memos & Notes' *View mode* switch. The fresh review of the fix found that this page
 * has its own effect keyed on the view that focused the panel, and a child's effects run before
 * its parent's: the switch moved focus to the new tab, then the page moved it on to the panel,
 * so every arrow press left the tablist. A switch made from the tabs now keeps focus there; a
 * view changed from elsewhere still lands in its panel (the effect's own job).
 *
 * The three panels are stubbed: this is about where focus goes, not what they draw.
 */

vi.mock('@/layouts/ProjectLayout', () => ({ useProjectLayout: () => ({ projectId: 1 }) }))
vi.mock('@/components/MemosPanelContent', () => ({
  default: forwardRef<HTMLDivElement>(function MemosStub(_props, ref) {
    return <div ref={ref} tabIndex={-1} data-testid="memos-panel" />
  }),
}))
vi.mock('@/components/AllNotesPanel', () => ({ default: () => <div data-testid="notes-panel" /> }))
vi.mock('@/components/ScratchpadSection', () => ({ default: () => null }))

import MemosNotesPage from './MemosNotesPage'

afterEach(cleanup)

function Elsewhere() {
  const navigate = useNavigate()
  return <button type="button" onClick={() => navigate('/m?view=notes')}>show-notes</button>
}

function renderPage(path = '/m?view=memos') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Elsewhere />
      <Routes>
        <Route path="/m" element={<MemosNotesPage />} />
      </Routes>
    </MemoryRouter>,
  )
}

const tab = (name: string) => screen.getByRole('tab', { name })

describe('Memos & Notes view switch — focus stays with the tabs (#1838)', () => {
  it('ArrowRight then ArrowRight walks the tabs, focus on each', async () => {
    renderPage()
    act(() => tab('Memos').focus())
    fireEvent.keyDown(tab('Memos'), { key: 'ArrowRight' })
    await waitFor(() => expect(tab('Both')).toHaveAttribute('aria-selected', 'true'))
    await waitFor(() => expect(document.activeElement).toBe(tab('Both')))
    fireEvent.keyDown(tab('Both'), { key: 'ArrowRight' })
    await waitFor(() => expect(document.activeElement).toBe(tab('Notes')))
    expect(tab('Notes')).toHaveAttribute('aria-selected', 'true')
  })

  it('POSITIVE CONTROL: a view changed from outside the tabs still moves focus into its panel', async () => {
    renderPage()
    const elsewhere = screen.getByRole('button', { name: 'show-notes' })
    act(() => elsewhere.focus())
    fireEvent.click(elsewhere)
    await waitFor(() => expect(tab('Notes')).toHaveAttribute('aria-selected', 'true'))
    expect(document.activeElement?.closest('[role="tablist"]')).toBeNull()
    expect(document.activeElement).not.toBe(elsewhere)
    expect(document.activeElement).not.toBe(document.body)
  })
})
