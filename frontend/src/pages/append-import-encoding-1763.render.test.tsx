/**
 * #1763 IW-14, ended by #1233 — Append has no *File Encoding* list, and says when a file was
 * read as Windows text.
 *
 * The list's *Windows-1252* never worked, and once it did it asked a researcher something the
 * app can work out. What its fix found is kept: only the LATEST read may answer (a second file
 * can still be dropped while the first is being read), and a file refused for its type is not
 * held under the alert about it.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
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

import AppendImport from './AppendImport'

const REFUSED = 'The letters in this file could not be read. Save the original as CSV UTF-8 and choose that file.'

const preview = (records: number, words: string[] = []) => ({
  matched_columns: [{ csv_column_name: 'a', csv_column_index: 0, column_id: 5, column_code: null,
    column_text: 'a', column_type: 'numeric', match_method: 'text' }],
  unmatched_csv_columns: [], unmatched_columns: [],
  total_rows: records, duplicate_count: 0, in_file_duplicate_count: 0,
  preview_rows: [], next_row_id: 'R0003', row_pad_width: 4,
  overlong_records: { count: 0, header_width: 1, examples: [] },
  words_to_check: words,
})

beforeEach(() => {
  Object.values(api).forEach(fn => fn.mockReset())
  api.get.mockResolvedValue({ id: 2, name: 'Survey', managed_kind: null })
})
afterEach(cleanup)

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const { container } = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/projects/1/datasets/2/append']}>
        <Routes><Route path="/projects/:projectId/datasets/:datasetId/append" element={<AppendImport />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return (file: File) =>
    fireEvent.change(container.querySelector('#append-file-input')!, { target: { files: [file] } })
}

const csv = (name: string) => new File(['a\n1\n'], name)
const review = () => screen.findByRole('heading', { level: 2, name: /Step 2 of 3/ })

describe('Append reads a file without asking how it was written', () => {
  it('offers no encoding, and sends the file and nothing about one', async () => {
    api.appendPreview.mockResolvedValue(preview(2))
    const pick = renderPage()
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
    expect(screen.queryByText(/encoding/i)).not.toBeInTheDocument()
    const file = csv('wave2.csv')
    pick(file)
    await review()
    // The fourth is the worksheet: an encoding left in its place would be read as one. The fifth is #1235's.
    expect(api.appendPreview).toHaveBeenCalledWith(1, 2, file, undefined, false)
    expect(screen.queryByRole('note')).not.toBeInTheDocument()
  })

  it('shows the words to check on Review when the file was read as Windows text', async () => {
    api.appendPreview.mockResolvedValue(preview(2, ['Zoë’s']))
    renderPage()(csv('wave2.csv'))
    await review()
    expect(screen.getByRole('note')).toHaveTextContent('This file was read as Windows text. Check these words: Zoë’s')
  })

  it('a file dropped DURING a read replaces it — the earlier read’s late answer is dropped', async () => {
    let answerFirst!: (v: unknown) => void
    api.appendPreview
      .mockReturnValueOnce(new Promise(r => { answerFirst = r }))
      .mockRejectedValueOnce(new ApiError(400, { detail: REFUSED }, {}))
    const pick = renderPage()
    pick(csv('first.csv'))
    await waitFor(() => expect(api.appendPreview).toHaveBeenCalledTimes(1))
    pick(csv('second.csv'))
    expect(await screen.findByRole('alert')).toHaveTextContent(`“second.csv”: ${REFUSED}`)
    // The first file answers late, and must not move the wizard on under the second's name.
    answerFirst(preview(2))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(screen.getByRole('heading', { level: 2, name: /Step 1 of 3/ })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('“second.csv”')
  })

  it('a file refused for its TYPE stops a read under way, so the earlier file cannot answer', async () => {
    let answerFirst!: (v: unknown) => void
    api.appendPreview.mockReturnValueOnce(new Promise(r => { answerFirst = r }))
    const pick = renderPage()
    pick(csv('first.csv'))
    await waitFor(() => expect(api.appendPreview).toHaveBeenCalledTimes(1))
    pick(new File(['x'], 'notes.pdf'))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('notes.pdf'))
    answerFirst(preview(2))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(screen.getByRole('heading', { level: 2, name: /Step 1 of 3/ })).toBeInTheDocument()
    expect(api.appendPreview).toHaveBeenCalledTimes(1)
  })
})
