/**
 * #2266 — the cell editor closed on its way out and took the keyboard back to its cell, so a click on the
 * find box did not land and what was typed next was lost.
 *
 * Each case MOVES the focus (`element.focus()`), so the editor's own blur says where it went. ⚠️ jsdom does
 * not press a mouse: that a real click behaves so was driven in Chrome, before and after.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'
import type { DatasetColumn, DatasetDataRow } from '@/lib/api'

const api = vi.hoisted(() => ({ getData: vi.fn(), recordList: vi.fn(), getDomainScores: vi.fn(), updateValue: vi.fn() }))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    datasetsApi: { ...actual.datasetsApi, ...api },
    domainsApi: { ...actual.domainsApi, list: vi.fn(async () => ({ domains: [] })) },
  }
})
vi.mock('@/layouts/ProjectLayout', () => ({ useProjectLayout: () => ({ projectId: 1, setBreadcrumbLabel: () => {} }) }))
vi.mock('@/hooks/useBlindScope', () => ({ useBlindScope: () => ({ coderScope: undefined, scopeReady: true }) }))
vi.mock('@/lib/theme-context', () => ({ useTheme: () => ({ isDark: false }) }))

import DatasetView from './DatasetView'

const column = (id: number, name: string, source: 'manual' | 'imported', type = 'nominal') => ({
  id, column_code: name, column_name: name, column_text: name, column_type: type, source,
  display_order: id, sequence_order: id, stale: false, recode_definitions: [], scale_labels: null, scale_values: null,
}) as unknown as DatasetColumn
const COLUMNS = [column(71, 'Notes', 'manual'), column(72, 'School', 'imported'), column(73, 'Score', 'manual', 'numeric')]

beforeEach(() => {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
  Element.prototype.scrollIntoView = vi.fn()
  vi.clearAllMocks()
  api.getDomainScores.mockResolvedValue({ domain_scores: [], withheld_rating_variables: 0 })
  api.updateValue.mockResolvedValue({})
  api.getData.mockResolvedValue({
    dataset: { id: 1, name: 'Survey', source: null }, columns: COLUMNS, total_rows: 2, offset: 0, limit: 200,
    linked_participants: {}, withheld_rating_columns: 0,
    rows: [1, 2].map(id => ({
      id, participant_id: null, participant_display_name: null, row_identifier: `R${id}`, record_number: null,
      submitted_at: null, found: null,
      values: Object.fromEntries(COLUMNS.map(c => [c.id, { id: id * 100 + c.id, value_text: '4', value_numeric: null }])),
    }) as unknown as DatasetDataRow),
  })
})
afterEach(cleanup)

const cell = (row: number, column: number) =>
  document.querySelectorAll<HTMLTableRowElement>('tr[data-row-id]')[row].cells[2 + column]

/** The page inside a `<main>` that takes focus, as the project layout's does; the first note's editor open. */
async function openEditor(column = 0) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, retry: false } } })}>
      <MemoryRouter initialEntries={['/projects/1/datasets/1']}>
        <main tabIndex={-1}>
          <Routes><Route path="/projects/:projectId/datasets/:datasetId" element={<DatasetView />} /></Routes>
        </main>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await waitFor(() => expect(document.querySelectorAll('tr[data-row-id]')).toHaveLength(2))
  fireEvent.click(cell(0, column))
  const editor = await within(cell(0, column)).findByRole(column === 0 ? 'textbox' : 'spinbutton')
  await waitFor(() => expect(editor).toHaveFocus())
  return editor
}
const closed = () => waitFor(() => expect(screen.queryByLabelText(/^Edit (Notes|Score)$/)).toBeNull())

describe('#2266 — where the keyboard is once the cell editor has closed', () => {
  it('🔴 it stays in the find box that took it, and the cell is saved once', async () => {
    fireEvent.change(await openEditor(), { target: { value: 'five' } })
    const box = screen.getByLabelText('Find in these records')
    act(() => box.focus())
    await closed()
    expect(box).toHaveFocus()
    expect(api.updateValue.mock.calls.map(c => c[3])).toEqual([{ value_text: 'five' }])
  })

  it('…so also when the editor is left with text that is no number, and nothing is saved', async () => {
    const editor = await openEditor(2)
    Object.defineProperty(editor, 'validity', { value: { badInput: true } })
    const box = screen.getByLabelText('Find in these records')
    act(() => box.focus())
    await closed()
    expect(box).toHaveFocus()
    expect(api.updateValue).not.toHaveBeenCalled()
  })

  it('it stays on another cell of the grid', async () => {
    await openEditor()
    act(() => cell(1, 1).focus())
    await closed()
    expect(cell(1, 1)).toHaveFocus()
  })

  it('🔴 a click on the empty page goes to the page itself: back to the cell', async () => {
    await openEditor()
    act(() => screen.getByRole('main').focus())
    await closed()
    expect(cell(0, 0)).toHaveFocus()
  })

  it('nothing took it (the window lost focus): back to the cell', async () => {
    const editor = await openEditor()
    act(() => editor.blur())
    await closed()
    expect(cell(0, 0)).toHaveFocus()
  })

  it('Escape, after an editor that WAS left for the find box: back to the cell', async () => {
    await openEditor()
    act(() => screen.getByLabelText('Find in these records').focus())
    await closed()
    fireEvent.click(cell(0, 0))
    const again = await within(cell(0, 0)).findByRole('textbox')
    await waitFor(() => expect(again).toHaveFocus())
    fireEvent.keyDown(again, { key: 'Escape' })
    await closed()
    expect(cell(0, 0)).toHaveFocus()
  })
})
