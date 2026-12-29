/**
 * #1235 — the import and the append send the choice the preview ON SCREEN was read with.
 *
 * A preview that leaves two rows out and an import that keeps them would be a new fault, so every
 * test here follows one choice from the box to the request that writes.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'
import { ApiError } from '@/lib/api/client'

const api = vi.hoisted(() => ({
  list: vi.fn(), preview: vi.fn(), import: vi.fn(), describeColumns: vi.fn(),
  get: vi.fn(), appendPreview: vi.fn(), appendImport: vi.fn(),
}))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, datasetsApi: { ...actual.datasetsApi, ...api } }
})
vi.mock('@/lib/participant-snapshot', () => ({ projectHadParticipants: vi.fn().mockResolvedValue(false) }))
vi.mock('@/layouts/ProjectLayout', () => ({ useProjectLayout: () => ({ setBreadcrumbLabel: () => {} }) }))

import DatasetImport from './DatasetImport'
import AppendImport from './AppendImport'

const column = (index: number, text: string, type = 'numeric') => ({
  column_name: text, column_index: index, sample_values: ['3'], unique_count: 5,
  empty_count: 0, empty_percent: 0, na_count: 0, all_numeric: true,
  avg_text_length: 1, suggested_type: type, suggested_scale_name: null,
  suggested_scale_labels: null, suggested_scale_values: null, suggested_scale_unmatched: null,
  distinct_numeric_values: null, suggested_column_code: null, suggested_group_code: null,
  suggested_column_text: text, suggested_column_name: null,
  suggested_demographic_subtype: null, numeric_format: null, numeric_min: 1, numeric_max: 5,
})
const headings = (left_out: boolean) => ({
  source: 'qualtrics', count: 2, left_out, sample: ['Start Date'], names_columns: left_out,
})
const LEFT_OUT = {
  total_rows: 40, columns: [column(0, 'What is your age?'), column(1, 'Why?')], extra_heading_rows: headings(true),
}
const KEPT = {
  total_rows: 42, columns: [column(0, 'Q1', 'open_text'), column(1, 'Q2', 'skip')], extra_heading_rows: headings(false),
}

function renderImport() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const { container } = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/projects/1/datasets/import']}>
        <Routes><Route path="/projects/:projectId/datasets/import" element={<DatasetImport />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return (...files: File[]) => fireEvent.change(container.querySelector('#dataset-file-input')!, { target: { files } })
}
async function openConfigure(...files: File[]) {
  renderImport()(...files)
  fireEvent.click(await screen.findByRole('button', { name: 'Next' }))
  await screen.findByRole('button', { name: /^Import/ })
}
const file = (name = 'survey.csv') => new File(['Q1,Q2\n'], name)
const importBox = () => screen.getByRole('checkbox', { name: 'Import these rows as records' })
const imported = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Import Dataset' }))
  await waitFor(() => expect(api.import).toHaveBeenCalled())
  return api.import.mock.calls[0][2]
}

beforeEach(() => {
  Object.values(api).forEach(fn => fn.mockReset())
  api.list.mockResolvedValue({ datasets: [], total: 0 })
  api.get.mockResolvedValue({ id: 2, name: 'Survey', managed_kind: null })
  api.import.mockReturnValue(new Promise(() => {}))
  api.appendImport.mockReturnValue(new Promise(() => {}))
})
afterEach(cleanup)

describe('Import', () => {
  it('leaves the rows out unless asked', async () => {
    api.preview.mockResolvedValue(LEFT_OUT)
    await openConfigure(file())
    expect(screen.getByText('40 records')).toBeInTheDocument()
    expect((await imported()).keep_heading_rows).toBe(false)
  })

  it('ticked: reads the file again, shows that reading, and imports it', async () => {
    api.preview.mockResolvedValueOnce(LEFT_OUT).mockResolvedValueOnce(KEPT)
    const survey = file()
    await openConfigure(survey)
    fireEvent.click(importBox())
    expect(await screen.findByText('42 records')).toBeInTheDocument()
    expect(api.preview).toHaveBeenLastCalledWith(1, survey, undefined, undefined, true)
    expect((await imported()).keep_heading_rows).toBe(true)
  })

  it('a reading that fails leaves the box, the count and the import as they were', async () => {
    api.preview.mockResolvedValueOnce(LEFT_OUT).mockRejectedValueOnce(new ApiError(400, { detail: 'No.' }, {}))
    await openConfigure(file())
    fireEvent.click(importBox())
    expect(await screen.findByRole('alert')).toHaveTextContent('No.')
    await waitFor(() => expect(importBox()).not.toBeChecked())
    expect(screen.getByText('40 records')).toBeInTheDocument()
    expect((await imported()).keep_heading_rows).toBe(false)
  })

  it('keeps what the researcher chose for the columns, and skips only a column newly called metadata', async () => {
    api.preview.mockResolvedValueOnce(LEFT_OUT).mockResolvedValueOnce(KEPT)
    await openConfigure(file())
    fireEvent.change(screen.getByLabelText('Column type for What is your age?'), { target: { value: 'ordinal' } })
    fireEvent.click(importBox())
    await screen.findByText('42 records')
    const configs = (await imported()).column_configs
    expect(configs[0]).toMatchObject({ column_type: 'ordinal', skip: false })
    expect(configs[1]).toMatchObject({ skip: true })
  })

  it('says it on a closed file’s own line, where the notice is out of sight', async () => {
    api.preview.mockResolvedValue(LEFT_OUT)
    await openConfigure(file('a.csv'), file('b.csv'))
    const closed = screen.getByRole('button', { name: /b\.csv/ })
    expect(closed).toHaveAttribute('aria-expanded', 'false')
    expect(within(closed).getByText('40 records, 2 heading rows left out')).toBeInTheDocument()
  })

  it('sends a chosen set of columns to the second reading too, and drops it with the worksheet', async () => {
    const book = { ...LEFT_OUT, sheet_names: ['Wave 1', 'Wave 2'] }
    api.preview
      .mockRejectedValueOnce(new ApiError(400, { detail: 'over the cap' }, {}))
      .mockResolvedValueOnce(book)
      .mockResolvedValueOnce({ ...KEPT, sheet_names: book.sheet_names })
      .mockResolvedValueOnce(book)
    api.describeColumns.mockResolvedValue({
      columns: ['A', 'B', 'C'].map((column_name, column_index) => ({ column_index, column_name, sample_values: [] })),
      total_rows: 100, cells: 300, max_cells: 250,
    })
    const workbook = file('waves.xlsx')
    renderImport()(workbook)
    fireEvent.click(await screen.findByRole('button', { name: 'Next' }))
    fireEvent.click(await screen.findByRole('checkbox', { name: 'A' })) // they start ticked
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findByRole('button', { name: 'Import Dataset' })
    fireEvent.click(importBox())
    await screen.findByText('42 records')
    expect(api.preview).toHaveBeenLastCalledWith(1, workbook, undefined, [1, 2], true)

    // #2109: another sheet is read whole. Narrowed to the first sheet's choice, its import would put every type on the
    // wrong column.
    fireEvent.change(screen.getByLabelText('Worksheet'), { target: { value: 'Wave 2' } })
    await screen.findByText('40 records')
    const sent = await imported()
    expect(sent).toMatchObject({ sheet_name: 'Wave 2', source_column_indices: null, keep_heading_rows: false })
  })
})

describe('Append', () => {
  const appendPreview = (left_out: boolean) => ({
    matched_columns: [{ csv_column_name: 'Q1', csv_column_index: 0, column_id: 5, column_code: 'Q1',
      column_text: 'What is your age?', column_type: 'numeric', match_method: 'code' }],
    unmatched_csv_columns: [], unmatched_columns: [],
    total_rows: left_out ? 12 : 14, duplicate_count: 0, in_file_duplicate_count: 0,
    preview_rows: [], next_row_id: 'R0041', row_pad_width: 4, extra_heading_rows: headings(left_out),
  })
  const box = () => screen.getByRole('checkbox', { name: 'Append these rows as records' })

  async function review(chosen: File) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { container } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/projects/1/datasets/2/append']}>
          <Routes><Route path="/projects/:projectId/datasets/:datasetId/append" element={<AppendImport />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    fireEvent.change(container.querySelector('#append-file-input')!, { target: { files: [chosen] } })
    await screen.findByText('12 records in the file')
  }

  it('leaves the rows out unless asked, and appends what the page shows', async () => {
    api.appendPreview.mockResolvedValueOnce(appendPreview(true)).mockResolvedValueOnce(appendPreview(false))
    const wave = file('wave2.csv')
    await review(wave)
    expect(box()).not.toBeChecked()
    fireEvent.click(box())
    expect(await screen.findByText('14 records in the file')).toBeInTheDocument()
    expect(api.appendPreview).toHaveBeenLastCalledWith(1, 2, wave, undefined, true)
    fireEvent.click(await screen.findByRole('button', { name: 'Append 14 Responses' }))
    await waitFor(() => expect(api.appendImport).toHaveBeenCalled())
    expect(api.appendImport.mock.calls[0][3].keep_heading_rows).toBe(true)
  })

  it('appends nothing while the file is read again: the page still shows the old reading', async () => {
    api.appendPreview.mockResolvedValueOnce(appendPreview(true)).mockReturnValueOnce(new Promise(() => {}))
    await review(file('wave2.csv'))
    fireEvent.click(box())
    const append = screen.getByRole('button', { name: 'Append 12 Responses' })
    await waitFor(() => expect(append).toHaveAttribute('aria-disabled', 'true'))
    fireEvent.click(append)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(api.appendImport).not.toHaveBeenCalled()
  })
})
