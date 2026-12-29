/**
 * #827 — which grouping variables a comparison can actually use.
 *
 * 🔴 **These cases encode a measurement that contradicts the filed entry.** It
 * says cross-dataset row correspondence runs through participant links and
 * concludes the gate is *"are these two datasets linked?"*; executed against the
 * service (`tests/test_comparison_unavailable_reason.py`), a fully-linked pair
 * still produces no groups, because the comparison reads the grouping column on
 * the ANALYSED row ids and never consults `participant_id`.
 *
 * The two boundary cases below are what make the predicate what it is: a
 * cross-dataset variable GROUP is groupable by a column in either of its
 * datasets (so "same dataset as the variable" is too narrow), and a column in a
 * dataset the analysis does not touch is not (so "different dataset is fine if
 * linked" is too wide).
 */
import { describe, it, expect } from 'vitest'
import { analysedDatasetIds, groupingScopeBlock, type PeopleScope } from './grouping-scope'

// Dataset 1 holds Score + Site; dataset 2 holds Band. A variable group spans
// both (q1a in 1, q1b in 2) — the shape the crosswalk builds.
const COLUMNS = [
  { id: 11, dataset_id: 1, domain_ids: [] },
  { id: 12, dataset_id: 1, domain_ids: [] },
  { id: 21, dataset_id: 2, domain_ids: [] },
  { id: 31, dataset_id: 1, domain_ids: [90] },
  { id: 32, dataset_id: 2, domain_ids: [90] },
]

describe('analysedDatasetIds', () => {
  it('is the dataset of a selected column', () => {
    expect([...analysedDatasetIds({ columnIds: [11], domainIds: [] }, COLUMNS)]).toEqual([1])
  })

  it('spans EVERY dataset a selected variable group reaches', () => {
    // The case a "same dataset as the variable" gate would break: the group's
    // row scores are written in both datasets, so both are groupable.
    expect([...analysedDatasetIds({ columnIds: [], domainIds: [90] }, COLUMNS)].sort())
      .toEqual([1, 2])
  })

  it('unions columns and groups', () => {
    expect([...analysedDatasetIds({ columnIds: [21], domainIds: [] }, COLUMNS)]).toEqual([2])
  })

  it('is empty when nothing is selected', () => {
    expect(analysedDatasetIds({ columnIds: [], domainIds: [] }, COLUMNS).size).toBe(0)
  })
})

/** No participant table in the project: the rule as #827 left it. */
const NOBODY: PeopleScope = { datasetId: null, linkedDatasetIds: new Set([1, 2]) }

describe('groupingScopeBlock', () => {
  it('blocks a grouping column whose dataset the analysis does not touch', () => {
    const analysed = analysedDatasetIds({ columnIds: [11], domainIds: [] }, COLUMNS)
    expect(groupingScopeBlock(2, analysed, NOBODY)).toBe('other_dataset')
  })

  it('allows one in the same dataset', () => {
    const analysed = analysedDatasetIds({ columnIds: [11], domainIds: [] }, COLUMNS)
    expect(groupingScopeBlock(1, analysed, NOBODY)).toBeNull()
  })

  it('allows EITHER dataset of a cross-dataset variable group', () => {
    const analysed = analysedDatasetIds({ columnIds: [], domainIds: [90] }, COLUMNS)
    expect(groupingScopeBlock(1, analysed, NOBODY)).toBeNull()
    expect(groupingScopeBlock(2, analysed, NOBODY)).toBeNull()
  })

  it('blocks nothing before a variable is chosen', () => {
    // Gating an empty selection would disable the whole list on arrival, which
    // teaches the researcher the feature does not work at all.
    const analysed = analysedDatasetIds({ columnIds: [], domainIds: [] }, COLUMNS)
    expect(groupingScopeBlock(2, analysed, NOBODY)).toBeNull()
  })
})

describe('groupingScopeBlock — the participant table (row 62)', () => {
  const PEOPLE = 9
  const linked = (...ids: number[]): PeopleScope => ({ datasetId: PEOPLE, linkedDatasetIds: new Set(ids) })

  it('groups a survey whose records are linked to participants', () => {
    expect(groupingScopeBlock(PEOPLE, new Set([1]), linked(1))).toBeNull()
  })

  it('is blocked, with its own reason, where none is', () => {
    expect(groupingScopeBlock(PEOPLE, new Set([1]), linked(2))).toBe('no_linked_records')
  })

  it('needs ONE analysed dataset with a linked record, not all of them', () => {
    expect(groupingScopeBlock(PEOPLE, new Set([1, 2]), linked(2))).toBeNull()
  })

  it('always groups its own records', () => {
    expect(groupingScopeBlock(PEOPLE, new Set([PEOPLE]), linked())).toBeNull()
  })

  it('does not open any other dataset to a linked one', () => {
    expect(groupingScopeBlock(2, new Set([1]), linked(1, 2))).toBe('other_dataset')
  })
})
