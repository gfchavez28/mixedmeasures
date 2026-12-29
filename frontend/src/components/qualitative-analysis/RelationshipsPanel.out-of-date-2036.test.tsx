/**
 * #2036 — a comparison of codes grouped by a variable of the participant table says when that
 * table is out of date, from the payload's own `participant_table_out_of_date`. The line itself is
 * `ParticipantTableOutOfDateNotice.test.tsx`'s; this pins the wiring, which that test cannot see.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import type { DemographicComparisonResponse } from '@/lib/api'
import { RelationshipsContent, type RelationshipsContentProps } from './RelationshipsPanel'
import { groupingColumn, groupingVariables } from '@/test-support/grouping-variables'
// #1607 session E: the page keeps the groupings this visit tried per signed-in person (`useGroupingsTried`).
import { resetTriedCacheForTests } from '@/lib/groupings-tried'
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 1 } }) }))

vi.mock('@/hooks/useBlindScope', () => ({ useBlindScope: () => ({ coderScope: undefined, scopeReady: true }) }))
vi.mock('@/components/charts/ChartExportWrapper', () => ({
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))
vi.mock('./QualComparisonTable', () => ({
  // #1607 session E: the stub prints the line it is handed, as the table does.
  default: ({ triedLine }: { triedLine?: string | null }) => (
    <><div>COMPARISON</div>{triedLine && <p data-testid="groupings-tried">{triedLine}</p>}</>
  ),
}))
vi.mock('./QualComparisonBar', () => ({ default: () => <div>COMPARISON</div> }))

afterEach(cleanup)

const TABLE = { id: 9, name: 'Participants' }
const VARIABLES = groupingVariables([{ ...TABLE, columns: [groupingColumn(91, 'Trust (code)', TABLE)] }])
const LINE = /^Out of date: this uses the participant table/

const answer = (outOfDate?: boolean): DemographicComparisonResponse => ({
  groups: ['Applied', 'Not applied'], group_totals: {}, codes: [],
  ...(outOfDate === undefined ? {} : { participant_table_out_of_date: outOfDate }),
})

function show(comparisonData: DemographicComparisonResponse | undefined, { loading = false, grouped = true } = {}) {
  const qa = {
    relView: 'comparisons', comparisonChartMode: 'table',
    grouping: grouped ? { kind: 'column', columnId: 91 } : null,
  } as unknown as RelationshipsContentProps['qa']
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <RelationshipsContent
          pid={1} qa={qa} codes={[]} filterParams={{}} cooccurrenceParams={{}} demoFilters={[]}
          participantFilterLabel={undefined} attributesStatus="ready" groupingVariables={VARIABLES}
          ratingsFollowCoderIds={false} cooccurrenceN={null} comparisonData={comparisonData}
          comparisonLoading={loading} comparisonN={null} onCooccurrenceDataLoad={vi.fn()}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('#2036 — the qualitative comparison', () => {
  it('says it, with the refresh, when the answer says so', () => {
    show(answer(true))
    expect(screen.getByText('COMPARISON')).toBeInTheDocument()
    expect(screen.getByText(LINE)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Refresh the participant table' })).toBeInTheDocument()
  })

  it.each([false, undefined])('says nothing when the answer does not (%s) — POSITIVE CONTROL above', (said) => {
    show(answer(said))
    expect(screen.getByText('COMPARISON')).toBeInTheDocument()
    expect(screen.queryByText(LINE)).toBeNull()
  })

  it('#1607 session E: prints the groupings this visit tried under the comparison', () => {
    sessionStorage.clear()
    resetTriedCacheForTests()
    sessionStorage.setItem('mm-groupings-tried:v1:1:1:qualitative-comparison',
      JSON.stringify({ groupings: [{ token: 'a:role', name: 'Role' }], variables: [] }))
    show(answer(false))
    expect(screen.getByTestId('groupings-tried').textContent).toMatch(/^In this visit you have compared the codes by \d grouping/)
    expect(screen.getByTestId('groupings-tried').textContent).toContain('Role')
    sessionStorage.clear()
    resetTriedCacheForTests()
  })

  it('says nothing while the answer is being asked for', () => {
    show(answer(true), { loading: true })
    expect(screen.queryByText(LINE)).toBeNull()
  })
})
