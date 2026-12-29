/**
 * Auto-name derivation for "Add to Materials" saves (#419).
 *
 * The name must reflect the surface actually being saved: a Relationships &
 * Comparisons save previously inherited the stale Descriptives metric type
 * ("Freq Dist · …") because the old derivation only looked at `metricType`.
 * Labels are stored FULL (auto_name is String(500) server-side) — display
 * surfaces CSS-truncate; storage must not bake in an ellipsis.
 *
 * ⚠️ The server READS these names back to follow a renamed dataset (#2248,
 * `backend/app/services/chart_names.py`). A new wording goes into
 * `material-auto-name.cases.json`, which a test on each side reads.
 */

export interface MaterialAutoNameInput {
  /** AnalysisView tab: 'rc' for Relationships & Comparisons, else descriptives-like. */
  activeTab: string
  /** Descriptives metric type — only used when activeTab is NOT 'rc'. */
  metricType: string
  /** Full display labels of the selected variables (columns/domains). */
  metricLabels: string[]
  rcView?: 'correlations' | 'comparisons'
  rcChartType?: string | null
  showScatter?: boolean
  compareByLabel?: string | null
  compareBy2Label?: string | null
  /**
   * Descriptives CHART type — because one Descriptives metric type can draw
   * more than one figure, and a cross-tab is the case where the name derived
   * from the metric type alone is wrong (#823m). Only read when NOT on 'rc'.
   */
  descriptiveChartType?: string | null
  /** The cross-tab's second axis, when there is one. */
  crossTabColumnLabel?: string | null
  /**
   * What a Descriptives chart is grouped by (row 62, 3c): two charts of one variable by two codes
   * were saved under one name. `dataset` for *By Dataset*.
   */
  groupByLabel?: string | null
  groupBy2Label?: string | null
}

const DESCRIPTIVE_TYPE_LABELS: Record<string, string> = {
  frequency_distribution: 'Freq Dist',
  proportion: 'Proportion',
  mean: 'Mean',
  domain_aggregate: 'Group Agg',
}

const RC_CHART_LABELS: Record<string, string> = {
  comparison_table: 'Comparison',
  comparison_grouped_bar: 'Comparison',
  comparison_dumbbell: 'Comparison',
  comparison_box: 'Comparison',
  comparison_qq: 'Comparison',
}

function joinLabels(labels: string[]): string {
  const shown = labels.slice(0, 3)
  const suffix = labels.length > 3 ? `, +${labels.length - 3}` : ''
  return `${shown.join(', ')}${suffix}`
}

export function byLabel(first: string | null | undefined, second?: string | null): string {
  return first ? ` by ${first}${second ? ` × ${second}` : ''}` : ''
}

export function generateMaterialAutoName(input: MaterialAutoNameInput): string {
  let name: string
  if (input.activeTab === 'rc' && input.rcView === 'comparisons') {
    const typeLabel = RC_CHART_LABELS[input.rcChartType ?? ''] ?? 'Comparison'
    name = `${typeLabel} · ${joinLabels(input.metricLabels)}${byLabel(input.compareByLabel, input.compareBy2Label)}`
  } else if (input.activeTab === 'rc') {
    name = `${input.showScatter ? 'Scatter Matrix' : 'Correlations'} · ${joinLabels(input.metricLabels)}`
  } else if (input.descriptiveChartType === 'cross_tab') {
    // #823(m): a cross-tab saved as "Freq Dist · trust" describes half of
    // itself — the whole point of the figure is the SECOND axis, and the
    // metric type behind it is `frequency_distribution` either way, so a name
    // derived from the metric type alone can never mention it. Named for what
    // it draws, and only when the second axis is actually chosen (the chart
    // type can be `cross_tab` with no column picked yet).
    const by = input.crossTabColumnLabel ? ` × ${input.crossTabColumnLabel}` : ''
    name = `Cross-tab · ${joinLabels(input.metricLabels)}${by}`
  } else {
    const typeLabel = DESCRIPTIVE_TYPE_LABELS[input.metricType] || input.metricType
    // A histogram draws every group as one, so it is not named for them.
    const by = input.descriptiveChartType === 'histogram' ? '' : byLabel(input.groupByLabel, input.groupBy2Label)
    name = `${typeLabel} · ${joinLabels(input.metricLabels)}${by}`
  }
  // Server cap, not display truncation — only trips on pathological label sets.
  return name.length > 500 ? name.slice(0, 499) + '…' : name
}
