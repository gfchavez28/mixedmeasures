import { useState } from 'react'
import GroupedVariableSelect from '@/components/GroupedVariableSelect'
import type { GroupingMenu } from '@/lib/comparison-groupings'
import { GROUPING_SEARCH_AT } from '@/lib/grouped-options'

/**
 * A chart's *Group by* or *Group by 2* (#2026). What it offers, and why a dataset cannot be used,
 * is decided in `lib/chart-groupings.ts`; this holds the search.
 */
export default function GroupBySelect({ id, name, searchLabel, menu, token, onChange }: {
  /** So a press that puts this menu on screen can land on it. */
  id?: string
  /** The visible row label, so the control is called what is printed beside it. */
  name: string
  searchLabel: string
  menu: GroupingMenu
  /** The chosen variable's id, `BY_DATASET`, or '' for none. */
  token: string
  onChange: (token: string) => void
}) {
  const [query, setQuery] = useState('')
  return (
    <GroupedVariableSelect
      id={id}
      ariaLabel={name}
      searchLabel={searchLabel}
      emptyLabel="None"
      groups={menu.groups}
      held={menu.held}
      token={token}
      onChange={onChange}
      searchable={menu.groups.reduce((n, g) => n + g.options.length, 0) > GROUPING_SEARCH_AT}
      query={query}
      onQueryChange={setQuery}
    />
  )
}
