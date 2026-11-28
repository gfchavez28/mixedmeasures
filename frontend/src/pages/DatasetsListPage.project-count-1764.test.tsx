/**
 * #1764 OT-3, found by its review — the two doors on the Datasets list that CREATE a
 * dataset (*Blank table* and *Add participant table*) refreshed `['datasets', pid]` but
 * not `['project', pid]`, whose `dataset_count` the rail shows and — since OT-3 — the
 * Export dialog reads to switch its two dataset files off. So on an empty project, a
 * participant table made and Export opened inside the 60 s cache window: both boxes off,
 * "This project has no datasets yet." (Reasoned by the review; the delete door and the
 * import wizard already refreshed it.)
 *
 * The harness is `source-delete-forget-cache.render.test.tsx`'s: the app's 60 s
 * staleTime, and an observer holding `['project', 1]` ACTIVE as the layout does.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'

const api = vi.hoisted(() => ({
  listDatasets: vi.fn(), create: vi.fn(), createParticipantsDataset: vi.fn(),
}))
vi.mock('@/lib/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
  return {
    ...actual,
    datasetsApi: {
      ...actual.datasetsApi,
      list: (...a: unknown[]) => api.listDatasets(...a),
      create: (...a: unknown[]) => api.create(...a),
      createParticipantsDataset: (...a: unknown[]) => api.createParticipantsDataset(...a),
    },
    domainsApi: { ...actual.domainsApi, list: () => Promise.resolve({ domains: [] }) },
    textCodingApi: { ...actual.textCodingApi, columns: () => Promise.resolve({ columns: [] }) },
  }
})
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))
vi.mock('@/layouts/ProjectLayout', () => ({
  useProjectLayout: () => ({ projectId: 1, openCodebook: vi.fn() }),
}))

import DatasetsListPage from './DatasetsListPage'

afterEach(() => { cleanup(); Object.values(api).forEach(f => f.mockReset()) })

function renderWithProjectObserved() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 60_000 }, mutations: { retry: false } },
  })
  qc.setQueryData(['project', 1], { id: 1, dataset_count: 0 })
  const unsubscribe = new QueryObserver(qc, {
    queryKey: ['project', 1],
    queryFn: () => Promise.resolve({ id: 1, dataset_count: 1 }),
  }).subscribe(() => {})
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter><DatasetsListPage /></MemoryRouter>
    </QueryClientProvider>,
  )
  return { qc, unsubscribe }
}

const created = { id: 7, name: 'Departments', source: null, row_count: 0, column_count: 0,
  open_ended_count: 0, created_at: '2026-11-22T10:00:00Z', color: null, managed_kind: null }

describe('#1764 OT-3 review — a dataset made on the list page refreshes the project count', () => {
  it('🔴 Add participant table', async () => {
    api.listDatasets.mockResolvedValue({ datasets: [] })
    api.createParticipantsDataset.mockResolvedValue({ ...created, name: 'Participants', managed_kind: 'participants' })
    const { qc, unsubscribe } = renderWithProjectObserved()
    fireEvent.click(await screen.findByRole('button', { name: /Add participant table/ }))
    await waitFor(() => expect(api.createParticipantsDataset).toHaveBeenCalledWith(1))
    await waitFor(() => expect(qc.getQueryData(['project', 1])).toEqual({ id: 1, dataset_count: 1 }))
    unsubscribe()
  })

  it('🔴 Blank table', async () => {
    api.listDatasets.mockResolvedValue({ datasets: [] })
    api.create.mockResolvedValue(created)
    const { qc, unsubscribe } = renderWithProjectObserved()
    fireEvent.click((await screen.findAllByRole('button', { name: /Blank table/ }))[0])
    fireEvent.change(await screen.findByLabelText('Table name'), { target: { value: 'Departments' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create table' }))
    await waitFor(() => expect(api.create).toHaveBeenCalledWith(1, { name: 'Departments' }))
    await waitFor(() => expect(qc.getQueryData(['project', 1])).toEqual({ id: 1, dataset_count: 1 }))
    unsubscribe()
  })
})
