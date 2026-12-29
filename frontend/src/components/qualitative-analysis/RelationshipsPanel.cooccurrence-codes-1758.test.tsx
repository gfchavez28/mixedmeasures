/**
 * #1758 (AL-4) — the co-occurrence sub-view's empty states name what each rests on.
 *
 * Driven in the 2026-11-22 controls round (P1): with one code ticked the matrix kept all 32
 * codes, and its only empty state — *"Select at least 2 codes to view co-occurrence patterns."*
 * — was shown on the PROJECT's count of active codes, naming a selection it never read. The
 * matrix now counts the ticked codes (none ticked = every code; the request is the page's
 * `cooccurrenceParams`, pinned by `QualitativeAnalysisView.cooccurrence-wiring-1527.test.ts`),
 * so: fewer than two active codes in the codebook → the codebook's sentence; exactly one
 * ticked → the Lens's sentence; otherwise the matrix.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'

vi.mock('@/components/qualitative-analysis/QualCooccurrence', () => ({
  default: (p: { filterParams: { code_ids?: string } }) => (
    <div data-testid="matrix">codes: {p.filterParams.code_ids ?? 'every code'}</div>
  ),
}))

import { RelationshipsContent, type RelationshipsContentProps } from './RelationshipsPanel'
import { groupingVariables } from '@/test-support/grouping-variables'
import { COOCCURRENCE_ONE_CODE_TICKED, COOCCURRENCE_TOO_FEW_CODES } from '@/lib/qual-comparison'
import { DEFAULT_FORMATTING } from '@/lib/chart-data'
// #1607 session E: the page keeps the groupings this visit tried per signed-in person (`useGroupingsTried`).
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 1 } }) }))

afterEach(cleanup)

const active = (id: number) => ({ id, is_active: true })

function renderContent(ticked: number[], codes = [active(1), active(2), active(3)]) {
  const qa = {
    relView: 'cooccurrence', selectedCodeIds: new Set(ticked),
    cooccurrenceLevel: 'segment', showProportion: false, cooccurrencePreset: 'green',
    formatting: DEFAULT_FORMATTING, relTitle: '', relSubtitle: '', relFootnote: '', showChartN: false,
  } as unknown as RelationshipsContentProps['qa']
  render(
    <MemoryRouter>
      <RelationshipsContent
        pid={1} qa={qa} codes={codes}
        filterParams={{}}
        cooccurrenceParams={{ code_ids: ticked.length ? ticked.join(',') : undefined }}
        demoFilters={[]} attributesStatus="ready" groupingVariables={groupingVariables()}
        participantFilterLabel={undefined} ratingsFollowCoderIds={false}
        cooccurrenceN={null} comparisonData={undefined} comparisonLoading={false} comparisonN={null}
        onCooccurrenceDataLoad={vi.fn()}
      />
    </MemoryRouter>,
  )
}

describe('#1758 — the co-occurrence empty states', () => {
  it('one ticked code: the Lens’s sentence, no matrix', () => {
    renderContent([2])
    expect(screen.getByText(COOCCURRENCE_ONE_CODE_TICKED)).toBeInTheDocument()
    expect(screen.queryByTestId('matrix')).not.toBeInTheDocument()
  })

  it('two ticked codes: the matrix, counting those', () => {
    renderContent([1, 3])
    expect(screen.getByTestId('matrix')).toHaveTextContent('codes: 1,3')
    expect(screen.queryByText(COOCCURRENCE_ONE_CODE_TICKED)).not.toBeInTheDocument()
  })

  it('nothing ticked: the matrix, every code', () => {
    renderContent([])
    expect(screen.getByTestId('matrix')).toHaveTextContent('codes: every code')
  })

  it('a ticked code no longer in the codebook does not count: one real code is still one (review)', () => {
    renderContent([2, 99])
    expect(screen.getByText(COOCCURRENCE_ONE_CODE_TICKED)).toBeInTheDocument()
  })

  it('fewer than two active codes in the codebook: the codebook’s sentence, whatever is ticked', () => {
    renderContent([1], [active(1), { id: 2, is_active: false }])
    expect(screen.getByText(COOCCURRENCE_TOO_FEW_CODES)).toBeInTheDocument()
    expect(screen.queryByText(COOCCURRENCE_ONE_CODE_TICKED)).not.toBeInTheDocument()
  })
})
