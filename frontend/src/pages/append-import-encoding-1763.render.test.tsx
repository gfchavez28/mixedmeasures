/**
 * #1763 IW-14 — changing Append's *File Encoding* after a refusal re-reads the file.
 *
 * The controls round drove it: a Windows-1252 CSV picked under UTF-8 was refused
 * ("Unable to decode file…"); the selector was then set to Windows-1252 and
 * nothing happened — the alert stayed and the file had to be picked again. The
 * fix's own drive then found the option sent `windows-1252`, a name the server
 * refuses; it sends `cp1252` (the name pin is `test_append_encoding_names_1763.py`).
 *
 * Radix's Select cannot be driven in jsdom, so it is replaced by a native one
 * (the CrossAnalysisPanel blind test's precedent); the page's wiring is what is
 * under test, through the same `onValueChange` the real component calls.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import type { ReactNode } from 'react'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'
import { ApiError } from '@/lib/api/client'

const api = vi.hoisted(() => ({ get: vi.fn(), appendPreview: vi.fn(), appendImport: vi.fn() }))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, datasetsApi: { ...actual.datasetsApi, ...api } }
})
vi.mock('@/layouts/ProjectLayout', () => ({
  useProjectLayout: () => ({ setBreadcrumbLabel: () => {} }),
}))
vi.mock('@/components/ui/select', () => ({
  Select: (p: { value: string; onValueChange: (v: string) => void; children: ReactNode }) => (
    <select aria-label="File Encoding" value={p.value} onChange={e => p.onValueChange(e.target.value)}>
      {p.children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: (p: { children: ReactNode }) => <>{p.children}</>,
  SelectItem: (p: { value: string; children: ReactNode }) => <option value={p.value}>{p.children}</option>,
}))

import AppendImport from './AppendImport'

const DECODE = 'Unable to decode file. Ensure it uses UTF-8 or the specified encoding.'

const PREVIEW = {
  matched_columns: [{ csv_column_name: 'a', csv_column_index: 0, column_id: 5, column_code: null,
    column_text: 'a', column_type: 'numeric', match_method: 'text' }],
  unmatched_csv_columns: [], unmatched_columns: [],
  total_rows: 2, duplicate_count: 0, in_file_duplicate_count: 0,
  preview_rows: [], next_row_id: 'R0003', row_pad_width: 4,
  overlong_records: { count: 0, header_width: 1, examples: [] },
}

beforeEach(() => {
  Object.values(api).forEach(fn => fn.mockReset())
  api.get.mockResolvedValue({ id: 2, name: 'Survey', managed_kind: null })
})
afterEach(cleanup)

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/projects/1/datasets/2/append']}>
        <Routes><Route path="/projects/:projectId/datasets/:datasetId/append" element={<AppendImport />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function pick(container: HTMLElement, file: File) {
  fireEvent.change(container.querySelector('#append-file-input')!, { target: { files: [file] } })
}

describe('#1763 IW-14 — the encoding acts on the refused file', () => {
  it('a refused CSV is read again, in the new encoding, when the encoding changes', async () => {
    api.appendPreview
      .mockRejectedValueOnce(new ApiError(400, { detail: DECODE }, {}))
      .mockResolvedValueOnce(PREVIEW)
    const { container } = renderPage()
    const wave = new File(['a\nCafé\n'], 'append_cp1252.csv')
    pick(container, wave)
    expect(await screen.findByRole('alert')).toHaveTextContent(DECODE)

    fireEvent.change(screen.getByRole('combobox', { name: 'File Encoding' }), { target: { value: 'cp1252' } })
    await waitFor(() => expect(api.appendPreview).toHaveBeenCalledTimes(2))
    // `cp1252`, the server's name: `windows-1252` was refused as unsupported (driven).
    expect(api.appendPreview).toHaveBeenLastCalledWith(1, 2, wave, 'cp1252', undefined)
    // The read succeeded, so the wizard moves on and the alert is gone.
    expect(await screen.findByRole('heading', { level: 2, name: /Step 2 of 3/ })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('with no file held, changing the encoding reads nothing — the positive control for the next pick', async () => {
    api.appendPreview.mockResolvedValue(PREVIEW)
    const { container } = renderPage()
    fireEvent.change(await screen.findByRole('combobox', { name: 'File Encoding' }), { target: { value: 'cp1252' } })
    expect(api.appendPreview).not.toHaveBeenCalled()
    // …and the next pick is read in the encoding chosen.
    pick(container, new File(['a\n1\n'], 'w.csv'))
    await waitFor(() => expect(api.appendPreview).toHaveBeenCalledTimes(1))
    expect(api.appendPreview.mock.calls[0][3]).toBe('cp1252')
  })

  it('an Excel file is not re-read — the server ignores the encoding for it, and the hint says so', async () => {
    api.appendPreview.mockRejectedValueOnce(new ApiError(400, { detail: 'The workbook could not be read.' }, {}))
    const { container } = renderPage()
    pick(container, new File(['x'], 'wave.xlsx'))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    fireEvent.change(screen.getByRole('combobox', { name: 'File Encoding' }), { target: { value: 'cp1252' } })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(api.appendPreview).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Used for CSV files only — Excel and SPSS files carry their own.')).toBeInTheDocument()
  })

  it('an encoding change DURING a read replaces it — the earlier read’s late answer is dropped', async () => {
    // The fix's review: the change was ignored while a read ran, so a refusal
    // landed under a selector already showing the new encoding (Radix fires no
    // change for the same value), or a success showed a Review decoded one way
    // while the import sent the other.
    let resolveFirst!: (v: unknown) => void
    api.appendPreview
      .mockReturnValueOnce(new Promise(r => { resolveFirst = r }))
      .mockRejectedValueOnce(new ApiError(400, { detail: DECODE }, {}))
    const { container } = renderPage()
    pick(container, new File(['a\n1\n'], 'w.csv'))
    await waitFor(() => expect(api.appendPreview).toHaveBeenCalledTimes(1))
    fireEvent.change(screen.getByRole('combobox', { name: 'File Encoding' }), { target: { value: 'cp1252' } })
    await waitFor(() => expect(api.appendPreview).toHaveBeenCalledTimes(2))
    expect(api.appendPreview.mock.calls[1][3]).toBe('cp1252')
    expect(await screen.findByRole('alert')).toHaveTextContent(DECODE)
    // The first read, in UTF-8, answers late — and must not move the wizard on.
    resolveFirst(PREVIEW)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(screen.getByRole('heading', { level: 2, name: /Step 1 of 3/ })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(DECODE)
  })

  it('a file refused for its TYPE is not held, so an encoding change cannot re-read the file before it', async () => {
    api.appendPreview.mockRejectedValueOnce(new ApiError(400, { detail: DECODE }, {}))
    const { container } = renderPage()
    pick(container, new File(['a\n1\n'], 'first.csv'))
    expect(await screen.findByRole('alert')).toHaveTextContent(DECODE)
    pick(container, new File(['x'], 'notes.pdf'))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('notes.pdf'))
    fireEvent.change(screen.getByRole('combobox', { name: 'File Encoding' }), { target: { value: 'cp1252' } })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(api.appendPreview).toHaveBeenCalledTimes(1)
  })
})
