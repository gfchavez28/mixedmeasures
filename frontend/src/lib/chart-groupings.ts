/**
 * What a chart's *Group by* and *Group by 2* offer (#2026; ROADMAP row 62, session 3c-2), over the
 * one list of grouping variables (`lib/comparison-groupings.ts`).
 *
 * A chart differs from a comparison where it is drawn from SEVERAL datasets: its records are then
 * grouped by the dataset, by a variable the datasets share (a variable group's only, which the
 * server pairs: `metrics._resolve_grouping_siblings`), or by the participant table's, which answers
 * for a person whichever survey they are in. One survey's own variable would leave the other survey
 * in no group.
 */
import type { AnalysisColumnItem, AnalysisColumnsResponse, AnalysisDemographicItem } from '@/lib/api/metrics'
import { columnsWithDemographics } from '@/lib/analysis-column-lists'
import { isWithheld, WITHHELD_OPTION_NOTE } from '@/lib/analysis-scope'
import { groupingMenu, groupingVariableName, peopleScope, type GroupingMenu } from '@/lib/comparison-groupings'
import { CATEGORICAL_GROUPING_TYPES } from '@/lib/dataset-constants'
import { GROUPING_BLOCK_NOTES, groupingScopeBlock, type GroupingBlock, type PeopleScope } from '@/lib/grouping-scope'

/** What is charted. An empty `datasetIds` means nothing yet, and gates nothing. */
export interface ChartedSelection {
  datasetIds: ReadonlySet<number>
  columnIds: ReadonlySet<number>
  domainIds: ReadonlySet<number>
}

/** A variable two or more of the charted datasets hold, by the server's own pairing. */
export interface SharedGrouping {
  anchor: AnalysisDemographicItem
  label: string
  datasetNames: string[]
}

/** The menu's token for *By Dataset*; a variable's is its id. */
export const BY_DATASET = '_dataset'

export type ChartGroupingBlock = GroupingBlock | 'several_datasets'

/** Why this dataset's variables cannot group what is charted, or `null`. */
export function chartGroupingBlock(
  datasetId: number, charted: ChartedSelection, people: PeopleScope,
): ChartGroupingBlock | null {
  const block = groupingScopeBlock(datasetId, new Set(charted.datasetIds), people)
  if (block || datasetId === people.datasetId || charted.datasetIds.size < 2) return block
  return 'several_datasets'
}

function blockNote(block: ChartGroupingBlock, charted: ChartedSelection): string {
  if (block === 'no_linked_records' || charted.datasetIds.size < 2) {
    return GROUPING_BLOCK_NOTES[block === 'several_datasets' ? 'other_dataset' : block]
  }
  return charted.domainIds.size > 0 ? 'needs a variable the datasets share' : 'needs variables from one dataset'
}

/** One of the two menus. `byDataset`: whether *By Dataset* is offered here. */
export function chartGroupingOptions(
  data: AnalysisColumnsResponse | undefined,
  charted: ChartedSelection,
  { value, taken = null, shared, byDataset }: {
    value: number | null
    taken?: number | null
    shared: readonly SharedGrouping[]
    byDataset: boolean
  },
): GroupingMenu {
  const people = peopleScope(data)
  const across = shared.filter(s => s.anchor.id !== taken)
  // The one variable charted would be 100% of every group.
  const alone = charted.domainIds.size === 0 && charted.columnIds.size === 1 ? [...charted.columnIds][0] : null
  const menu = groupingMenu(data, {
    value, taken,
    blockNote: id => {
      const block = chartGroupingBlock(id, charted, people)
      return block ? blockNote(block, charted) : null
    },
    optionNote: c => (c.id === alone ? 'is the variable charted' : null),
    elsewhere: new Set(across.map(s => s.anchor.id)),
  })
  if (!byDataset && across.length === 0) return menu
  return {
    ...menu,
    groups: [{
      label: 'Across these datasets',
      options: [
        ...(byDataset ? [{ token: BY_DATASET, label: 'By Dataset', disabled: false, searchText: '' }] : []),
        ...across.map(s => ({
          token: String(s.anchor.id),
          label: `${s.label}${isWithheld(s.anchor) ? ` — ${WITHHELD_OPTION_NOTE}` : ''}`,
          disabled: isWithheld(s.anchor),
          searchText: s.datasetNames.join(' '),
        })),
      ],
    }, ...menu.groups],
  }
}

/** The first variable a menu can give, for *Add dimension*, or `null` when there is none. */
export function firstGroupingVariable(menu: GroupingMenu): number | null {
  for (const g of menu.groups) {
    if (g.disabled) continue
    const o = g.options.find(opt => !opt.disabled && opt.token !== BY_DATASET)
    if (o) return Number(o.token)
  }
  return null
}

/**
 * Whether charts of variables from SEVERAL datasets can be grouped at all: only by a variable that
 * answers for a person, so the participant table must hold one and a charted record be linked.
 */
export function canGroupAcrossDatasets(
  data: AnalysisColumnsResponse | undefined, datasetIds: ReadonlySet<number>,
): boolean {
  const people = peopleScope(data)
  if (people.datasetId == null || groupingScopeBlock(people.datasetId, new Set(datasetIds), people)) return false
  const types: ReadonlySet<string> = new Set(CATEGORICAL_GROUPING_TYPES)
  return [...columnsWithDemographics(data).values()]
    .some(c => c.dataset_id === people.datasetId && types.has(c.column_type))
}

/**
 * Whether a grouping the link holds has to go: what is charted now spans several datasets and this
 * variable covers one of them. A variable the payload does not name is left alone, and so is one
 * that only leaves everyone out of the groups, which the chart says itself (`lib/chart-groups.ts`).
 */
export function groupingLeavesADatasetOut(
  data: AnalysisColumnsResponse | undefined, charted: ChartedSelection,
  shared: readonly SharedGrouping[], columnId: number | null,
): boolean {
  if (columnId == null || charted.datasetIds.size < 2 || shared.some(s => s.anchor.id === columnId)) return false
  const column = columnsWithDemographics(data).get(columnId)
  const people = peopleScope(data)
  if (!column || column.dataset_id === people.datasetId) return false
  return chartGroupingBlock(column.dataset_id, charted, people) != null
}

/** A grouping variable's name, for a label or an announcement; `null` when it is not known. */
export function groupingNameOf(data: AnalysisColumnsResponse | undefined, id: number | null): string | null {
  const c: AnalysisColumnItem | undefined = id == null ? undefined : columnsWithDemographics(data).get(id)
  return c ? groupingVariableName(c) : null
}
