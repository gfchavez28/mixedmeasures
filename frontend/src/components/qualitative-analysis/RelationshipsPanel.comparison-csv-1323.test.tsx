/**
 * The comparison's CSV door sends what the screen counted (#1297, and a facilitator
 * defect found by the 1.5.9 pre-implementation review, r1).
 *
 * On `9dd1cd1b`: (a) an unselected source kind was OMITTED, which the server reads
 * as "every source of that kind", so a text-only selection exported every
 * conversation's counts; (b) `exclude_facilitator` was sent only when TRUE, and the
 * endpoint defaults to true — so a researcher who INCLUDED facilitator turns on
 * screen exported numbers without them.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import type { ReactNode } from 'react'
import type { DemographicComparisonResponse, DemographicFilter } from '@/lib/api'

const csv = vi.fn()
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  exportApi: { demographicComparisonCsv: (...a: unknown[]) => csv(...a) },
}))
vi.mock('@/components/charts/ChartExportWrapper', () => ({ default: ({ children }: { children: ReactNode }) => <>{children}</> }))
vi.mock('@/components/qualitative-analysis/QualComparisonTable', () => ({ default: () => null }))
vi.mock('@/components/qualitative-analysis/QualComparisonBar', () => ({ default: () => null }))

import { RelationshipsContent, type RelationshipsContentProps } from './RelationshipsPanel'
import { groupingVariables } from '@/test-support/grouping-variables'
import { resetTriedCacheForTests, triedStorageKey } from '@/lib/groupings-tried'
// #1607 session E: the page keeps the groupings this visit tried per signed-in person (`useGroupingsTried`).
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 1 } }) }))

afterEach(() => { cleanup(); csv.mockReset() })

const FILTER = { subtype: 'role', label: 'Role', values: [] } as unknown as DemographicFilter
const DATA = { groups: ['A', 'B'], group_totals: {}, codes: [] } as unknown as DemographicComparisonResponse

function exportWith(qaOver: Record<string, unknown>, ratingsFollowCoderIds = false) {
  const qa = {
    relView: 'comparisons', grouping: { kind: 'attribute', subtype: 'role' }, comparisonChartMode: 'table',
    selectedCodeIds: new Set(), selectedConversationIds: new Set(), selectedTextColumnIds: new Set(),
    selectedDocumentIds: new Set(), selectedObservationIds: new Set(),
    excludeFacilitator: true, participantIds: [], formatting: {},
    ...qaOver,
  } as unknown as RelationshipsContentProps['qa']
  render(
    <MemoryRouter>
      <RelationshipsContent
        pid={1} qa={qa} codes={[]} filterParams={{}} cooccurrenceParams={{}} demoFilters={[FILTER]} participantFilterLabel={undefined}
        attributesStatus="ready" groupingVariables={groupingVariables()}
        ratingsFollowCoderIds={ratingsFollowCoderIds} cooccurrenceN={null} comparisonData={DATA} comparisonLoading={false}
        comparisonN={null} onCooccurrenceDataLoad={vi.fn()}
      />
    </MemoryRouter>,
  )
  // #1758 (AL-16): named for its file.
  fireEvent.click(screen.getByRole('button', { name: 'Comparison CSV' }))
  expect(csv).toHaveBeenCalledTimes(1)
  return csv.mock.calls[0][1] as Record<string, string>
}

describe('the comparison CSV sends what the screen counted', () => {
  it('a text-only selection sends EMPTY lists for the other kinds (#1297)', () => {
    const params = exportWith({ selectedTextColumnIds: new Set([7]) })
    expect(params.text_column_ids).toBe('7')
    expect(params.conversation_ids).toBe('')      // HEAD: absent — every conversation
    expect(params.document_ids).toBe('')
  })

  it('INCLUDED facilitator turns are exported as included', () => {
    expect(exportWith({ excludeFacilitator: false }).exclude_facilitator).toBe('false')  // HEAD: absent
  })

  it('control: nothing selected sends no source list (every source)', () => {
    const params = exportWith({})
    expect('conversation_ids' in params).toBe(false)
    expect(params.exclude_facilitator).toBe('true')
    expect('ratings_follow_coder_ids' in params).toBe(false)   // #1615: not blind, not sent
  })

  // #1615 (r3-2): this copy of the export, like the page's, asks the server to refuse a grouping
  // worked out from participant scores while blind — a lead's coder FILTER alone must not.
  it('#1615: while blind the CSV sends ratings_follow_coder_ids, as the page’s copy does', () => {
    expect(exportWith({}, true).ratings_follow_coder_ids).toBe('true')
  })

  it('#1357 LIVE-07: grouped by a column, the file names the column and no subtype', () => {
    const params = exportWith({ grouping: { kind: 'column', columnId: 91 } })
    expect(params.group_by_column_id).toBe('91')
    expect('group_by_subtype' in params).toBe(false)
    cleanup()
    csv.mockReset()
    expect(exportWith({}).group_by_subtype).toBe('role')   // control: an attribute as before
  })

  it('#1607 E-2: the file is sent the visit, the grouping on screen marked; no visit, no parameter', () => {
    resetTriedCacheForTests()
    sessionStorage.setItem(triedStorageKey(1, 1, 'qualitative-comparison'), JSON.stringify({
      groupings: [{ token: 'a:role', name: 'Role' }, { token: 'c:17', name: 'School' }], variables: [] }))
    try {
      expect(JSON.parse(exportWith({}).groupings_tried)).toEqual(
        { groupings: ['Role', 'School'], current: 'Role', variables: null })
    } finally {
      cleanup()
      csv.mockReset()
      sessionStorage.clear()
      resetTriedCacheForTests()
    }
    expect('groupings_tried' in exportWith({})).toBe(false)
  })
})
