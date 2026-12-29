import api from './client'
import type { RecordsLeftOut } from './comparisons'
import { downloadFromApi } from './download'
import { liftCoderIds } from './coder-scope-query'  // #1615

// Metric types
export type MetricType = 'frequency_distribution' | 'proportion' | 'mean' | 'domain_aggregate'
export type InputSourceType = 'dataset_column' | 'dataset_domain'
export type GroupingMode = 'column' | 'dataset'

export interface ComputedResultResponse {
  id: number
  group_value: string | null
  result_data: Record<string, unknown>
  valid_n: number
  total_n: number
  computed_at: string
}

export interface MetricDefinitionResponse {
  id: number
  project_id: number
  name: string
  description: string | null
  metric_type: MetricType
  config: Record<string, unknown>
  input_source_type: InputSourceType
  input_source_id: number
  input_source_label: string | null
  grouping_column_id: number | null
  grouping_column_id_2: number | null
  grouping_mode: GroupingMode | null
  exclude_values: string[] | null
  sequence_order: number
  origin: string
  origin_context: string | null
  stale: boolean
  result_type: string
  results: ComputedResultResponse[]
  /** The variables the groups are of, the first then the second; absent from an older build. */
  grouping_names?: string[]
  /** Row 62 — why no group is there to draw: `no_group_values` or `people_counted_twice`. The one
   * result then sits in no group, and drawn plainly it reads as an ungrouped chart (#2030). */
  unavailable_reason?: string | null
  /** Who is in no group, when the groups are read through participants. */
  left_out?: RecordsLeftOut | null
  /** While blind, this reads a variable worked out from coding: its `results` are left out (#1615). */
  withheld_while_blind?: boolean
  last_accessed_at: string | null
  created_at: string
  updated_at: string
}

export interface MetricDefinitionSummaryResponse {
  id: number
  project_id: number
  name: string
  description: string | null
  metric_type: MetricType
  config: Record<string, unknown>
  input_source_type: InputSourceType
  input_source_id: number
  input_source_label: string | null
  grouping_column_id: number | null
  grouping_column_id_2: number | null
  grouping_mode: GroupingMode | null
  exclude_values: string[] | null
  sequence_order: number
  origin: string
  origin_context: string | null
  stale: boolean
  result_type: string
  latest_computed_at: string | null
  total_valid_n: number | null
  result_count: number
  /** #506: non-null-group results only (excludes the None/missing bucket) */
  real_group_count: number
  /** #1177: this metric is its variable group's scale score — the one metric the
   * server reads for the group everywhere (`services/scale_scores.py`). Read it;
   * never re-derive it from the grouping fields, which a lookalike shares. */
  is_scale_score: boolean
  last_accessed_at: string | null
  created_at: string
  updated_at: string
}

export interface MetricListResponse {
  metrics: MetricDefinitionSummaryResponse[]
  total: number
}

export interface ComputeAllResponse {
  computed: number
  errors: Array<{ metric_id: number; name: string; error: string }>
}

// Quick-compute types
export interface QuickComputeSource {
  source_type: 'dataset_column' | 'dataset_domain'
  source_id: number
}

export interface QuickComputeRequest {
  sources: QuickComputeSource[]
  metric_type: string
  config: Record<string, unknown>
  grouping_column_id: number | null
  grouping_column_id_2: number | null
  grouping_mode: GroupingMode | null
  exclude_values: string[] | null
  decompose?: boolean
  /** #1615 — the viewer alone while blind (`lib/analysis-scope.ts`); absent = every coder. */
  coder_ids?: number[] | null
}

export interface QuickComputeResponse {
  metrics: MetricDefinitionResponse[]
  computed_count: number
  reused_count: number
  /** #2036 — a variable or grouping of a chart drawn is in the participant table, which is
   *  marked out of date. A recompute here does not clear it: the chart is no fresher than the
   *  table's cells. True is a claim; false or absent is none. */
  participant_table_out_of_date?: boolean
}

// Analysis questions types
export interface AnalysisColumnItem {
  id: number
  dataset_id: number
  dataset_name: string
  column_code: string | null
  column_name: string | null
  column_text: string
  column_type: string
  scale_labels: string[] | null
  equivalence_group_id: number | null
  domain_ids: number[]
  /** #1615 (C4) — a rating score hidden from the asked scope. The pickers hide it; names still resolve. */
  withheld_while_blind?: boolean
}

export interface AnalysisDatasetGroup {
  id: number
  name: string
  columns: AnalysisColumnItem[]
  /** #1357 LIVE-07 — at least one record is linked to a participant (the server always sends
   *  it; optional so the many fixtures that build this payload need not). Only such a dataset's
   *  variables can group participants: `useGroupingVariables` offers no other, and absent reads
   *  as NOT linked there. */
  participant_linked?: boolean
}

export interface AnalysisDomainItem {
  id: number
  name: string
  member_count: number
  datasets: string[]
  /** #1615 (C4) — the group holds a rating score hidden from the asked scope. */
  withheld_while_blind?: boolean
}

export interface AnalysisDemographicItem {
  id: number
  column_name: string | null
  column_text: string
  dataset_id: number
  dataset_name: string
  subtype: string | null
  /** #1615 (C4) — a grouping variable derived from a rating score, hidden from the asked scope. */
  withheld_while_blind?: boolean
}

export interface AnalysisColumnsResponse {
  datasets: AnalysisDatasetGroup[]
  domains: AnalysisDomainItem[]
  demographics: AnalysisDemographicItem[]
  /** The participant table's dataset, or `null`. Its variables answer for a person, so they can
   *  group any dataset with linked records (`lib/grouping-scope.ts`). (Always sent; optional for
   *  the fixtures, as `participant_linked` is.) */
  people_dataset_id?: number | null
}

// Cross-tabulation types
export interface AnalysisCrossTabCell {
  count: number
  row_pct: number
  col_pct: number
  total_pct: number
}

export interface ChiSquareResult {
  statistic: number | null
  p_value: number | null
  df: number
  /** `null` when the table has a single effective row or column — it cannot
   *  express association, which is not the same as measuring none (#689). */
  cramers_v: number | null
  undefined_reason: string | null
  /** #591: displayed levels the test could not use. A declared level nobody
   *  chose is a legitimate row of the TABLE and an illegitimate row of the
   *  STATISTIC — scipy raises on the all-zero row it produces — so the two
   *  legitimately differ in dimension and the payload says by how much.
   *  Absent on older payloads; treat undefined as 0. */
  omitted_levels?: number
  /** #709: chi-square is a large-sample approximation. True when >20% of the
   *  submatrix's expected counts fall below 5, or any falls below 1. The
   *  figures below are sent with it — a threshold with no number behind it is
   *  a warning readers learn to dismiss. Absent on older payloads. */
  low_expected_warning?: boolean
  cells_below_5?: number
  cell_count?: number
  min_expected?: number | null
  /** #709: Fisher's exact p, 2x2 tables only (scipy implements no r x c
   *  version). `null` on every other shape — do NOT fall back to chi-square's
   *  p here; the point is that they are different tests. */
  fisher_exact_p?: number | null
}

export interface AnalysisCrossTabResponse {
  row_values: string[]
  col_values: string[]
  matrix: AnalysisCrossTabCell[][]
  row_totals: number[]
  col_totals: number[]
  n_shared: number
  row_column_label: string
  col_column_label: string
  chi_square: ChiSquareResult | null
  /** #1615 D295 — the axes left out while blind (a rating score): the cross-tab is then empty
   *  and this count is the only reason the response carries. */
  withheld_rating_variables?: number
  /** #2036 — either axis is in the participant table, which is marked out of date. */
  participant_table_out_of_date?: boolean
}

// Record matrix types
export interface MatrixColumnInfo {
  metric_id: number
  label: string
  metric_type: string
  /** #1229 — the stored scores predate a change to their inputs. No client screen
   * reads the JSON matrix today (both callers download the CSV, whose heading
   * carries the same fact); declared so the mirror matches the wire. */
  stale: boolean
}

export interface MatrixRowItem {
  dataset_row_id: number
  row_identifier: string | null
  dataset_name: string | null
  scores: Record<string, number | null>
}

export interface RowMatrixResponse {
  columns: MatrixColumnInfo[]
  rows: MatrixRowItem[]
}

// API functions - Metrics
export const metricsApi = {
  // #1675 D358: `coderIds` while withholding — a metric over a rating score is marked and its
  // counts left out (`withheld_rating_variables`), as #1615 decided.
  list: (projectId: number, coderIds?: string) =>
    api.get<MetricListResponse>(
      `/projects/${projectId}/metrics`, coderIds ? { params: { coder_ids: coderIds } } : undefined,
    ).then(res => res.data),
  computeAll: (projectId: number, staleOnly = false) =>
    api.post<ComputeAllResponse>(`/projects/${projectId}/metrics/compute-all`, { stale_only: staleOnly }).then(res => res.data),
  create: (projectId: number, data: {
    name: string
    metric_type: string
    config: Record<string, unknown>
    input_source_type: string
    input_source_id: number
    description?: string | null
    grouping_column_id?: number | null
    exclude_values?: string[] | null
    sequence_order?: number
  }) =>
    api.post<MetricDefinitionResponse>(`/projects/${projectId}/metrics`, data).then(res => res.data),
  update: (projectId: number, metricId: number, data: Record<string, unknown>) =>
    api.patch<MetricDefinitionResponse>(`/projects/${projectId}/metrics/${metricId}`, data).then(res => res.data),
  delete: (projectId: number, metricId: number) =>
    api.delete(`/projects/${projectId}/metrics/${metricId}`).then(res => res.data),
  bulkCreate: (projectId: number, data: { metrics: Array<{
    name: string
    metric_type: string
    config: Record<string, unknown>
    input_source_type: string
    input_source_id: number
    description?: string | null
    grouping_column_id?: number | null
    exclude_values?: string[] | null
  }> }) =>
    api.post<{ created: number; metrics: MetricDefinitionResponse[] }>(`/projects/${projectId}/metrics/bulk`, data).then(res => res.data),
  reorder: (projectId: number, metricIds: number[]) =>
    api.post(`/projects/${projectId}/metrics/reorder`, { metric_ids: metricIds }).then(res => res.data),
  quickCompute: (projectId: number, data: QuickComputeRequest, signal?: AbortSignal) => {
    const [body, params] = liftCoderIds(data)  // #1615: the route reads the scope from the query
    return api.post<QuickComputeResponse>(`/projects/${projectId}/metrics/quick-compute`, body, { signal, params }).then(res => res.data)
  },
  /** #1615 — `coderScope` (the viewer alone while blind) makes the list MARK rating scores
   * hidden from it (`withheld_while_blind`); without it nothing is marked. */
  analysisColumns: (projectId: number, coderScope?: string) =>
    api.get<AnalysisColumnsResponse>(`/projects/${projectId}/metrics/analysis-columns`, {
      params: coderScope ? { coder_ids: coderScope } : undefined,
    }).then(res => res.data),
  crossTabulation: (projectId: number, data: {
    row_column_id: number
    col_column_id: number
    include_chi_square?: boolean
    /** #1615 — the viewer alone while blind; absent = every coder. */
    coder_ids?: number[] | null
  }) => {
    const [body, params] = liftCoderIds(data)  // #1615: the route reads the scope from the query
    return api.post<AnalysisCrossTabResponse>(`/projects/${projectId}/metrics/cross-tabulation`, body, { params }).then(res => res.data)
  },
  /** #1615 — `coderScope` (the viewer alone while blind) leaves out every metric over a rating
   * score hidden from it; the CSV says so in its own words (the server's). */
  rowMatrix: (projectId: number, metricIds?: number[], format: 'json' | 'csv' = 'json', coderScope?: string) => {
    const query = new URLSearchParams()
    if (metricIds?.length) query.append('metric_ids', metricIds.join(','))
    if (coderScope) query.append('coder_ids', coderScope)
    const paramStr = query.toString() ? `?${query.toString()}` : ''
    if (format === 'csv') {
      return downloadFromApi(`/projects/${projectId}/metrics/row-matrix/csv${paramStr}`, 'row_matrix.csv')
    }
    return api.get<RowMatrixResponse>(`/projects/${projectId}/metrics/row-matrix${paramStr}`).then(res => res.data)
  },
}
