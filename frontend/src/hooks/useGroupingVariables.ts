/**
 * The columns the Qualitative page's comparison and bar chart can group by (#1357 LIVE-07, D166).
 *
 * Read from `GET …/metrics/analysis-columns` under the viewer's blind scope — the key and the
 * wait every other variable picker uses (`useAnalysisScope`), so an open analysis page makes
 * this a cache read — through `datasetsWithDemographics` (#1638: the payload lists a DEMOGRAPHIC
 * column only under `demographics`).
 *
 * ⚠️ **Only datasets with a record linked to a participant** (`participant_linked`, the server's
 * answer) — a dataset of unlinked records groups nobody, so its variables were a dead end. A
 * held choice from such a dataset is still named, through `columnsById`.
 *
 * - **`datasets`** — each dataset with its ordinal, nominal and binary columns. ⚠️ DEMOGRAPHIC
 *   columns are left out ON PURPOSE: the page reaches them as participant ATTRIBUTES (their
 *   subtype — `get_demographic_filter_options`, the `groupBy` param), which pools a subtype
 *   across datasets as it always has; listing them again per dataset would offer one variable
 *   twice under two meanings.
 * - **`continuous`** — each dataset's numeric and percentage columns: what the picker's
 *   *Band into groups…* door lists. No cut is made inside the comparison (the 11-13 triage's A1:
 *   a cut chosen while looking at the result is a forking path); a range recode in the Variables
 *   view, saved as a new variable, makes named groups that then appear in `datasets`.
 * - **`columnsById`** — every analysable column, so a held choice the lists do not offer is
 *   still named.
 *
 * ⚠️ A column marked `withheld_while_blind` stays in the lists; the picker shows it disabled with
 * the reason (#1615 D279's single-choice rule) and the server refuses it as the groups (409).
 */
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { metricsApi } from '@/lib/api'
import type { AnalysisColumnItem, AnalysisColumnsResponse } from '@/lib/api/metrics'
import { datasetsWithDemographics } from '@/lib/analysis-column-lists'
import { CATEGORICAL_GROUPING_TYPES, CONTINUOUS_TYPES } from '@/lib/dataset-constants'
import type { ListLoad } from '@/lib/list-status'
import { useAnalysisScope } from '@/hooks/useAnalysisScope'
import { useListLoad } from '@/hooks/useListLoad'

export interface GroupingVariableDataset {
  id: number
  name: string
  columns: AnalysisColumnItem[]
}

export interface GroupingVariables {
  datasets: GroupingVariableDataset[]
  continuous: GroupingVariableDataset[]
  columnsById: Map<number, AnalysisColumnItem>
  load: ListLoad
}

/** D166's set, less DEMOGRAPHIC — those are reached as participant attributes (above). */
export const COLUMN_GROUPING_TYPES: ReadonlySet<string> = new Set(
  CATEGORICAL_GROUPING_TYPES.filter(t => t !== 'demographic'),
)
const CONTINUOUS = new Set(CONTINUOUS_TYPES)

function byType(datasets: GroupingVariableDataset[], types: ReadonlySet<string>): GroupingVariableDataset[] {
  return datasets
    .map(ds => ({ ...ds, columns: ds.columns.filter(c => types.has(c.column_type)) }))
    .filter(ds => ds.columns.length > 0)
}

export function useGroupingVariables(projectId: number): GroupingVariables {
  const { coderScope, scopeKey, scopeReady } = useAnalysisScope(projectId)
  const columnsQuery = useQuery({
    queryKey: ['analysis-columns', projectId, scopeKey],
    queryFn: () => metricsApi.analysisColumns(projectId, coderScope),
    enabled: scopeReady,
    staleTime: 60_000,
  })
  const load = useListLoad(columnsQuery)
  const data = columnsQuery.data
  return useMemo(() => ({ ...groupingVariableLists(data), load }), [data, load])
}

/** The lists, from the `analysis-columns` payload — pure, so a test reads them without the query. */
export function groupingVariableLists(data: AnalysisColumnsResponse | undefined): Omit<GroupingVariables, 'load'> {
  const all = datasetsWithDemographics(data)
  // Only a dataset with a record linked to a participant can group participants; the rest would
  // offer a dead end ("No comparison data available."). Absent reads as not linked.
  const linked = all.filter(ds => ds.participant_linked === true)
  return {
    datasets: byType(linked, COLUMN_GROUPING_TYPES),
    continuous: byType(linked, CONTINUOUS),
    // Every column, linked or not: a held choice is still named (`grouping-options.ts`).
    columnsById: new Map(all.flatMap(ds => ds.columns).map(c => [c.id, c])),
  }
}
