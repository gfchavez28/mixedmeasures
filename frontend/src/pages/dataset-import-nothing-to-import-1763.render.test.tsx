/**
 * #1763 IW-11 — *Import Dataset* with every column skipped.
 *
 * The controls round drove it: ticking Skip on all three columns read
 * "0 columns from 3 columns (3 skipped)" and *Import Dataset* stayed enabled; the
 * import then created a dataset of records with no variables. The button is off
 * now, the reason is beside the counts, and un-skipping one column turns it back on.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'

const api = vi.hoisted(() => ({
  list: vi.fn(),
  preview: vi.fn(),
  import: vi.fn(),
  describeColumns: vi.fn(),
}))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, datasetsApi: { ...actual.datasetsApi, ...api } }
})
vi.mock('@/lib/participant-snapshot', () => ({
  projectHadParticipants: vi.fn().mockResolvedValue(false),
}))
vi.mock('@/layouts/ProjectLayout', () => ({
  useProjectLayout: () => ({ setBreadcrumbLabel: () => {} }),
}))

import DatasetImport, { everyColumnSkipped, type FileConfig } from './DatasetImport'

const column = (index: number, name: string) => ({
  column_name: name, column_index: index, sample_values: ['3'], unique_count: 5,
  empty_count: 0, empty_percent: 0, na_count: 0, all_numeric: true,
  avg_text_length: 1, suggested_type: 'numeric', suggested_scale_name: null,
  suggested_scale_labels: null, suggested_scale_values: null, suggested_scale_unmatched: null,
  distinct_numeric_values: null, suggested_column_code: null, suggested_group_code: null,
  suggested_column_text: name, suggested_column_name: null,
  suggested_demographic_subtype: null, numeric_format: null,
  numeric_min: 1, numeric_max: 5,
})

const SENTENCE = 'Every column is skipped, so there is nothing to import. Keep at least one column.'

beforeEach(() => {
  Object.values(api).forEach(fn => fn.mockReset())
  api.list.mockResolvedValue({ datasets: [], total: 0 })
  api.preview.mockResolvedValue({
    total_rows: 4,
    columns: [column(0, 'a'), column(1, 'b'), column(2, 'c')],
    sheet_names: null,
    overlong_records: { count: 0, header_width: 3, examples: [] },
  })
})
afterEach(cleanup)

async function openConfigure() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const { container } = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/projects/1/datasets/import']}>
        <Routes><Route path="/projects/:projectId/datasets/import" element={<DatasetImport />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  fireEvent.change(container.querySelector('#dataset-file-input')!, {
    target: { files: [new File(['a,b,c\n1,2,3\n'], 'small.csv')] },
  })
  fireEvent.click(await screen.findByRole('button', { name: 'Next' }))
  return screen.findByRole('button', { name: 'Import Dataset' })
}

describe('#1763 IW-11 — nothing to import', () => {
  it('skipping every column turns Import off and says why; keeping one turns it back on', async () => {
    const importButton = await openConfigure()
    // The positive control: with columns kept, the button acts and nothing is said.
    expect(importButton).toBeEnabled()
    expect(screen.queryByText(SENTENCE)).not.toBeInTheDocument()

    for (const name of ['a', 'b', 'c']) {
      fireEvent.click(screen.getByRole('checkbox', { name: `Skip ${name}` }))
    }
    expect(screen.getByRole('button', { name: 'Import Dataset' })).toBeDisabled()
    expect(screen.getByText(SENTENCE)).toHaveAttribute('role', 'status')

    fireEvent.click(screen.getByRole('checkbox', { name: 'Skip b' }))
    expect(screen.getByRole('button', { name: 'Import Dataset' })).toBeEnabled()
    expect(screen.queryByText(SENTENCE)).not.toBeInTheDocument()
  })
})

describe('#1763 (review) — a column the wizard skipped itself can be kept', () => {
  it('unticking a platform-metadata column gives it a real type, so it imports and Import turns on', async () => {
    // The fix's review found it: a column the wizard auto-skips is TYPED Skip, so
    // unticking it changed nothing — still dropped, and with every other column
    // skipped the new sentence's "Keep at least one column" could not be followed.
    api.preview.mockResolvedValue({
      total_rows: 4,
      columns: [{ ...column(0, 'StartDate'), suggested_type: 'skip' }],
      sheet_names: null,
      overlong_records: { count: 0, header_width: 1, examples: [] },
    })
    const importButton = await openConfigure()
    expect(importButton).toBeDisabled()
    expect(screen.getByText(SENTENCE)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('checkbox', { name: 'Skip StartDate' }))
    expect(screen.getByRole('button', { name: 'Import Dataset' })).toBeEnabled()
    expect(screen.queryByText(SENTENCE)).not.toBeInTheDocument()
    // The picker shows the type the column will import as — one it offers.
    expect(screen.getByRole('combobox', { name: 'Column type for StartDate' })).toHaveValue('nominal')
    expect(screen.getByText(/1 column from 1 column/)).toBeInTheDocument()
  })
})

describe('everyColumnSkipped', () => {
  const base = (over: Partial<FileConfig>): FileConfig => ({
    preview: null, previewColumns: [], skippedIndices: new Set(), typeOverrides: {},
    subtypeOverrides: {}, datasetName: 'x', datasetDescription: '', datasetSource: '',
    previewError: null, sheetName: null, linkParticipants: false, linkFileColumn: null,
    labelsByFileColumn: {}, columnChoice: null, sourceColumnIndices: null, ...over,
  } as FileConfig)
  const cols = [column(0, 'a'), column(1, 'b')] as unknown as FileConfig['previewColumns']

  it('counts a column typed Skip as skipped, like the server', () => {
    expect(everyColumnSkipped(base({ previewColumns: cols, skippedIndices: new Set([0]), typeOverrides: { 1: 'skip' } }))).toBe(true)
    expect(everyColumnSkipped(base({ previewColumns: cols, skippedIndices: new Set([0]) }))).toBe(false)
  })

  it('a file with no columns read yet is not "every column skipped"', () => {
    expect(everyColumnSkipped(base({ previewColumns: [] }))).toBe(false)
  })
})
