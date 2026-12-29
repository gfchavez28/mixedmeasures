/**
 * #2225 — a cell whose save failed took its old value back without a word, and what was typed was gone.
 *
 * 🔴 The message library is the REAL one. While the page gave a cell's messages one id, sonner's removal
 * of the last message (a frame after it is dismissed, 200 ms after it is closed) took the next one with
 * it, so a save refused at once left no message: the same fault again, and a mocked `toast` cannot see it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'
import { toast } from 'sonner'
import { ApiError } from '@/lib/api/client'
import type { DatasetColumn, DatasetDataRow } from '@/lib/api'

const api = vi.hoisted(() => ({ getData: vi.fn(), recordList: vi.fn(), getDomainScores: vi.fn(), updateValue: vi.fn() }))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    DATASET_PAGE_SIZE: 3,
    datasetsApi: { ...actual.datasetsApi, ...api },
    domainsApi: { ...actual.domainsApi, list: vi.fn(async () => ({ domains: [] })) },
  }
})
vi.mock('@/layouts/ProjectLayout', () => ({ useProjectLayout: () => ({ projectId: 1, setBreadcrumbLabel: () => {} }) }))
vi.mock('@/hooks/useBlindScope', () => ({ useBlindScope: () => ({ coderScope: undefined, scopeReady: true }) }))
vi.mock('@/lib/theme-context', () => ({ useTheme: () => ({ isDark: false }) }))

import DatasetView from './DatasetView'
import { ThemedToaster } from '@/components/ThemedToaster'

vi.setConfig({ testTimeout: 20_000 })

const NOTES = 7001
const column = {
  id: NOTES, column_code: 'Notes', column_name: 'Notes', column_text: 'Notes', column_type: 'nominal', source: 'manual',
  display_order: 1, sequence_order: 1, stale: false, recode_definitions: [], scale_labels: null, scale_values: null,
} as unknown as DatasetColumn
let stored: string[]
const refuse = () => Promise.reject(new ApiError(500, {}, {}))
const save = (_p: number, _d: number, cell: number, body: { value_text: string | null }) => {
  stored[cell - 10] = body.value_text ?? ''
  return Promise.resolve({})
}

beforeEach(() => {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
  Element.prototype.scrollIntoView = vi.fn()
  vi.clearAllMocks()
  stored = ['four', 'five', 'six']
  api.getDomainScores.mockResolvedValue({ domain_scores: [], withheld_rating_variables: 0 })
  api.getData.mockImplementation(async (_p: number, _d: number, page: { offset: number }) => ({
    dataset: { id: 1, name: 'Survey', source: null }, columns: [column], total_rows: stored.length, offset: page.offset, limit: 3,
    linked_participants: {}, withheld_rating_columns: 0,
    rows: stored.map((text, i) => ({
      id: i + 1, participant_id: null, participant_display_name: null, row_identifier: ['Ana', 'Ben', 'Cy', 'Di'][i],
      record_number: null, submitted_at: null, found: null, values: { [NOTES]: { id: 10 + i, value_text: text, value_numeric: null } },
    }) as unknown as DatasetDataRow).slice(page.offset, page.offset + 3),
  }))
  api.updateValue.mockImplementation(refuse)
})
afterEach(async () => { act(() => { toast.dismiss() }); await rest(300); cleanup() })

function open() {
  const page = (shown: boolean) => (
    <QueryClientProvider client={client}>
      <ThemedToaster />
      <MemoryRouter initialEntries={['/projects/1/datasets/1']}>
        <Routes><Route path="/projects/:projectId/datasets/:datasetId" element={shown ? <DatasetView /> : <p>elsewhere</p>} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000, retry: false } } })
  const drawn = render(page(true))
  return { leave: () => drawn.rerender(page(false)) }
}
const cells = () => [...document.querySelectorAll<HTMLTableRowElement>('tr[data-row-id]')].map(r => r.cells[2])
async function type(row: number, value: string) {
  await waitFor(() => expect(cells()).toHaveLength(3))
  fireEvent.click(cells()[row])
  const input = await within(cells()[row]).findByRole('textbox')
  fireEvent.change(input, { target: { value } })
  fireEvent.keyDown(input, { key: 'Enter' })
}
/** Longer than sonner takes to remove a message (200 ms, or a frame). */
const rest = (ms = 350) => act(() => new Promise<void>(resolve => { setTimeout(resolve, ms) }))
const messages = () => [...document.querySelectorAll('[data-sonner-toast]')].map(t => t.querySelector('[data-description]')?.textContent)
const tryAgain = () => fireEvent.click(screen.getByRole('button', { name: 'Try again' }))

describe('#2225 — a cell that was not saved', () => {
  it('the old value is back, and a message holds the words and names the cell; it stays', async () => {
    open()
    await type(0, 'seventy-seven')
    await waitFor(() => expect(messages()).toEqual(['You entered “seventy-seven” for Notes, record Ana.']))
    expect(document.querySelector('[data-sonner-toast]')).toHaveTextContent('Something went wrong. Please try again.')
    expect(cells()[0]).toHaveTextContent('four')
    await rest(4500)  // past sonner's own four seconds
    expect(messages()).toHaveLength(1)
  })

  it('the old value is back though nothing can be read again: the engine has stopped', async () => {
    open()
    await waitFor(() => expect(cells()).toHaveLength(3))
    api.getData.mockReturnValue(new Promise(() => {}))
    await type(0, 'seventy-seven')
    await waitFor(() => expect(messages()).toHaveLength(1))
    expect(cells()[0]).toHaveTextContent('four')
  })

  it('leaves the next cell open, with the keyboard in it', async () => {
    open()
    await type(0, 'seventy-seven')
    await waitFor(() => expect(messages()).toHaveLength(1))
    await waitFor(() => expect(within(cells()[1]).getByRole('textbox')).toHaveFocus())
    await rest()
    expect(within(cells()[1]).getByRole('textbox')).toHaveFocus()
    expect(document.activeElement).toHaveValue('five')
  })

  it('Try again sends the same words, and the message goes once they are saved', async () => {
    open()
    await type(0, 'seventy-seven')
    await waitFor(() => expect(messages()).toHaveLength(1))
    api.updateValue.mockImplementation(save)
    tryAgain()
    await waitFor(() => expect(cells()[0]).toHaveTextContent('seventy-seven'))
    expect(stored).toEqual(['seventy-seven', 'five', 'six'])
    await waitFor(() => expect(messages()).toEqual([]))
  })

  it('🔴 Try again refused AT ONCE, twice: the words are still there', async () => {
    open()
    await type(0, 'seventy-seven')
    await waitFor(() => expect(messages()).toHaveLength(1))
    for (let i = 0; i < 2; i++) {
      tryAgain()
      await rest()
      expect(messages()).toEqual(['You entered “seventy-seven” for Notes, record Ana.'])
    }
  })

  it('two cells, two messages', async () => {
    open()
    await type(0, 'first')
    await type(1, 'second')
    await waitFor(() => expect(messages()).toHaveLength(2))
    expect(messages().sort()).toEqual([
      'You entered “first” for Notes, record Ana.', 'You entered “second” for Notes, record Ben.'])
  })

  it('newer words in the same cell take the message away: the older ones must not go back over them', async () => {
    open()
    await type(0, 'first')
    await waitFor(() => expect(messages()).toHaveLength(1))
    api.updateValue.mockImplementation(save)
    await type(0, 'second')
    await waitFor(() => expect(messages()).toEqual([]))
    expect(stored[0]).toBe('second')
  })

  it('an older save that fails after newer words were sent says nothing', async () => {
    let refuseFirst!: () => void
    api.updateValue.mockImplementationOnce(() => new Promise((_ok, no) => { refuseFirst = () => no(new ApiError(500, {}, {})) }))
    open()
    await type(0, 'first')
    await waitFor(() => expect(api.updateValue).toHaveBeenCalledTimes(1))
    api.updateValue.mockImplementation(save)
    await type(0, 'second')
    await waitFor(() => expect(stored[0]).toBe('second'))
    act(() => refuseFirst())
    await rest()
    expect(messages()).toEqual([])
    expect(cells()[0]).toHaveTextContent('second')
  })

  it('a cell left as it was is not sent, so nothing is said', async () => {
    open()
    await type(0, 'four')
    await rest()
    expect(api.updateValue).not.toHaveBeenCalled()
    expect(messages()).toEqual([])
  })

  it('🔴 Try again pressed while the same cell is open sends the words alone, never the old value beside them', async () => {
    open()
    await type(0, 'seventy-seven')
    await waitFor(() => expect(messages()).toHaveLength(1))
    api.updateValue.mockClear()
    api.updateValue.mockImplementation(save)
    fireEvent.click(cells()[0])
    const box = await within(cells()[0]).findByRole('textbox')
    fireEvent.blur(box)  // the press on the message takes the keyboard out of the cell first
    tryAgain()
    await waitFor(() => expect(cells()[0]).toHaveTextContent('seventy-seven'))
    expect(api.updateValue.mock.calls.map(c => c[3])).toEqual([{ value_text: 'seventy-seven' }])
  })

  it('a save that fails once the next page of records is shown leaves that page alone', async () => {
    stored = ['four', 'five', 'six', 'seven']
    let refuseIt!: () => void
    api.updateValue.mockImplementation(() => new Promise((_ok, no) => { refuseIt = () => no(new ApiError(500, {}, {})) }))
    open()
    await type(0, 'seventy-seven')
    await waitFor(() => expect(api.updateValue).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(cells().map(c => c.textContent)).toEqual(['seven']))
    api.getData.mockReturnValue(new Promise(() => {}))  // so that no refetch covers it up
    act(() => refuseIt())
    await waitFor(() => expect(messages()).toHaveLength(1))
    expect(cells().map(c => c.textContent)).toEqual(['seven'])
  })

  it('Try again from the next page of records, refused: the message still names the cell', async () => {
    stored = ['four', 'five', 'six', 'seven']
    open()
    await type(0, 'seventy-seven')
    await waitFor(() => expect(messages()).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(cells()).toHaveLength(1))
    tryAgain()
    await rest()
    expect(messages()).toEqual(['You entered “seventy-seven” for Notes, record Ana.'])
    expect(cells()[0]).toHaveTextContent('seven')
  })

  it('Try again still works from another page of the app', async () => {
    const { leave } = open()
    await type(0, 'seventy-seven')
    await waitFor(() => expect(messages()).toHaveLength(1))
    leave()
    expect(screen.getByText('elsewhere')).toBeInTheDocument()
    api.updateValue.mockImplementation(save)
    tryAgain()
    await waitFor(() => expect(stored[0]).toBe('seventy-seven'))
  })
})
