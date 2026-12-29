/** The comparison page with a grouping and no score yet (ROADMAP row 62, D407). */
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComparableDatasets } from '@/lib/api'

const api = vi.hoisted(() => ({ datasets: vi.fn(), columns: vi.fn(), scope: { coderScope: undefined as string | undefined, scopeKey: '', scopeReady: true } }))
vi.mock('@/lib/api', async original => ({
  ...await original<typeof import('@/lib/api')>(),
  comparisonsApi: { comparableDatasets: api.datasets }, metricsApi: { analysisColumns: api.columns },
}))
vi.mock('@/hooks/useAnalysisScope', () => ({ useAnalysisScope: () => api.scope }))

import ScoreChooser from './ScoreChooser'

const column = (id: number, dataset_id: number, column_text: string) => ({ id, dataset_id, column_text, column_name: null, domain_ids: [] })
const COLUMNS = {
  datasets: [
    { id: 1, name: 'Survey', columns: [column(11, 1, 'Wellbeing'), column(12, 1, 'Workload')] },
    { id: 2, name: 'Schools', columns: [column(21, 2, 'Enrollment')] },
    { id: 4, name: 'Participants', columns: [column(40, 4, 'Trust (code)')] },
  ],
  domains: [], demographics: [{ id: 41, dataset_id: 4, dataset_name: 'Participants', column_text: 'Role', column_name: null }],
}
const ANSWER: ComparableDatasets = {
  withheld: false,
  datasets: [
    { dataset_id: 1, score_ids: [11, 12], reason: null, groups: [{ name: 'Applied', records: 1 }, { name: 'Not applied', records: 21 }], group_count: 2, single: ['Applied'] },
    { dataset_id: 2, score_ids: [21], reason: 'one_group', groups: [{ name: 'Applied', records: 8 }], group_count: 1, single: [] },
  ],
}
const chosen = vi.fn()
const draw = (compareBy2: number | null = null) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ScoreChooser pid={1} compareBy={40} compareBy2={compareBy2} onChoose={chosen} />
  </QueryClientProvider>)

beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(api.scope, { coderScope: undefined, scopeKey: '', scopeReady: true })
  api.datasets.mockResolvedValue(ANSWER)
  api.columns.mockResolvedValue(COLUMNS)
})
afterEach(cleanup)

describe('ScoreChooser', () => {
  it('offers each dataset’s scores with its groups, and says why the rest cannot', async () => {
    draw()
    fireEvent.click(await screen.findByRole('button', { name: 'Workload' }))
    expect(chosen).toHaveBeenCalledWith(12)
    expect(screen.getByRole('heading', { name: 'Compare scores by Trust (code)' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Survey' })).toHaveTextContent(
      'Applied 1 · Not applied 21. Applied has one record, so there is no t-test.')
    expect(screen.getByText('Schools: all 8 records are “Applied”, so there is nothing to compare.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Enrollment' })).toBeNull()
  })
  it('names both grouping variables, a demographic one included', async () => {
    draw(41)
    expect(await screen.findByRole('heading', { name: 'Compare scores by Trust (code) and Role' })).toBeInTheDocument()
    expect(api.datasets).toHaveBeenCalledWith(1, { grouping_column_id: 40, grouping_column_id_2: 41, coderScope: undefined })
  })
  it('shows a few of a long dataset and says where the rest are', async () => {
    const ids = Array.from({ length: 30 }, (_, i) => 100 + i)
    api.columns.mockResolvedValue({ ...COLUMNS, datasets: [{ id: 1, name: 'Survey', columns: ids.map(i => column(i, 1, `Item ${i}`)) }] })
    api.datasets.mockResolvedValue({ withheld: false, datasets: [{ ...ANSWER.datasets[0], score_ids: ids, single: [] }] })
    draw()
    expect(await screen.findByText('6 more are in the list on the left.')).toBeInTheDocument()
    expect(screen.getAllByRole('button')).toHaveLength(24)
  })
  it('says when nothing can be compared, and never while it is still asking', async () => {
    let answer = (_: ComparableDatasets) => {}
    api.datasets.mockReturnValue(new Promise<ComparableDatasets>(resolve => { answer = resolve }))
    draw()
    await waitFor(() => expect(api.datasets).toHaveBeenCalled())
    expect(screen.getByText('Finding the scores it can compare…')).toBeInTheDocument()
    expect(screen.queryByText(/None of your scores|no scores yet/)).toBeNull()
    answer({ withheld: false, datasets: [ANSWER.datasets[1]] })
    expect(await screen.findByText('None of your scores can be compared by it yet.')).toBeInTheDocument()
  })
  it('says it could not ask, with a way to ask again', async () => {
    api.datasets.mockRejectedValue(new Error('no'))
    draw()
    expect(await screen.findByText('The scores it can compare could not be loaded.')).toBeInTheDocument()
    api.datasets.mockResolvedValue(ANSWER)
    fireEvent.click(screen.getByRole('button', { name: /again|retry/i }))
    expect(await screen.findByRole('button', { name: 'Wellbeing' })).toBeInTheDocument()
  })
  it('sends a blind viewer’s scope, waits for it, and says what is hidden', async () => {
    Object.assign(api.scope, { scopeReady: false })
    const { unmount } = draw()
    expect(api.datasets).not.toHaveBeenCalled()
    unmount()
    Object.assign(api.scope, { coderScope: '7', scopeKey: '7', scopeReady: true })
    api.datasets.mockResolvedValue({ withheld: true, datasets: [] })
    draw()
    expect(await screen.findByText('This variable is worked out from coding, hidden while blind.')).toBeInTheDocument()
    expect(api.datasets).toHaveBeenCalledWith(1, expect.objectContaining({ coderScope: '7' }))
  })
})
