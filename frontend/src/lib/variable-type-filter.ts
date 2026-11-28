import { COLUMN_TYPES } from '@/lib/dataset-constants'

/**
 * #1762 (DW-4, DW-10) — the Variables view's type filter and what its list says when empty.
 *
 * Pure, so the rules are tested here: the page itself has no jsdom harness (it is driven live).
 */

/**
 * The types the filter OFFERS, each with its count: the types the dataset HAS, in
 * `COLUMN_TYPES` order — plus the type in force at zero, so a retype that empties it does not
 * leave the select showing nothing. It offered every type, so choosing one the dataset lacks
 * emptied the list (and the properties grid, which takes the same list) with no words.
 */
export function typeFilterOptions(
  columnTypes: readonly string[],
  current: string,
): { type: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const t of columnTypes) counts.set(t, (counts.get(t) ?? 0) + 1)
  return COLUMN_TYPES
    .filter(t => counts.has(t) || t === current)
    .map(t => ({ type: t, count: counts.get(t) ?? 0 }))
}

/**
 * What the variable list says when it shows nothing, once its list has answered — or `null`
 * when it shows something. An empty TABLE and a filter that matches nothing are different
 * sentences with different ways out.
 */
export function variableListEmptyText(
  totalVariables: number,
  shownVariables: number,
  typeFilter: string,
): string | null {
  if (shownVariables > 0) return null
  if (totalVariables === 0) return 'This table has no variables yet. Add one from the Add menu above.'
  return `No variables are ${typeFilter}. Choose All types to see every variable.`
}
