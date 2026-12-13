/**
 * #1906 — a dataset's three pages (Data, Variables, Append) say when their address
 * names no dataset: an id that is not a number, or a dataset the server answers 404
 * for. Before: `/datasets/12abc` opened dataset 12 (`parseInt`); a non-number drew
 * the Variables view's Data/Variables links to `/datasets/NaN` around an empty list,
 * the Data view said "Failed to load dataset data" about a request it never made,
 * and Append drew its whole wizard.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { ReactElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'
import { ApiError } from '@/lib/api/client'

const api = vi.hoisted(() => ({ get: vi.fn(), getData: vi.fn(), listColumns: vi.fn() }))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, datasetsApi: { ...actual.datasetsApi, ...api } }
})
vi.mock('@/layouts/ProjectLayout', () => ({
  useProjectLayout: () => ({ projectId: 1, setBreadcrumbLabel: () => {} }),
}))
vi.mock('@/hooks/useBlindScope', () => ({
  useBlindScope: () => ({ coderScope: undefined, scopeReady: true }),
}))

import AppendImport from './AppendImport'
import DatasetView from './DatasetView'
import RecodeWorkbench from './RecodeWorkbench'

const PAGES: { name: string; route: string; suffix: string; el: () => ReactElement }[] = [
  { name: 'Data', route: 'datasets/:datasetId', suffix: '', el: () => <DatasetView /> },
  { name: 'Variables', route: 'datasets/:datasetId/variables', suffix: '/variables', el: () => <RecodeWorkbench /> },
  { name: 'Append', route: 'datasets/:datasetId/append', suffix: '/append', el: () => <AppendImport /> },
]

function renderAt(page: (typeof PAGES)[number], segment: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[`/projects/1/datasets/${segment}${page.suffix}`]}>
        <Routes>
          <Route path={`/projects/:projectId/${page.route}`} element={page.el()} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const notFound = () => new ApiError(404, { detail: 'Dataset not found' }, {})
const serverFault = () => new ApiError(500, {}, {})

// jsdom's Storage proxy is uneven under this config (the ObservationWorkbench.test
// shim); the Variables view's panel layout persists through it.
let store: Record<string, string> = {}
beforeEach(() => {
  // The Variables view's resizable panels measure through it; jsdom has none.
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
  store = {}
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => (k in store ? store[k] : null),
      setItem: (k: string, v: string) => { store[k] = String(v) },
      removeItem: (k: string) => { delete store[k] },
      clear: () => { store = {} },
    },
  })
  Object.values(api).forEach(fn => fn.mockReset())
})
afterEach(cleanup)

describe.each(PAGES)('the dataset $name page (#1906)', (page) => {
  it('an id that is not a number: the sentence and the way back, and nothing is read', async () => {
    renderAt(page, '12abc')
    expect(await screen.findByRole('alert')).toHaveTextContent('This address does not name a dataset.')
    expect(screen.getByRole('link', { name: 'Back to Datasets' })).toHaveAttribute('href', '/projects/1/datasets')
    // `parseInt` read this as dataset 12 and asked for it.
    expect(api.get).not.toHaveBeenCalled()
    expect(api.getData).not.toHaveBeenCalled()
    expect(api.listColumns).not.toHaveBeenCalled()
    expect(screen.queryByRole('link', { name: /^Variables/ })).toBeNull()
  })

  it('a 404: the dataset is not there', async () => {
    api.get.mockRejectedValue(notFound())
    api.getData.mockRejectedValue(notFound())
    api.listColumns.mockRejectedValue(notFound())
    renderAt(page, '12')
    expect(await screen.findByText('This dataset could not be found. It may have been deleted.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Back to Datasets' })).toBeInTheDocument()
  })

  it('a server fault is not called "not found" (the positive control)', async () => {
    api.get.mockRejectedValue(serverFault())
    api.getData.mockRejectedValue(serverFault())
    api.listColumns.mockRejectedValue(serverFault())
    renderAt(page, '12')
    // Each page's own reading of a fault: Data says the load failed; Variables and
    // Append draw their page (the strip, the wizard) around whatever did not load.
    const own = page.name === 'Data'
      ? await screen.findByText('Failed to load dataset data')
      : page.name === 'Variables'
        ? await screen.findByRole('link', { name: /^Data/ })
        : await screen.findByRole('button', { name: 'Select File' })
    expect(own).toBeInTheDocument()
    expect(screen.queryByText(/could not be found|does not name/)).toBeNull()
  })
})
