import { useMemo, useState } from 'react'
import GroupedVariableSelect from '@/components/GroupedVariableSelect'
import type { AnalysisColumnsResponse } from '@/lib/api/metrics'
import { comparisonGroupingOptions } from '@/lib/comparison-groupings'
import { GROUPING_SEARCH_AT } from '@/lib/grouped-options'

/**
 * *Compare By* and *Secondary Grouping* (#2026). What it offers, and why a dataset cannot be
 * used, is decided in `lib/comparison-groupings.ts`; this holds the search.
 */
export default function CompareBySelect({
  id, data, analysed, value, taken = null, searchLabel, emptyLabel, onChange,
}: {
  id: string
  data: AnalysisColumnsResponse | undefined
  /** The datasets whose records are compared (`analysedDatasetIds`); empty = none chosen yet. */
  analysed: Set<number>
  value: number | null
  /** The variable the other menu holds. */
  taken?: number | null
  searchLabel: string
  emptyLabel: string
  /** The chosen variable's id as the link holds it, or '' for none. */
  onChange: (token: string) => void
}) {
  const [query, setQuery] = useState('')
  const { groups, held } = useMemo(
    () => comparisonGroupingOptions(data, analysed, value, taken),
    [data, analysed, value, taken],
  )
  return (
    <GroupedVariableSelect
      id={id}
      searchLabel={searchLabel}
      emptyLabel={emptyLabel}
      groups={groups}
      held={held}
      token={value != null ? String(value) : ''}
      onChange={onChange}
      searchable={groups.reduce((n, g) => n + g.options.length, 0) > GROUPING_SEARCH_AT}
      query={query}
      onQueryChange={setQuery}
    />
  )
}
