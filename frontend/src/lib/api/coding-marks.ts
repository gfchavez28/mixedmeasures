import api from './client'

/** What can be finished: a conversation, a document, or an open-text question. An
 * observation cannot be marked — its clips link to no participant. */
export type CodingMarkSourceType = 'conversation' | 'document' | 'dataset_column'

export interface CodingMarkSource {
  source_type: CodingMarkSourceType
  source_id: number
}

/** The signed-in coder's "fully coded" mark on one source (#1629). */
export interface CodingMark extends CodingMarkSource {
  marked_at: string
  /** How many codes the mark covers. */
  code_count: number
  /** Codes in use that it does not: added, brought back or merged since. */
  codes_to_check: { id: number; name: string; color: string | null }[]
  /** A question's answers added since. 0 for a conversation or a document. */
  new_answers: number
}

export interface CodingMarksResponse {
  marks: CodingMark[]
  /**
   * 🔴 How many OTHER coders marked each source — colleagues' progress. `null` unless the
   * request sent `include_others`, which only a surface that is not withholding colleagues'
   * work may do (`useBlindMode`'s `withholding`). No screen asks for it yet.
   */
  others: (CodingMarkSource & { coders: number })[] | null
}

export const codingMarksApi = {
  /** The signed-in coder's own marks on the named sources; naming none, the whole project. */
  list: (projectId: number, params?: {
    conversation_id?: number
    document_id?: number
    /** Comma-separated; `''` is no question, not every question. */
    text_column_ids?: string
    include_others?: boolean
  }) =>
    api.get<CodingMarksResponse>(`/projects/${projectId}/coding-marks`, { params }).then(r => r.data),

  /** Mark (or unmark) sources. Answers with the marks now on them. */
  set: (projectId: number, sources: CodingMarkSource[], marked: boolean) =>
    api.put<CodingMarksResponse>(`/projects/${projectId}/coding-marks`, { sources, marked }).then(r => r.data),
}
