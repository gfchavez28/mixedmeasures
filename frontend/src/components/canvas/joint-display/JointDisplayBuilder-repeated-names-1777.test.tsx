/**
 * #1777 (CB-3) — the joint display's two variable menus name the DATASET of an option whose
 * name another dataset's option shares. The open list already grouped options under each
 * dataset (`<optgroup>`); the CLOSED select showed only "School (nominal)", three times over,
 * once one was chosen. A name no other dataset shares stays short.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@testing-library/jest-dom/vitest'

const col = vi.hoisted(() => (id: number, dsId: number, ds: string, name: string) => ({
  id, dataset_id: dsId, dataset_name: ds, column_code: null, column_name: name, column_text: name,
  column_type: 'nominal', scale_labels: null, equivalence_group_id: null, domain_ids: [],
}))
vi.mock('@/lib/api', () => ({
  metricsApi: { analysisColumns: vi.fn().mockResolvedValue({ domains: [], demographics: [], datasets: [
    { id: 1, name: 'Teachers', columns: [col(11, 1, 'Teachers', 'School'), col(12, 1, 'Teachers', 'Region')] },
    { id: 2, name: 'Students', columns: [col(21, 2, 'Students', 'School'), col(22, 2, 'Students', 'Year')] },
  ] }) },
  codesApi: { list: vi.fn().mockResolvedValue({ total: 0, codes: [] }) },
  conversationsApi: { list: vi.fn().mockResolvedValue({ total: 0, conversations: [] }) },
  documentsApi: { list: vi.fn().mockResolvedValue([]) },
  materialsApi: { listAllMaterials: vi.fn().mockResolvedValue([]) },
}))
vi.mock('@/hooks/useAnalysisScope', () => ({
  useAnalysisScope: () => ({ coderIds: null, coderScope: undefined, scopeKey: 'every-coder', scopeReady: true }),
}))

import JointDisplayBuilder from './JointDisplayBuilder'

afterEach(() => { cleanup(); vi.clearAllMocks() })

function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={qc}>
    <JointDisplayBuilder open onOpenChange={() => {}} projectId={1} initial={null} mode="insert" onSubmit={vi.fn()} />
  </QueryClientProvider>)
}

const optionNames = (select: HTMLElement) => within(select).getAllByRole('option').map(o => o.textContent)

describe('#1777 — a shared variable name says which dataset it is from', () => {
  it('"Compare groups by": the two Schools name their dataset; Region and Year stay short', async () => {
    mount()
    const select = await screen.findByLabelText('Variable that forms the groups')
    await within(select).findByRole('option', { name: /Region/ })
    expect(optionNames(select)).toEqual([
      'Choose a variable…',
      'School (nominal) — Teachers', 'Region (nominal)',
      'School (nominal) — Students', 'Year (nominal)',
    ])
  })

  it('"Also show": the same rule', async () => {
    mount()
    const select = await screen.findByLabelText('Also show a participant variable beside each quote')
    await within(select).findByRole('option', { name: /Region/ })
    expect(optionNames(select)).toEqual(['Nothing more', 'School — Teachers', 'Region', 'School — Students', 'Year'])
  })
})
