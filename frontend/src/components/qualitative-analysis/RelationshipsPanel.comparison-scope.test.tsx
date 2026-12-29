/**
 * The demographic comparison says what it counts (2026-10-19).
 *
 * It counts participants through their turns, the documents linked to them and
 * their open-text answers (#1297, #1298); observations have no participant link.
 * The view must say so — the sentence is pinned here as written, not read back
 * from the component's constant, so a rewording is a decision.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import type { DemographicFilter } from '@/lib/api'
import {
  COMPARISON_CHOOSE_A_VARIABLE, COMPARISON_NOTHING_TO_GROUP_BY, RelationshipsContent, type RelationshipsContentProps,
} from './RelationshipsPanel'
import type { GroupingVariables } from '@/hooks/useGroupingVariables'
import type { ListStatus } from '@/lib/list-status'
import { groupingColumn, groupingVariables } from '@/test-support/grouping-variables'
// #1607 session E: the page keeps the groupings this visit tried per signed-in person (`useGroupingsTried`).
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: { id: 1 } }) }))

afterEach(cleanup)

// #1297/#1298 (1.5.9): every source kind that reaches a person is counted now.
const SENTENCE =
  'Counts participants through their conversation turns, the documents linked to them and their open-text answers. ' +
  'Observations have no participant link and are not included.'

const FILTER = { subtype: 'gender', label: 'Gender', values: [] } as unknown as DemographicFilter

const SURVEY = { id: 9, name: 'Survey' }
const TRACK = groupingVariables([{ ...SURVEY, columns: [groupingColumn(91, 'Track', SURVEY)] }])

function renderContent(
  demoFilters: DemographicFilter[], subtype: string | null,
  variables: GroupingVariables = groupingVariables(), attributesStatus: ListStatus = 'ready',
) {
  const grouping = subtype ? { kind: 'attribute', subtype } : null
  const qa = { relView: 'comparisons', grouping } as unknown as RelationshipsContentProps['qa']
  render(
    <MemoryRouter>
      <RelationshipsContent
        pid={1} qa={qa} codes={[]} filterParams={{}} cooccurrenceParams={{}} demoFilters={demoFilters} participantFilterLabel={undefined}
        attributesStatus={attributesStatus} groupingVariables={variables}
        ratingsFollowCoderIds={false} cooccurrenceN={null} comparisonData={undefined} comparisonLoading={false}
        comparisonN={null} onCooccurrenceDataLoad={vi.fn()}
      />
    </MemoryRouter>,
  )
}

describe('the demographic comparison states what it counts', () => {
  it('says it before a grouping variable is chosen', () => {
    renderContent([FILTER], null)
    expect(screen.getByText(SENTENCE)).toBeInTheDocument()
  })

  it('keeps saying it once a grouping variable is chosen', () => {
    renderContent([FILTER], 'gender')
    expect(screen.getByText(SENTENCE)).toBeInTheDocument()
  })

  it('is not shown where there is nothing to group by', () => {
    renderContent([], null)
    expect(screen.queryByText(SENTENCE)).not.toBeInTheDocument()
    expect(screen.getByText(COMPARISON_NOTHING_TO_GROUP_BY)).toBeInTheDocument()
  })
})

describe('#1357 LIVE-07 — what "nothing to group by" waits for', () => {
  it('a categorical column alone is something to group by (no attribute needed)', () => {
    renderContent([], null, TRACK)
    expect(screen.queryByText(COMPARISON_NOTHING_TO_GROUP_BY)).not.toBeInTheDocument()
    expect(screen.getByText(COMPARISON_CHOOSE_A_VARIABLE)).toBeInTheDocument()
  })

  it.each([
    ['the variables', 'loading' as const, 'ready' as const],
    ['the variables', 'failed' as const, 'ready' as const],
    ['the attributes', 'ready' as const, 'loading' as const],
  ])('makes no claim while %s have not answered', (_what, variablesStatus, attributesStatus) => {
    renderContent([], null, groupingVariables([], variablesStatus), attributesStatus)
    expect(screen.queryByText(COMPARISON_NOTHING_TO_GROUP_BY)).not.toBeInTheDocument()
  })
})
