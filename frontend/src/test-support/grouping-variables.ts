/**
 * A `GroupingVariables` for a test that mounts the Qualitative page's comparison or bar chart
 * options without the `analysis-columns` read (`hooks/useGroupingVariables.ts`). Its status is
 * the caller's to decide: "nothing to group by" is a claim only once the list has answered.
 */
import type { AnalysisColumnItem } from '@/lib/api/metrics'
import type { GroupingVariableDataset, GroupingVariables } from '@/hooks/useGroupingVariables'
import type { ListStatus } from '@/lib/list-status'

export function groupingVariables(
  datasets: GroupingVariableDataset[] = [],
  status: ListStatus = 'ready',
  continuous: GroupingVariableDataset[] = [],
): GroupingVariables {
  const all = [...datasets, ...continuous].flatMap(ds => ds.columns)
  return {
    datasets,
    continuous,
    columnsById: new Map(all.map(c => [c.id, c])),
    load: { status, error: status === 'failed' ? new Error('failed') : null, retry: () => {}, retrying: false },
  }
}

/** One analysable column, the fields a picker reads filled. */
export function groupingColumn(
  id: number, name: string, dataset: { id: number; name: string }, type = 'nominal',
  extra: Partial<AnalysisColumnItem> = {},
): AnalysisColumnItem {
  return {
    id, dataset_id: dataset.id, dataset_name: dataset.name, column_code: null, column_name: name,
    column_text: name, column_type: type, scale_labels: null, equivalence_group_id: null, domain_ids: [],
    ...extra,
  }
}
