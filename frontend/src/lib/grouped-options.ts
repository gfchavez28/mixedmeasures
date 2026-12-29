/**
 * The options of a long variable menu, grouped by dataset — what `GroupedVariableSelect` draws.
 * Shared by the Qualitative page's grouping picker (#1357) and the Quantitative page's *Compare By*
 * and *Group by* (#2026); each builds its own list, pure, and this holds what they have in common.
 */

/** More offered variables than this, and a search box narrows them. */
export const GROUPING_SEARCH_AT = 10

export interface GroupingOption {
  token: string
  label: string
  disabled: boolean
  /** What a search matches besides the label — the dataset's name. */
  searchText: string
}

export interface GroupingOptionGroup {
  label: string
  /** Nothing in this group can be chosen now; its label says why, once for them all. */
  disabled?: boolean
  options: GroupingOption[]
}

/** The groups narrowed to a search — the chosen option is kept whatever it is called. */
export function filterGroupingOptions(
  groups: GroupingOptionGroup[], query: string, keepToken: string,
): GroupingOptionGroup[] {
  const q = query.trim().toLowerCase()
  if (!q) return groups
  return groups
    .map(g => ({
      ...g,
      options: g.options.filter(o =>
        o.token === keepToken || o.label.toLowerCase().includes(q) || o.searchText.toLowerCase().includes(q)),
    }))
    .filter(g => g.options.length > 0)
}
