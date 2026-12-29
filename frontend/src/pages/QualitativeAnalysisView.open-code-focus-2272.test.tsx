/**
 * #2272 (b) — a code opened from the summary table is shown on the *Content* tab, so the pressed button goes
 * with its table. The keyboard lands on that tab, where it fell to the top of the page; and only when it was
 * the press that lost it.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'
import { TooltipProvider } from '@/components/ui/tooltip'

const CODE = {
  id: 7, project_id: 1, numeric_id: 2, name: 'Pacing', description: null, color: '#888', is_universal: false, is_active: true,
  created_at: '', updated_at: '', usage_count: 1, category_id: null, category_name: null, category_color: null, category_order: null,
}
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  const never = () => new Promise(() => {})
  return {
    ...actual,
    codesApi: { ...actual.codesApi, list: async () => ({ codes: [CODE], total: 1 }) },
    categoriesApi: { ...actual.categoriesApi, list: async () => ({ categories: [] }) },
    conversationsApi: { ...actual.conversationsApi, list: async () => ({ conversations: [], total: 0 }) },
    documentsApi: { ...actual.documentsApi, list: async () => [] },
    observationsApi: { ...actual.observationsApi, list: async () => [] },
    materialsApi: { ...actual.materialsApi, list: async () => ({ collections: [] }) },
    authApi: { ...actual.authApi, listCoders: async () => [{ id: 1, username: 'Alice', display_color: null, archived: false }] },
    excerptsApi: { ...actual.excerptsApi, listQuoted: never },
    codeAnalysisApi: {
      ...actual.codeAnalysisApi,
      frequencies: async () => ({ frequencies: [{ code_id: 7, segment_count: 3, text_count: 0 }], total_coded_segments: 3, total_coded_texts: 0 }),
      textColumnsWithCoding: async () => [],
      demographicFilters: async () => ({ filters: [], conversations: [] }),
      consensusStatus: async () => ({ exists: false, stale_count: 0 }),
      coderCoverage: async () => ({ coders: [], count: 0 }),
      machineAgreement: never, demographicComparison: never, saturation: never, segmentsWithContext: never,
      sourceFrequencies: async () => ({
        codes: [{ ...CODE, participant_count: 0, record_count: 0 }],
        sources: [{
          source_id: 4, source_type: 'document', source_label: 'Plan', total_segments: 10, coded_segments: 3, total_word_count: 100,
          code_counts: { 7: { count: 3, word_count: 30 } }, groups: null,
        }],
        totals: { total_segments: 10, total_word_count: 100, coded_segments: 3, total_sources: 1, total_documents: 1, coded_transcript_segments: 3 },
        group_by: null,
      }),
    },
  }
})
vi.mock('@/layouts/ProjectLayout', () => ({
  useProjectLayout: () => ({ projectId: 1, openCodebook: vi.fn(), setBreadcrumbLabel: vi.fn() }),
}))
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 1, username: 'Alice' }, refreshAuth: vi.fn() }) }))

import QualitativeAnalysisView from './QualitativeAnalysisView'

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

async function summaryTable() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TooltipProvider>
        <MemoryRouter initialEntries={['/projects/1/analysis/qualitative?tab=descriptives&chart=summary&codes=7&docs=4']}>
          <Routes><Route path="/projects/:projectId/analysis/qualitative" element={<QualitativeAnalysisView />} /></Routes>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  )
  const table = await screen.findByRole('table', { name: 'Code frequency summary.' })
  return table.querySelector('tbody button') as HTMLButtonElement
}
const contentTab = () => screen.getByRole('tab', { name: 'Content' })

describe('#2272 (b) — where the keyboard goes when a code is opened from the summary table', () => {
  it('🔴 to the tab that shows it', async () => {
    const pacing = await summaryTable()
    expect(pacing).toHaveTextContent('Pacing')
    pacing.focus()
    fireEvent.click(pacing)
    await waitFor(() => expect(contentTab()).toHaveAttribute('aria-selected', 'true'))
    await waitFor(() => expect(contentTab()).toHaveFocus())
  })

  it('a click on the row with nothing focused moves nothing', async () => {
    const pacing = await summaryTable()
    expect(document.body).toHaveFocus()
    fireEvent.click(pacing.closest('tr')!.cells[2])
    await waitFor(() => expect(contentTab()).toHaveAttribute('aria-selected', 'true'))
    expect(document.body).toHaveFocus()
  })
})
