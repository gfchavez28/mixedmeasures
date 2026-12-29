/**
 * What `GroupingVariableSelect` offers (#1357 LIVE-07) — pure, so the picker renders it and the
 * tests read it without a component in between.
 */
import type { DemographicFilter } from '@/lib/api'
import type { AnalysisColumnItem } from '@/lib/api/metrics'
import { isWithheld, WITHHELD_OPTION_NOTE } from '@/lib/analysis-scope'
import type { GroupingOption, GroupingOptionGroup } from '@/lib/grouped-options'
import { groupingToken, type QualGrouping } from '@/lib/qual-grouping'
import { COLUMN_GROUPING_TYPES, type GroupingVariableDataset, type GroupingVariables } from '@/hooks/useGroupingVariables'

/** At most this many links in the open *Band a continuous variable…* list; the rest are counted. */
export const BAND_DOOR_LIMIT = 50

export const BAND_DOOR_TEXT =
  'Open a variable to band it into groups: in its Variables view, add a range recode and save it as a new variable.'

export function groupingColumnLabel(c: AnalysisColumnItem): string {
  return c.column_name || c.column_text || `Column ${c.id}`
}

/**
 * #1777: a label two datasets share (or an attribute's) names its dataset, because the CLOSED
 * select shows only the option's own text.
 */
function labelCounts(
  attributes: DemographicFilter[], variables: Pick<GroupingVariables, 'datasets'>,
): Map<string, number> {
  const seen = new Map<string, number>()
  for (const f of attributes) seen.set(f.label, (seen.get(f.label) ?? 0) + 1)
  for (const ds of variables.datasets) for (const c of ds.columns) {
    const l = groupingColumnLabel(c)
    seen.set(l, (seen.get(l) ?? 0) + 1)
  }
  return seen
}

/**
 * #1607 session E — the chosen grouping named as the picker names it, without the count or a
 * reason: the line saying which groupings were tried in this visit. `null` while unknown.
 */
export function qualGroupingName(
  attributes: DemographicFilter[],
  variables: Pick<GroupingVariables, 'datasets'>,
  value: QualGrouping | null,
): string | null {
  if (!value) return null
  if (value.kind === 'attribute') return attributes.find(f => f.subtype === value.subtype)?.label ?? null
  for (const ds of variables.datasets) {
    const c = ds.columns.find(col => col.id === value.columnId)
    if (c) {
      const l = groupingColumnLabel(c)
      return (labelCounts(attributes, variables).get(l) ?? 0) > 1 ? `${l} — ${ds.name}` : l
    }
  }
  return null
}

/**
 * The select's options. `held` is the chosen value when no offered option carries it — named and
 * disabled, never dropped: a native select whose value is not among its options shows its FIRST
 * option, which here would read "None" over a grouped comparison.
 */
export function groupingOptions(
  attributes: DemographicFilter[],
  variables: Pick<GroupingVariables, 'datasets' | 'columnsById' | 'load'>,
  value: QualGrouping | null,
): { groups: GroupingOptionGroup[]; held: GroupingOption | null } {
  const groups: GroupingOptionGroup[] = []
  if (attributes.length > 0) {
    groups.push({
      label: 'Participants',
      options: attributes.map(f => ({
        token: groupingToken({ kind: 'attribute', subtype: f.subtype }),
        label: `${f.label} (${f.values.length})`,
        disabled: false,
        searchText: f.label,
      })),
    })
  }
  const seen = labelCounts(attributes, variables)
  for (const ds of variables.datasets) {
    groups.push({
      label: ds.name,
      options: ds.columns.map(c => {
        const l = groupingColumnLabel(c)
        const withheld = isWithheld(c)
        return {
          token: groupingToken({ kind: 'column', columnId: c.id }),
          label: `${l}${(seen.get(l) ?? 0) > 1 ? ` — ${ds.name}` : ''}${withheld ? ` — ${WITHHELD_OPTION_NOTE}` : ''}`,
          disabled: withheld,
          searchText: `${l} ${ds.name}`,
        }
      }),
    })
  }

  const token = groupingToken(value)
  const offered = groups.some(g => g.options.some(o => o.token === token))
  let held: GroupingOption | null = null
  if (value && !offered) {
    let label: string
    if (value.kind === 'attribute') {
      label = value.subtype
    } else {
      const column = variables.columnsById.get(value.columnId)
      // A groupable type that is not offered sits in a dataset no participant is linked to
      // (`useGroupingVariables`); any other type cannot form groups at all (retyped since).
      const why = column && COLUMN_GROUPING_TYPES.has(column.column_type)
        ? 'no records linked to participants' : 'cannot form groups'
      label = column
        ? `${groupingColumnLabel(column)} — ${column.dataset_name} (${why})`
        : variables.load.status === 'ready' ? 'A variable no longer in this project'
          : variables.load.status === 'loading' ? 'Loading variables…' : 'The chosen variable'
    }
    held = { token, label, disabled: true, searchText: '' }
  }
  return { groups, held }
}

/** The band door's list: the continuous columns a search keeps, at most `limit`, and how many matched. */
export function bandDoorList(
  continuous: GroupingVariableDataset[], query: string, limit = BAND_DOOR_LIMIT,
): { datasets: GroupingVariableDataset[]; total: number } {
  const q = query.trim().toLowerCase()
  const matched = continuous
    .map(ds => ({
      ...ds,
      columns: q ? ds.columns.filter(c => `${groupingColumnLabel(c)} ${ds.name}`.toLowerCase().includes(q)) : ds.columns,
    }))
    .filter(ds => ds.columns.length > 0)
  const total = matched.reduce((n, ds) => n + ds.columns.length, 0)
  const datasets: GroupingVariableDataset[] = []
  let left = limit
  for (const ds of matched) {
    if (left <= 0) break
    const columns = ds.columns.slice(0, left)
    left -= columns.length
    datasets.push({ ...ds, columns })
  }
  return { datasets, total }
}
