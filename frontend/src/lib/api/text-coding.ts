import api from './client'
import { downloadFromApi } from './download'
import type { AppliedCodeDetail } from './segments'
import type { BulkTextCodeResponse } from '../bulk-code-result'

// Text Coding types
/** #844 — the page size the texts endpoint serves when a caller doesn't say.
 *
 * Mirrors `routers/text_coding.py::TEXT_PAGE_SIZE`. Kept here so a caller can
 * size its own "load more" step without hard-coding a number the server owns.
 */
export const TEXT_PAGE_SIZE = 200

export interface TextQueryParams {
  column_ids: string
  dataset_ids?: string
  hide_empty?: boolean
  record_id?: number
  search?: string
  sort_by?: string
  random_seed?: number
  quoted_only?: boolean
  /** #844: one page. Omit and the server serves `TEXT_PAGE_SIZE`. */
  limit?: number
  offset?: number
  /** #1755: By Record — each record's texts arrive together, so a page holds
   * whole records (under a seed, in the order the shuffle first reaches them). */
  group_by_record?: boolean
}

export interface TextCodingResponse {
  dataset_value_id: number
  dataset_id: number
  dataset_name: string
  dataset_row_id: number
  row_identifier: string | null
  participant_id: number | null
  participant_name: string | null
  column_id: number
  column_name: string | null
  column_text: string
  column_sequence_order: number
  value_text: string | null
  word_count: number
  is_quoted: boolean
  excerpt_id: number | null
  applied_code_ids: number[]
  applied_code_details: AppliedCodeDetail[]
  note_count: number
}

/**
 * ⚠️ #844: `texts` is ONE PAGE; every count beside it describes the whole
 * selection the filters define. `texts.length` is never a record count — the
 * #800 rule, which this endpoint now follows too.
 */
export interface TextCodingListResponse {
  texts: TextCodingResponse[]
  total_texts: number
  non_empty_texts: number
  coded_texts: number
  total_rows: number
  coded_rows: number
  /** Whether a further page exists after this one. */
  has_more: boolean
}

export interface TextCodingRecord {
  dataset_row_id: number
  row_identifier: string | null
  participant_id: number | null
  participant_name: string | null
  dataset_id: number
  dataset_name: string
  text_count: number
  linked_conversation_ids: number[]
}

export interface RecordsListResponse {
  records: TextCodingRecord[]
  total: number
}

export interface RecordContext {
  row_identifier: string | null
  participant_id: number | null
  dataset_id: number
  dataset_name: string
  linked_conversations: { id: number; name: string }[]
  demographics: { column_id: number; column_name: string | null; value: string | null }[]
  texts: { column_id: number; column_name: string | null; value: string | null; sequence_order: number }[]
  other_columns: { column_id: number; column_name: string | null; value: string | null; column_type: string; sequence_order: number }[]
  column_positions: { column_id: number; column_name: string | null; sequence_order: number; column_type: string }[]
  /** #1675 D359 — the participant table's rating columns left out while blind. */
  withheld_rating_columns: number
}

export interface TextCodingColumn {
  column_id: number
  dataset_id: number
  dataset_name: string
  column_name: string | null
  column_text: string
  column_type: string
  sequence_order: number
  total_rows: number
  non_empty_rows: number
  coded_rows: number
}

export interface CodingProgress {
  by_column: { column_id: number; column_name: string | null; coded: number; total: number }[]
  overall_texts: { coded: number; total: number }
  overall_records: { coded: number; total: number }
  /** Track J · J1 item 3c — per-coder coverage breakdown; present in multi-coder projects. */
  by_coder?: { user_id: number; coded_texts: number; coded_records: number }[]
}

export interface TextCodingViewConfig {
  view_mode: string
  focal_column_ids: number[]
  dataset_filter_ids: number[] | null
  random_seed: number | null
  context_visibility: Record<string, boolean>
  hide_empty: boolean
  starred_value_ids: number[]
  /**
   * The non-response vocabulary IN EFFECT — the project's declaration, or the
   * defaults when it has none (#816). Always the effective values.
   */
  treat_as_empty: string[]
  /**
   * 🔴 Which of the two produced the list above. The list alone cannot say: a
   * project declaring exactly the defaults is identical on the wire to one that
   * declared nothing, and "use the standard list" means something different in
   * each. Never re-derive this by comparing against a client-side copy of the
   * defaults — that is a mirror of a backend constant.
   */
  treat_as_empty_is_default: boolean
}

/**
 * What may be SENT to `PATCH /config` — deliberately not the response type
 * (#816).
 *
 * The response was doing double duty as the request, which made two states
 * inexpressible. `treat_as_empty: null` is the "go back to the standard list"
 * instruction and is DIFFERENT from omitting the field, which means "leave it
 * alone" (the backend keys on `model_fields_set`). And
 * `treat_as_empty_is_default` is the server's own statement about where the
 * list came from — sending it back would be a client asserting a fact it does
 * not own, so the type removes it.
 */
export type TextCodingConfigUpdate =
  Partial<Omit<TextCodingViewConfig, 'treat_as_empty' | 'treat_as_empty_is_default'>>
  & { treat_as_empty?: string[] | null }

/**
 * What a single apply on a response answers — the segment twin is
 * `lib/api/coding.ts::CodeApplyResult`, and `replaced_code_ids` (#1028) means
 * the same thing there.
 */
export interface TextCodeApplyResult {
  dataset_value_id: number
  code_id: number
  applied: boolean
  magnitude: number | null
  replaced_code_ids?: number[]
}

// API functions - Text Coding
export const textCodingApi = {
  // Data
  columns: (pid: number) =>
    api.get<{ columns: TextCodingColumn[] }>(`/projects/${pid}/text-coding/text-columns`).then(r => r.data),
  list: (pid: number, params: TextQueryParams) =>
    api.get<TextCodingListResponse>(`/projects/${pid}/text-coding/texts`, { params }).then(r => r.data),
  records: (pid: number, params: { column_ids: string; dataset_ids?: string; hide_empty?: boolean }) =>
    api.get<RecordsListResponse>(`/projects/${pid}/text-coding/records`, { params }).then(r => r.data),
  // #1675 D359: `coderIds` while withholding — the participant table's rating columns are left
  // out of the record's context, as the Data view leaves them out (`withheld_rating_columns`).
  recordContext: (pid: number, rowId: number, coderIds?: string) =>
    api.get<RecordContext>(
      `/projects/${pid}/text-coding/record-context/${rowId}`,
      coderIds ? { params: { coder_ids: coderIds } } : undefined,
    ).then(r => r.data),
  progress: (pid: number, params?: { column_ids?: string; coder_id?: number }) =>
    api.get<CodingProgress>(`/projects/${pid}/text-coding/coding-progress`, { params }).then(r => r.data),

  // Coding
  /**
   * Apply a code; optionally with a rating (#35, #868 d).
   *
   * ⚠️ `magnitude` is sent ONLY when the caller passes it — `undefined` omits
   * the key, and the server reads presence through `model_fields_set`: absent
   * means "leave any existing rating alone", an explicit `null` means UNRATE.
   * The undo of a REMOVAL re-applies through this argument with the rating
   * captured when the entry was built (#868 f), so Ctrl+Z does not unrate.
   */
  applyCode: (pid: number, data: { dataset_value_id: number; code_id: number; magnitude?: number | null }) =>
    api.post<TextCodeApplyResult>(
      `/projects/${pid}/text-coding/code`,
      data.magnitude === undefined
        ? { dataset_value_id: data.dataset_value_id, code_id: data.code_id }
        : data,
    ).then(r => r.data),
  /**
   * #35 / #868 (d) — set or clear THIS coder's rating on an already-applied
   * code on a dataset cell. The target rides the body, like `applyCode` here;
   * the segment sibling is `codingApi.setMagnitude`.
   *
   * ⚠️ `null` is an explicit UNRATE and must be sent as `null`, never omitted.
   */
  setMagnitude: (pid: number, data: { dataset_value_id: number; code_id: number; magnitude: number | null }) =>
    api.patch(`/projects/${pid}/text-coding/code/magnitude`, data).then(r => r.data),
  removeCode: (pid: number, params: { dataset_value_id: number; code_id: number }) =>
    api.delete(`/projects/${pid}/text-coding/code`, { params }).then(r => r.data),
  // #678: typed — a partial failure is a 200 body, not a throw. Route the result
  // through lib/bulk-code-result.ts. (bulkRemoveCode below is a different shape
  // by design: it returns deleted_count and skips nothing silently.)
  bulkCode: (pid: number, data: { dataset_value_ids: number[]; code_id: number }): Promise<BulkTextCodeResponse> =>
    api.post<BulkTextCodeResponse>(`/projects/${pid}/text-coding/bulk-code`, data).then(r => r.data),
  bulkRemoveCode: (pid: number, data: { dataset_value_ids: number[]; code_id: number }) =>
    api.post(`/projects/${pid}/text-coding/bulk-remove-code`, data).then(r => r.data),

  // Notes
  listNotes: (pid: number, params: { dataset_value_id?: number; column_ids?: string }) =>
    api.get(`/projects/${pid}/text-coding/notes`, { params }).then(r => r.data),
  createNote: (pid: number, data: { dataset_value_id: number; content: string }) =>
    api.post(`/projects/${pid}/text-coding/notes`, data).then(r => r.data),
  updateNote: (pid: number, noteId: number, data: { content?: string }) =>
    api.patch(`/projects/${pid}/text-coding/notes/${noteId}`, data).then(r => r.data),
  deleteNote: (pid: number, noteId: number) =>
    api.delete(`/projects/${pid}/text-coding/notes/${noteId}`).then(r => r.data),

  // Config
  getConfig: (pid: number) =>
    api.get<TextCodingViewConfig>(`/projects/${pid}/text-coding/config`).then(r => r.data),
  updateConfig: (pid: number, data: TextCodingConfigUpdate) =>
    api.patch<TextCodingViewConfig>(`/projects/${pid}/text-coding/config`, data).then(r => r.data),

  // Export
  /** `coder_ids` (#1530 D98): the page sends the viewer's own id while blind mode withholds —
   *  each answer's codes are then hers; absent = every coder. */
  exportCoded: (pid: number, params?: { coded_only?: boolean; column_ids?: string; coder_ids?: string }) => {
    const searchParams = new URLSearchParams()
    if (params?.coded_only) searchParams.append('coded_only', 'true')
    if (params?.column_ids) searchParams.append('column_ids', params.column_ids)
    if (params?.coder_ids) searchParams.append('coder_ids', params.coder_ids)
    const qs = searchParams.toString()
    return downloadFromApi(`/projects/${pid}/text-coding/export${qs ? '?' + qs : ''}`, 'text-coding.csv')
  },
}
