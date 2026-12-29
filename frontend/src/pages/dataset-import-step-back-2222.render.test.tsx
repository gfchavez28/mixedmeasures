/**
 * #2222, asked of the dataset import — a step back and on again read every file anew: the types
 * chosen went back to the suggested ones, and a column left out (names, an email) came back and was
 * stored. What is asserted is what the import SENDS.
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

vi.setConfig({ testTimeout: 20_000 })  // each case walks the whole wizard twice

const column = (name: string, i: number) => ({
  column_name: name, column_index: i, sample_values: ['1', '2'], unique_count: 2,
  empty_count: 0, empty_percent: 0, na_count: 0, all_numeric: true, avg_text_length: 1,
  suggested_type: 'numeric', suggested_scale_name: null, suggested_scale_labels: null,
  suggested_scale_values: null, suggested_scale_unmatched: null, distinct_numeric_values: [1, 2],
  suggested_column_code: null, suggested_group_code: null, suggested_column_text: name,
  suggested_column_name: null, suggested_demographic_subtype: null, numeric_format: null,
  numeric_min: 1, numeric_max: 2,
})
const reading = (...names: string[]) => ({
  total_rows: 3, sheet_names: null, columns: names.map(column), overlong_records: { count: 0, header_width: names.length, examples: [] },
})

let container: HTMLElement
const add = (selector: string, ...names: string[]) => fireEvent.change(container.querySelector(selector)!, {
  target: { files: names.map(n => new File(['1'], n)) },
})
const press = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }))
async function start(...names: string[]) {
  ({ container } = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/projects/1/datasets/import']}>
        <Routes><Route path="/projects/:projectId/datasets/import" element={<DatasetImport />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  ))
  add('#dataset-file-input', ...names)
  await press('Next')
}
const typeOf = (name: string) => screen.findByRole('combobox', { name: `Column type for ${name}` })

beforeEach(() => {
  Object.values(api).forEach(fn => fn.mockReset())
  api.list.mockResolvedValue({ datasets: [], total: 0 })
  api.import.mockReturnValue(new Promise(() => {}))
  api.preview.mockImplementation(async (_pid: number, file: File) => reading(...(file.name === 'a.csv' ? ['Site', 'Email', 'Q1'] : ['Other'])))
})
afterEach(cleanup)

describe('#2222 — one step back in a dataset import, and on again', () => {
  it('the types chosen stay, and a column left out stays out', async () => {
    await start('a.csv')
    fireEvent.change(await typeOf('Q1'), { target: { value: 'ordinal' } })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Skip Email' }))
    await press('Back')
    await press('Next')
    expect(await typeOf('Q1')).toHaveValue('ordinal')
    expect(screen.getByRole('checkbox', { name: 'Skip Email' })).toBeChecked()
    await press('Import Dataset')
    await waitFor(() => expect(api.import).toHaveBeenCalledTimes(1))
    expect(api.import.mock.calls[0][2].column_configs.map((c: { column_text: string; column_type: string; skip: boolean }) =>
      [c.column_text, c.column_type, c.skip])).toEqual([
      ['Site', 'numeric', false], ['Email', 'numeric', true], ['Q1', 'ordinal', false]])
  })

  it('a file added on the way back is read, and only that one', async () => {
    await start('a.csv')
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Skip Email' }))
    await press('Back')
    add('input[type="file"]', 'b.csv')
    await press('Next')
    await screen.findByRole('button', { name: /b\.csv/ })
    expect(api.preview.mock.calls.map(c => (c[1] as File).name)).toEqual(['a.csv', 'b.csv'])
  })

  it('a file that was refused is read again (control)', async () => {
    api.preview.mockRejectedValueOnce(new Error('The server did not answer.'))
    api.describeColumns.mockRejectedValue(new Error('The server did not answer.'))
    await start('a.csv')
    await screen.findByRole('alert')
    await press('Next')
    expect(await typeOf('Q1')).toHaveValue('numeric')
    expect(api.preview).toHaveBeenCalledTimes(2)
  })
})
