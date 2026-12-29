import api from './client'
import { namedBlob, EXPORT_TIMEOUT_MS } from './download'
import type { ListCorrection } from '@/lib/list-correction'
import { liftCoderIds } from './coder-scope-query'  // #1615

// Correlation types
export interface CorrelationCell {
  /** `null` when not computable — render via `lib/stat-format.ts`, never
   *  `.toFixed()` directly. `undefined_reason` says why (#689). */
  r: number | null
  /** This pair's own p, never corrected. */
  p: number | null
  /** The p after `correction` — what a star reads, through `lib/list-correction.ts`. */
  p_adjusted: number | null
  n: number
  undefined_reason: string | null
}

export interface CorrelationMatrixResponse {
  labels: string[]
  full_labels: string[]
  matrix: CorrelationCell[][]
  /** #1859 — the correction applied to `p_adjusted`, and how many pairs were TESTED. */
  correction: string
  family_size: number
  /** #1168 R7 — variable groups whose stored scale scores are out of date
   *  (`StaleScaleScoresNotice`). `[]` when fresh or for a column request. */
  stale_domain_ids: number[]
  /** #1615 D295 — the rating variables left out while blind (the server's own count). */
  withheld_rating_variables?: number
  /** #2036 — a variable it READ is in the participant table, which is marked out of date
   *  (`ParticipantTableOutOfDateNotice`). True is a claim; false or absent is none. */
  participant_table_out_of_date?: boolean
}

export interface RegressionResult {
  /** All `null` when no line could be fitted — a constant x makes scipy refuse
   *  outright, a constant y yields nan (#689). */
  slope: number | null
  intercept: number | null
  r_squared: number | null
  r: number | null
  p: number | null
  undefined_reason: string | null
}

export interface ScatterDataResponse {
  x_label: string
  y_label: string
  x: number[]
  y: number[]
  record_ids: number[]
  groups: string[] | null
  n: number
  regression: RegressionResult
  group_regressions: Record<string, RegressionResult> | null
  /** #1168 R7 — as on `CorrelationMatrixResponse`. ⚠️ No client calls the
   *  single-pair endpoint today; the type mirrors the server's. */
  stale_domain_ids: number[]
  /** #2036 — as on `CorrelationMatrixResponse`; the colour counts. */
  participant_table_out_of_date?: boolean
}

export interface ScatterPair {
  x_index: number
  y_index: number
  x_label: string
  y_label: string
  x: number[]
  y: number[]
  record_ids: number[]
  groups: string[] | null
  n: number
  regression: RegressionResult
}

export interface ScatterMatrixResponse {
  labels: string[]
  full_labels: string[]
  pairs: ScatterPair[]
  truncated: boolean
  /** #1168 R7 — as on `CorrelationMatrixResponse`. */
  stale_domain_ids: number[]
  /** #1615 D295 — as on `CorrelationMatrixResponse`. */
  withheld_rating_variables?: number
  /** #2036 — as on `CorrelationMatrixResponse`; the colour counts. */
  participant_table_out_of_date?: boolean
}

// API functions - Correlations
export const correlationsApi = {
  correlationMatrix: (projectId: number, data: {
    column_ids: number[]
    domain_ids: number[]
    correlation_type: string
    correction: ListCorrection
    /** #1615 — the viewer alone while blind (`lib/analysis-scope.ts`); absent = every coder. */
    coder_ids?: number[] | null
  }) => {
    const [body, params] = liftCoderIds(data)  // #1615: the route reads the scope from the query
    return api.post<CorrelationMatrixResponse>(`/projects/${projectId}/metrics/correlation-matrix`, body, { params }).then(res => res.data)
  },
  scatterMatrix: (projectId: number, data: {
    column_ids: number[]
    domain_ids: number[]
    id_type: string
    group_column_id?: number | null
    max_variables?: number
    /** #1615 — the viewer alone while blind (`lib/analysis-scope.ts`); absent = every coder. */
    coder_ids?: number[] | null
  }) => {
    const [body, params] = liftCoderIds(data)  // #1615: the route reads the scope from the query
    return api.post<ScatterMatrixResponse>(`/projects/${projectId}/metrics/scatter-matrix`, body, { params }).then(res => res.data)
  },
  /** Resolves to the blob AND the server's filename — see `namedBlob` (#743). */
  correlationMatrixCsv: (projectId: number, params: {
    column_ids: number[]
    domain_ids: number[]
    correlation_type: string
    correction: ListCorrection
    /** #1615 — the viewer alone while blind (`AnalysisScope.coderScope`); absent = every coder. */
    coderScope?: string
  }) =>
    api.get(`/projects/${projectId}/metrics/correlation-matrix/csv`, {
      params: {
        column_ids: params.column_ids.join(','),
        domain_ids: params.domain_ids.join(','),
        correlation_type: params.correlation_type,
        correction: params.correction,
        coder_ids: params.coderScope || undefined,
      },
      responseType: 'blob',
      // #833 — the project-scale export budget, not the 30 s client default.
      // This is `EXPORT_TIMEOUT_MS`, already decided and measured for #820; it
      // is applied here rather than re-derived. Cost scales with rows x columns
      // and the client cannot know either before asking.
      timeout: EXPORT_TIMEOUT_MS,
    }).then(res => namedBlob(res, `correlation_matrix_${params.correlation_type}.csv`)),
  scatterDataCsv: (projectId: number, params: {
    column_ids: number[]
    domain_ids: number[]
    id_type: string
    group_column_id?: number | null
    /** #1615 — the viewer alone while blind (`AnalysisScope.coderScope`); absent = every coder. */
    coderScope?: string
  }) =>
    api.get(`/projects/${projectId}/metrics/scatter-data/csv`, {
      params: {
        column_ids: params.column_ids.join(','),
        domain_ids: params.domain_ids.join(','),
        id_type: params.id_type,
        group_column_id: params.group_column_id ?? undefined,
        coder_ids: params.coderScope || undefined,
      },
      responseType: 'blob',
      // #833 — the project-scale export budget, not the 30 s client default.
      // This is `EXPORT_TIMEOUT_MS`, already decided and measured for #820; it
      // is applied here rather than re-derived. Cost scales with rows x columns
      // and the client cannot know either before asking.
      timeout: EXPORT_TIMEOUT_MS,
    }).then(res => namedBlob(res, 'scatter_data.csv')),
}
