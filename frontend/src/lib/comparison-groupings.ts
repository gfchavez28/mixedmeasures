/**
 * What the Quantitative page's grouping menus offer (#2026; ROADMAP row 62, 3b and 3c): *Compare By*
 * and *Secondary Grouping* here, the charts' *Group by* in `lib/chart-groupings.ts`, over ONE list.
 *
 * Every categorical variable of every dataset — `CATEGORICAL_GROUPING_TYPES`, the one list the
 * cross-tab, the joint display and the Qualitative page's comparison read (#399) — read from the
 * payload's own columns. The menus used to take the server's `demographics` list, which holds
 * demographic and nominal variables alone, so a yes/no variable (a code's included) and a rating
 * were absent and nothing said so.
 *
 * A dataset whose variables cannot group the current selection stays listed, disabled, after those
 * that can, with the reason on its heading (#827): hiding it would hide the capability too.
 */
import type { AnalysisColumnItem, AnalysisColumnsResponse } from '@/lib/api/metrics'
import { datasetsWithDemographics } from '@/lib/analysis-column-lists'
import { isWithheld, WITHHELD_OPTION_NOTE } from '@/lib/analysis-scope'
import { CATEGORICAL_GROUPING_TYPES } from '@/lib/dataset-constants'
import type { GroupingOption, GroupingOptionGroup } from '@/lib/grouped-options'
import { GROUPING_BLOCK_NOTES, groupingScopeBlock, type PeopleScope } from '@/lib/grouping-scope'

const TYPES: ReadonlySet<string> = new Set(CATEGORICAL_GROUPING_TYPES)

export interface GroupingMenu {
  groups: GroupingOptionGroup[]
  /** The chosen value when the menu does not offer it, named and disabled. */
  held: GroupingOption | null
}

export function groupingVariableName(c: Pick<AnalysisColumnItem, 'id' | 'column_name' | 'column_text'>): string {
  return c.column_name || c.column_text || `Column ${c.id}`
}

/**
 * #1607 session E — a grouping variable named as the menus name it: its own name, and its
 * dataset's when another dataset has a grouping variable of that name (#1777). `null` until the
 * variables have loaded, or for one no longer in the project.
 */
export function groupingVariableLabel(data: AnalysisColumnsResponse | undefined, columnId: number | null): string | null {
  const p = groupingVariableParts(data, columnId)
  return p ? (p.shared ? `${p.name} — ${p.dataset}` : p.name) : null
}

/** `groupingVariableLabel`'s parts: the name, its dataset, and whether another dataset shares the name. */
export function groupingVariableParts(
  data: AnalysisColumnsResponse | undefined, columnId: number | null,
): { name: string; dataset: string; shared: boolean } | null {
  if (columnId == null) return null
  const datasets = datasetsWithDemographics(data)
  let found: { name: string; dataset: string } | null = null
  const times = new Map<string, number>()
  for (const ds of datasets) {
    for (const c of ds.columns) {
      if (!TYPES.has(c.column_type)) continue
      const name = groupingVariableName(c)
      times.set(name, (times.get(name) ?? 0) + 1)
      if (c.id === columnId) found = { name, dataset: ds.name }
    }
  }
  if (!found) return null
  return { ...found, shared: times.get(found.name)! > 1 }
}

/** The participant table, and the datasets with a linked record, as the payload says. */
export function peopleScope(data: AnalysisColumnsResponse | undefined): PeopleScope {
  return {
    datasetId: data?.people_dataset_id ?? null,
    linkedDatasetIds: new Set((data?.datasets ?? []).filter(ds => ds.participant_linked).map(ds => ds.id)),
  }
}

/** One menu: every dataset's categorical variables, each dataset open or closed with its reason. */
export function groupingMenu(
  data: AnalysisColumnsResponse | undefined,
  { value, taken = null, blockNote, optionNote, elsewhere }: {
    value: number | null
    /** The variable the other menu holds: two groupings by one variable are one. */
    taken?: number | null
    /** Why none of a dataset's variables can be used now, or `null`. */
    blockNote: (datasetId: number) => string | null
    /** Why this one variable cannot, or `null`. */
    optionNote?: (c: AnalysisColumnItem) => string | null
    /** Variables this menu offers in another place. */
    elsewhere?: ReadonlySet<number>
  },
): GroupingMenu {
  const datasets = datasetsWithDemographics(data)
  const offered = datasets
    .map(ds => ({
      ...ds, columns: ds.columns.filter(c => TYPES.has(c.column_type) && c.id !== taken && !elsewhere?.has(c.id)),
    }))
    .filter(ds => ds.columns.length > 0)
  // #1777: a name two datasets share says which, because the CLOSED select shows only the
  // option's own text.
  const times = new Map<string, number>()
  for (const ds of offered) {
    for (const c of ds.columns) times.set(groupingVariableName(c), (times.get(groupingVariableName(c)) ?? 0) + 1)
  }

  const groups = offered.map(ds => {
    const note = blockNote(ds.id)
    return {
      label: note ? `${ds.name} — ${note}` : ds.name,
      disabled: note != null,
      options: ds.columns.map(c => {
        const name = groupingVariableName(c)
        // #1615 — a variable worked out from coding, while blind.
        const why = isWithheld(c) ? WITHHELD_OPTION_NOTE : optionNote?.(c) ?? null
        return {
          token: String(c.id),
          label: `${name}${times.get(name)! > 1 ? ` — ${ds.name}` : ''}${why ? ` — ${why}` : ''}`,
          disabled: why != null,
          searchText: `${name} ${ds.name}`,
        }
      }),
    }
  }).sort((a, b) => Number(a.disabled) - Number(b.disabled))   // stable: each half keeps its order

  if (value == null || elsewhere?.has(value) || offered.some(ds => ds.columns.some(c => c.id === value))) {
    return { groups, held: null }
  }
  const column = datasets.flatMap(ds => ds.columns).find(c => c.id === value)
  const label = column
    ? `${groupingVariableName(column)} — ${column.dataset_name} (${value === taken ? 'already chosen above' : 'cannot form groups'})`
    : data ? 'A variable no longer in this project' : 'Loading variables…'
  return { groups, held: { token: String(value), label, disabled: true, searchText: '' } }
}

/** *Compare By* (`taken`: *Secondary Grouping*'s, and the other way round). */
export function comparisonGroupingOptions(
  data: AnalysisColumnsResponse | undefined,
  analysed: Set<number>,
  value: number | null,
  taken: number | null = null,
): GroupingMenu {
  const people = peopleScope(data)
  return groupingMenu(data, {
    value, taken,
    blockNote: id => {
      const block = groupingScopeBlock(id, analysed, people)
      return block ? GROUPING_BLOCK_NOTES[block] : null
    },
  })
}
