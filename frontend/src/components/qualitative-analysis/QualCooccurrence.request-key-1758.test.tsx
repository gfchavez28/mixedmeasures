/**
 * #1758 (AL-4) — the co-occurrence matrix's query key IS its request, so a change to ANY param
 * it sends asks again.
 *
 * Found by DRIVING the fix (2026-11-24d, the Ferncrest example): the page sent the Lens's ticked
 * codes, but the key was a hand list of params that did not include `code_ids`, so ticking codes
 * served the cached every-code matrix and sent no request at all — the panel's own test mocked
 * this component and could not see it. The hand list had missed `document_ids` once before (#454).
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { cooccurrence } = vi.hoisted(() => ({ cooccurrence: vi.fn() }))
vi.mock('@/lib/api', () => ({ codeAnalysisApi: { cooccurrence } }))
vi.mock('@/lib/theme-context', () => ({ useTheme: () => ({ isDark: false }) }))

import QualCooccurrence from './QualCooccurrence'
import type { CodeAnalysisFilterParams } from '@/lib/api'

const MATRIX = {
  codes: [{ id: 10, name: 'Pacing', color: '#3b82f6' }, { id: 11, name: 'Rapport', color: '#ef4444' }],
  matrix: [[4, 2], [2, 6]], max_cooccurrence: 4, n_units: 9, source: 'all',
}

afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('#1758 — the matrix asks again when its codes change', () => {
  it('a new code list is a new request, carrying the codes', async () => {
    cooccurrence.mockResolvedValue(MATRIX)
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const ui = (filterParams: CodeAnalysisFilterParams) => (
      <QueryClientProvider client={qc}>
        <QualCooccurrence projectId={1} filterParams={filterParams} cooccurrenceLevel="segment"
          showProportion={false} onDataLoad={() => {}} />
      </QueryClientProvider>
    )
    const { rerender } = render(ui({ source: 'all', code_ids: '10,11' }))
    await waitFor(() => expect(cooccurrence).toHaveBeenCalledTimes(1))
    expect((cooccurrence.mock.calls[0][1] as CodeAnalysisFilterParams).code_ids).toBe('10,11')

    rerender(ui({ source: 'all', code_ids: '10,12' }))
    await waitFor(() => expect(cooccurrence).toHaveBeenCalledTimes(2))
    expect((cooccurrence.mock.calls[1][1] as CodeAnalysisFilterParams).code_ids).toBe('10,12')

    // Control: the same request is the cached answer — no third ask.
    rerender(ui({ source: 'all', code_ids: '10,12' }))
    await new Promise(r => setTimeout(r, 50))
    expect(cooccurrence).toHaveBeenCalledTimes(2)
  })
})
