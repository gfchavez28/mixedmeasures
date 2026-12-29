/**
 * #2228 — in a file over the size limit a researcher chooses columns, labels one, and may go back
 * and choose others. The labels, and the column the records are linked by, were kept by their PLACE
 * among the chosen columns, so they stayed in that place and were stored on whichever variable stood
 * there next. What is asserted is what the import SENDS.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'

const api = vi.hoisted(() => ({ list: vi.fn(), preview: vi.fn(), import: vi.fn(), describeColumns: vi.fn() }))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, datasetsApi: { ...actual.datasetsApi, ...api } }
})
vi.mock('@/lib/participant-snapshot', () => ({ projectHadParticipants: vi.fn().mockResolvedValue(false) }))
vi.mock('@/layouts/ProjectLayout', () => ({ useProjectLayout: () => ({ setBreadcrumbLabel: () => {} }) }))

import DatasetImport from './DatasetImport'

vi.setConfig({ testTimeout: 20_000 })  // each case walks the whole wizard, some of them twice

const FILE = ['PersonID', 'StudentID', 'StaffID', 'Q1', 'Q2', 'Q3']

/** The server's part: `column_index` is a place among the columns it was ASKED for. */
const column = (name: string, i: number) => ({
  column_name: name, column_index: i, sample_values: ['1', '2'], unique_count: 2,
  empty_count: 0, empty_percent: 0, na_count: 0, all_numeric: name.startsWith('Q'), avg_text_length: 1,
  suggested_type: name.startsWith('Q') ? 'numeric' : 'identifier', suggested_scale_name: null,
  suggested_scale_labels: null, suggested_scale_values: null, suggested_scale_unmatched: null,
  distinct_numeric_values: name.startsWith('Q') ? [1, 2] : null, suggested_column_code: null,
  suggested_group_code: null, suggested_column_text: name, suggested_column_name: null,
  suggested_demographic_subtype: null, numeric_format: null, numeric_min: 1, numeric_max: 2,
})

async function choose(...names: string[]) {
  fireEvent.click(await screen.findByRole('button', { name: 'Clear' }))
  for (const n of names) fireEvent.click(screen.getByRole('checkbox', { name: n }))
  fireEvent.click(screen.getByRole('button', { name: /^Continue/ }))
  await screen.findByRole('button', { name: 'Import Dataset' })
}

async function start() {
  const { container } = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/projects/1/datasets/import']}>
        <Routes><Route path="/projects/:projectId/datasets/import" element={<DatasetImport />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  fireEvent.change(container.querySelector('#dataset-file-input')!, { target: { files: [new File(['1'], 'big.csv')] } })
  fireEvent.click(await screen.findByRole('button', { name: 'Next' }))
}

/** Back to the choice of columns: the wizard reads the whole file again, and it is still too large. */
async function backToTheChoice() {
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Next' }))
}

const linkBy = () => screen.getByRole('combobox', { name: 'Identifier column to link by' })

/** Labels the first numbers-only variable on the page, which is Q1 in each case here. */
async function labelQ1() {
  fireEvent.click(screen.getAllByRole('button', { name: 'Add value labels…' })[0])
  fireEvent.change(await screen.findByRole('textbox', { name: 'Label for row 1' }), { target: { value: 'No' } })
  fireEvent.change(screen.getByRole('textbox', { name: 'Label for row 2' }), { target: { value: 'Yes' } })
  fireEvent.click(screen.getByRole('button', { name: 'Apply labels' }))
}

/** What is stored: the variables with labels, and the one the records are linked by. */
async function imported() {
  fireEvent.click(screen.getByRole('button', { name: 'Import Dataset' }))
  await waitFor(() => expect(api.import).toHaveBeenCalledTimes(1))
  const config = api.import.mock.calls[0][2]
  const name = (i: number) => config.column_configs[i].column_text
  return {
    columns: config.column_configs.map((c: { column_text: string }) => c.column_text),
    labelled: Object.fromEntries(config.column_configs
      .filter((c: { cells_are_codes?: boolean }) => c.cells_are_codes)
      .map((c: { column_text: string; scale_labels: string[] }) => [c.column_text, c.scale_labels])),
    linkedBy: name(config.participant_link_column_index),
  }
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  Object.values(api).forEach(fn => fn.mockReset())
  api.list.mockResolvedValue({ datasets: [], total: 0 })
  api.import.mockReturnValue(new Promise(() => {}))
  api.preview.mockImplementation(async (_pid: number, _file: File, _sheet?: string, chosen?: number[]) => {
    if (!chosen) throw new Error('This dataset is over the 4,000,000-value limit.')
    return {
      total_rows: 5, sheet_names: null, columns: chosen.map((c, i) => column(FILE[c], i)),
      overlong_records: { count: 0, header_width: 6, examples: [] },
    }
  })
  api.describeColumns.mockResolvedValue({
    total_rows: 700_000, cells: 4_200_000, max_cells: 4_000_000, sheet_names: null,
    columns: FILE.map((name, i) => ({ column_index: i, column_name: name, sample_values: ['1', '2'] })),
  })
})
afterEach(cleanup)

describe('#2228 — what was set for one variable stays with it when the choice of columns changes', () => {
  it('its place moves: the labels and the link move with it', async () => {
    await start()
    // StaffID stands second here, and third in the file.
    await choose('StudentID', 'StaffID', 'Q1', 'Q2')
    await labelQ1()
    fireEvent.change(linkBy(), { target: { value: '1' } })
    expect(linkBy()).toHaveDisplayValue('StaffID')
    await backToTheChoice()
    await choose('PersonID', 'StudentID', 'StaffID', 'Q1', 'Q3')
    expect(await imported()).toEqual({
      columns: ['PersonID', 'StudentID', 'StaffID', 'Q1', 'Q3'], labelled: { Q1: ['No', 'Yes'] }, linkedBy: 'StaffID',
    })
  })

  it('it is left out: nobody else gets its labels, and the link goes back to the first', async () => {
    await start()
    await choose('PersonID', 'StudentID', 'Q1', 'Q2')
    await labelQ1()
    fireEvent.change(linkBy(), { target: { value: '1' } })
    await backToTheChoice()
    await choose('PersonID', 'StaffID', 'Q2', 'Q3')
    expect(linkBy()).toHaveDisplayValue('PersonID')
    expect(await imported()).toEqual({ columns: ['PersonID', 'StaffID', 'Q2', 'Q3'], labelled: {}, linkedBy: 'PersonID' })
  })

  it('it is left out and chosen again: its labels are still there', async () => {
    await start()
    await choose('PersonID', 'Q1', 'Q2')
    await labelQ1()
    await backToTheChoice()
    await choose('PersonID', 'Q2')
    await backToTheChoice()
    await choose('PersonID', 'Q1', 'Q2')
    expect((await imported()).labelled).toEqual({ Q1: ['No', 'Yes'] })
  })

  it('the same choice again changes nothing (control)', async () => {
    await start()
    await choose('PersonID', 'StudentID', 'Q1', 'Q2')
    await labelQ1()
    fireEvent.change(linkBy(), { target: { value: '1' } })
    await backToTheChoice()
    await choose('PersonID', 'StudentID', 'Q1', 'Q2')
    expect(await imported()).toEqual({
      columns: ['PersonID', 'StudentID', 'Q1', 'Q2'], labelled: { Q1: ['No', 'Yes'] }, linkedBy: 'StudentID',
    })
  })

  it('a label is taken off, and a type that has none drops them, on the variable they are for', async () => {
    await start()
    await choose('StudentID', 'Q1', 'Q2')
    await labelQ1()
    fireEvent.change(screen.getByRole('combobox', { name: 'Column type for Q2' }), { target: { value: 'ordinal' } })
    expect(screen.getByRole('button', { name: /^Value labels \(2\)/ })).toBeInTheDocument()
    fireEvent.change(screen.getByRole('combobox', { name: 'Column type for Q1' }), { target: { value: 'numeric' } })
    expect((await imported()).labelled).toEqual({})
  })
})
