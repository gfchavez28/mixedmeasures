/**
 * How a descriptives chart is DRAWN: every choice a researcher makes about one, in one type.
 *
 * 🔴 Two views draw these charts — the Quantitative page from its own state, a Canvas embed from the
 * saved chart's settings — through ONE component, `components/analysis/DescriptivesChart.tsx`, which
 * takes this type whole. Each view used to hand each chart its own list of props, so a choice the page
 * saved and the Canvas never passed was dropped without a word: a log axis, the intervals, the sample
 * sizes, the line's style and the order of the variables (#1967, #1442), and before them the groups
 * (#1406, #1479) and the diverging layout (#1925). Every member is REQUIRED on purpose: a new one does
 * not compile until both views say what they give it.
 */
import type { AnalysisColumnItem, MetricDefinitionResponse } from '@/lib/api'
import {
  drawsVariableN,
  getMetricSortValue,
  isGroupedMetrics,
  type AxisTransform,
  type CategoryOrder,
  type ChartType,
  type GroupOrganization,
  type SortOrder,
  type VariableNMode,
} from '@/lib/chart-data'

/** What a variable's short label is read from. */
type NamedColumn = Pick<AnalysisColumnItem, 'id' | 'column_name' | 'column_text'>

export interface DescriptivesChartOptions {
  display: 'percentage' | 'count'
  scaling: 'relative' | 'absolute'
  /** *Variable sort* — orders the variables (`orderMetrics`) and, under a Group by, the groups. */
  sortOrder: SortOrder
  /** *Category order*, as DRAWN (`effectiveCategoryOrder`), never only as chosen. */
  categoryOrder: CategoryOrder
  hiddenResponseOptions: string[]
  hiddenGroupValues: string[]
  groupOrganization: GroupOrganization
  showVariableN: VariableNMode
  showGroupN: boolean
  showCI: boolean
  axisTransform: AxisTransform
  showErrorBand: boolean
  lineStyle: 'connected' | 'markers'
  lineOverlay: boolean
  divergingMode: boolean
  divergingCenter: string | null
  /** What a proportion counts (*Agree, Strongly agree* · *>= 4*), for the summary table's heading. */
  proportionLabel: string | undefined
}

/** The part of the options a SHAPER reads; a choice at its default is left out, as the shapers expect. */
export function shapeOptionsOf(
  o: Pick<DescriptivesChartOptions, 'hiddenResponseOptions' | 'categoryOrder' | 'hiddenGroupValues' | 'groupOrganization' | 'sortOrder'>,
) {
  return {
    hiddenLabels: o.hiddenResponseOptions.length > 0 ? o.hiddenResponseOptions : undefined,
    categoryOrder: o.categoryOrder !== 'natural' ? o.categoryOrder : undefined,
    hiddenGroupValues: o.hiddenGroupValues.length > 0 ? o.hiddenGroupValues : undefined,
    groupOrganization: o.groupOrganization !== 'variable-first' ? o.groupOrganization : undefined,
    sortOrder: o.sortOrder !== 'none' ? o.sortOrder : undefined,
  }
}

const SORT_ORDERS: readonly SortOrder[] = ['none', 'asc', 'desc', 'data_desc', 'data_asc', 'custom']

/** A stored sort read back; anything unknown is no sort. */
export function parseSortOrder(v: unknown): SortOrder {
  return SORT_ORDERS.find(s => s === v) ?? 'none'
}

/**
 * What the proportion counts, in the summary table's heading — `undefined` for any other metric, and
 * for a list of values with nothing chosen yet.
 */
export function proportionLabel(
  metricType: string,
  p: { mode: 'numeric' | 'values'; operator: string; threshold: number; values: string[] },
): string | undefined {
  if (metricType !== 'proportion') return undefined
  if (p.mode === 'numeric') return `${p.operator} ${p.threshold}`
  return p.values.length > 0 ? p.values.join(', ') : undefined
}

/** The label *Label A→Z* / *Z→A* sorts the variables by. */
const sortLabel = (m: MetricDefinitionResponse) => (m.input_source_label ?? m.name).toLowerCase()

/**
 * The variables in the order a chart draws them (*Variable sort*). `customOrder` holds METRIC ids; one
 * that is gone is skipped, and a variable it never named comes last.
 */
export function orderMetrics(
  metrics: MetricDefinitionResponse[],
  sortOrder: SortOrder,
  customOrder: readonly number[],
): MetricDefinitionResponse[] {
  if (sortOrder === 'custom' && customOrder.length > 0) {
    const named = customOrder.flatMap(id => metrics.find(m => m.id === id) ?? [])
    return [...named, ...metrics.filter(m => !customOrder.includes(m.id))]
  }
  if (sortOrder === 'asc' || sortOrder === 'desc') {
    return [...metrics].sort((a, b) => sortOrder === 'asc'
      ? sortLabel(a).localeCompare(sortLabel(b))
      : sortLabel(b).localeCompare(sortLabel(a)))
  }
  if (sortOrder === 'data_desc' || sortOrder === 'data_asc') {
    return [...metrics].sort((a, b) => {
      const aVal = getMetricSortValue(a)
      const bVal = getMetricSortValue(b)
      // Null values sort to end
      if (aVal == null && bVal == null) return 0
      if (aVal == null) return 1
      if (bVal == null) return -1
      return sortOrder === 'data_desc' ? bVal - aVal : aVal - bVal
    })
  }
  return metrics
}

/**
 * *Short* labels: metric id → the variable's own name, without its dataset. A variable group keeps its
 * full label (it has no short form) unless it was split by item.
 */
export function shortMetricLabels(
  metrics: MetricDefinitionResponse[],
  columns: readonly NamedColumn[],
): Map<number, string> {
  const byId = new Map(columns.map(c => [c.id, c.column_name || c.column_text]))
  const map = new Map<number, string>()
  for (const m of metrics) {
    if (m.input_source_type === 'dataset_column') {
      const name = byId.get(m.input_source_id)
      if (name != null) map.set(m.id, name)
    } else if (m.input_source_type === 'dataset_domain' && m.config?.decompose_label) {
      map.set(m.id, m.config.decompose_label as string)
    }
  }
  return map
}

/** What `DescriptivesChart` draws: every type but the cross-tab, whose numbers have an endpoint of their own. */
export type DescriptivesChartType = Exclude<ChartType, 'cross_tab'>

const DRAWN = {
  heatmap: true, horizontal_bar: true, stacked_bar: true, vertical_bar: true, dumbbell: true,
  table: true, line: true, frequency_table: true, histogram: true,
} satisfies Record<DescriptivesChartType, true>

/** A saved `chart_type` is a stored string: an imported project can hold one this version does not know. */
export function isDescriptivesChartType(v: string | null): v is DescriptivesChartType {
  return v != null && Object.keys(DRAWN).includes(v)
}

/** Whether a chart type states *N = …* above it; the tables print an n of their own per row. */
export function statesChartN(chartType: ChartType | null): boolean {
  return isDescriptivesChartType(chartType) && chartType !== 'table' && chartType !== 'frequency_table'
}

/** The charts whose rows *Group layout* arranges; a chart saved as another type can still hold the choice. */
export function drawsGroupOrganization(chartType: ChartType | null): boolean {
  return chartType === 'heatmap' || chartType === 'stacked_bar'
}

/** Whether the figure prints counts: *Display: Count*, where the type offers it (a diverging bar is always in %). */
export function drawsCounts(chartType: ChartType | null, o: Pick<DescriptivesChartOptions, 'display' | 'divergingMode'>): boolean {
  return o.display === 'count' && (chartType === 'heatmap' || chartType === 'horizontal_bar' || chartType === 'vertical_bar'
    || (chartType === 'stacked_bar' && !o.divergingMode))
}

/**
 * The note under a chart whose *N* carries an asterisk.
 * #1757 AQ-9: it says per-variable sample sizes are shown only where the chart draws them — it said so
 * with *Per-variable n* off (the default) and on a grouped vertical bar, which draws none.
 */
export function varyingNNote(
  metrics: MetricDefinitionResponse[],
  chartType: ChartType | null,
  showVariableN: VariableNMode,
): string {
  return '* Not all records have values for every variable.'
    + (showVariableN !== 'off' && drawsVariableN(chartType, isGroupedMetrics(metrics))
      ? ' Per-variable sample sizes shown where they differ.'
      : '')
}
