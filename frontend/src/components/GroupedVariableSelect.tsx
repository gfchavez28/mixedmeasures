/**
 * A native `<select>` of variables grouped by dataset, with a search box over it once the list is
 * long (#1357's picker on the Qualitative page; the Quantitative page's *Compare By* and *Group by*,
 * #2026).
 *
 * ⚠️ **The chosen value is always an option**, filtered or not, offered or not (`held`): a native
 * select whose value is not among its options shows its FIRST one, which would read "None" over a
 * grouped result.
 */
import { useId } from 'react'
import { Input } from '@/components/ui/input'
import { filterGroupingOptions, type GroupingOption, type GroupingOptionGroup } from '@/lib/grouped-options'

export interface GroupedVariableSelectProps {
  /** The select's name: `id` for a visible `<label htmlFor>`, or `ariaLabel` where there is none. */
  id?: string
  ariaLabel?: string
  searchLabel: string
  /** The first option: nothing chosen. */
  emptyLabel: string
  groups: GroupingOptionGroup[]
  held: GroupingOption | null
  token: string
  onChange: (token: string) => void
  searchable: boolean
  query: string
  onQueryChange: (query: string) => void
}

export default function GroupedVariableSelect({
  id, ariaLabel, searchLabel, emptyLabel, groups, held, token, onChange, searchable, query, onQueryChange,
}: GroupedVariableSelectProps) {
  const noMatchId = useId()
  const shown = filterGroupingOptions(groups, query, token)
  const matched = shown.reduce((n, g) => n + g.options.filter(o => o.token !== token).length, 0)
  const noMatch = query.trim() !== '' && matched === 0
  return (
    <>
      {searchable && (
        <Input
          type="search"
          value={query}
          onChange={e => onQueryChange(e.target.value)}
          placeholder="Find a variable…"
          aria-label={searchLabel}
          aria-describedby={noMatch ? noMatchId : undefined}
          className="h-7 text-xs"
        />
      )}
      <select
        id={id}
        aria-label={ariaLabel}
        className="w-full h-7 rounded-md border border-mm-border-medium bg-mm-surface px-1.5 text-xs text-mm-text"
        value={token}
        onChange={e => onChange(e.target.value)}
      >
        <option value="">{emptyLabel}</option>
        {held && <option value={held.token} disabled>{held.label}</option>}
        {/* By place too: two datasets can have one name. */}
        {shown.map((g, i) => (
          <optgroup key={`${i}-${g.label}`} label={g.label} disabled={g.disabled}>
            {g.options.map(o => (
              <option key={o.token} value={o.token} disabled={o.disabled}>{o.label}</option>
            ))}
          </optgroup>
        ))}
      </select>
      {noMatch && (
        <p id={noMatchId} className="text-xs text-mm-text-muted">No grouping variable matches “{query.trim()}”.</p>
      )}
    </>
  )
}
