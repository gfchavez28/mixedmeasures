import api from './client'
import type { BulkCodeResponse } from '../bulk-code-result'
import type { MagnitudeScale } from '../magnitude'

/** The Ratings page's three views (#1949): the walk, and two lists. */
export type RatingView = 'unrated' | 'rated' | 'all'

/**
 * One rating act on the Ratings page, waiting or made (#35 variant B, #1949).
 *
 * ⚠️ `scale` is REQUIRED, not nullable. An entry only reaches the queue
 * because its code declares an instrument, so a client branch for "no scale"
 * would be dead code guarding a state the server cannot emit.
 */
export interface RatingQueueEntry {
  code_id: number
  code_name: string
  code_color: string | null
  scale: MagnitudeScale
  /** Which endpoint commits it. Route through `lib/rating-commit.ts`. */
  target_kind: 'segment' | 'dataset_value'
  segment_id: number | null
  dataset_value_id: number | null
  source_type: 'conversation' | 'document' | 'observation' | 'column'
  source_id: number
  source_label: string
  /** All of it (#2116): a group's is every segment's words, one per line. */
  text: string
  start_time: number | null
  end_time: number | null
  record_identifier: string | null
  /** Segments this ONE rating covers — >1 only for a coded segment group. */
  n_targets: number
  /**
   * ⚠️ Read this, never `rating === null`: a group holding two different numbers
   * is rated and has no ONE rating.
   */
  rated: boolean
  rating: number | null
  /** The coder's different numbers on one group, ascending; empty unless there are two or more. */
  group_ratings: number[]
  /** What a merged copy of the coder's OWN coding said, ascending. Never a colleague's. */
  other_copy_ratings: number[]
}

/** One code's counts, NAMED by the server: waiting for a rating, and holding one. */
export interface RatingQueueCodeCount {
  code_id: number
  code_name: string
  /** ⚠️ Can be 0 (#1949): a code whose every segment is rated is listed too. */
  outstanding: number
  rated: number
}

/** Ratings that are kept and cannot be read or changed now, by code (D433). */
export interface NotRatableCodeCount {
  code_id: number
  code_name: string
  ratings: number
  is_active: boolean
  has_scale: boolean
}

export interface RatingQueueResponse {
  entries: RatingQueueEntry[]
  total: number
  truncated: boolean
  /** Where the next page of a LIST starts; the walk never has one. */
  next_after: string | null
  /** Of each view's entries, those that need a second look (D432), under this code and search. */
  second_looks: Record<RatingView, number>
  /** The same whatever the code or the search. */
  not_ratable: NotRatableCodeCount[]
  /**
   * Per-code coverage, most-outstanding first. Its numbers follow the SEARCH, its codes do not;
   * `lib/rating-tally.ts` reads every count on the page from it.
   *
   * ⚠️ **Each row carries its own NAME — do not look one up in `entries`.**
   * These counts span the whole queue while `entries` is a single batch, so a
   * code with nothing in the current window has no entry to be named from, and
   * a client deriving names that way shows a bare id exactly when the queue is
   * long enough for the filter to be worth having.
   */
  per_code: RatingQueueCodeCount[]
}

/**
 * What a single apply answers. ⚠️ `replaced_code_ids` (#1028) is the codes the
 * server REMOVED because the applied code is a value of a code set and this
 * coder held another value of it here — across the whole segment group. An
 * undo re-applies exactly these (`lib/apply-undo.ts`).
 */
export interface CodeApplyResult {
  segment_id: number | null
  code_id: number
  applied: boolean
  magnitude: number | null
  replaced_code_ids?: number[]
  /**
   * #1070 — the same report PER SEGMENT. A single apply fans out to a segment
   * group whose siblings can lose different values; the merged list above cannot
   * say which, and an undo that put the union back everywhere gave a sibling a
   * value it never had.
   */
  replaced_by_target?: { segment_id: number; replaced_code_ids: number[] }[]
}

// API functions - Coding
export const codingApi = {
  /**
   * #35 variant B, #1949 — this coder's applications that declare a scale, one view of them.
   *
   * ⚠️ **There is no offset, deliberately.** Entries LEAVE *unrated* as they
   * are rated, so paging into it by index skips work: ask again to advance.
   * *Rated* and *all* go on from the last entry seen: `after` is the last
   * answer's `next_after`, and *unrated* refuses it.
   */
  getRatingQueue: (projectId: number, params?: {
    view?: RatingView
    codeId?: number
    search?: string
    secondLook?: boolean
    after?: string
    limit?: number
  }, signal?: AbortSignal) =>
    api.get<RatingQueueResponse>(`/projects/${projectId}/rating-queue`, {
      params: {
        view: params?.view,
        code_id: params?.codeId,
        search: params?.search || undefined,
        second_look: params?.secondLook || undefined,
        after: params?.after,
        limit: params?.limit,
      },
      signal,
    }).then(res => res.data),
  /**
   * Apply a code; optionally with a rating (#35).
   *
   * ⚠️ `magnitude` is sent ONLY when the caller passes it — `undefined` omits
   * the key, and the server reads presence through `model_fields_set`: absent
   * means "leave any existing rating alone", an explicit `null` means UNRATE.
   * #868 (f): undoing a REMOVAL re-applies through this argument with the
   * rating captured when the entry was built, so Ctrl+Z no longer unrates.
   */
  applyCode: (segmentId: number, codeId: number, attribution?: string, magnitude?: number | null) =>
    api.post<CodeApplyResult>(
      `/segments/${segmentId}/codes/${codeId}`,
      magnitude === undefined ? { attribution } : { attribution, magnitude },
    ).then(res => res.data),
  /**
   * #35 — set or clear THIS coder's rating on an already-applied code.
   *
   * ⚠️ `null` is an explicit UNRATE and must be sent as `null`, never omitted:
   * the server distinguishes "field absent" (leave alone) from "field null"
   * (clear), so dropping the key turns an Esc-skip into a no-op.
   *
   * ⚠️ Deliberately NOT folded into `applyCode`. That endpoint returns early when
   * the application already exists, so it cannot edit one — and editing a rating
   * afterwards is the only way to correct a mis-keyed value.
   */
  setMagnitude: (segmentId: number, codeId: number, magnitude: number | null) =>
    api.patch(`/segments/${segmentId}/codes/${codeId}/magnitude`, { magnitude }).then(res => res.data),
  removeCode: (segmentId: number, codeId: number) =>
    api.delete(`/segments/${segmentId}/codes/${codeId}`).then(res => res.data),
  // #678: typed, because a partial failure arrives as a 200 body — not a throw.
  // Callers MUST route the result through lib/bulk-code-result.ts rather than
  // discarding it; the response was untyped and dropped at all ten call sites,
  // which is how a batch that applied nothing still rendered as coded.
  bulkCode: (segmentIds: number[], codeId: number, action: 'apply' | 'remove', attribution?: string): Promise<BulkCodeResponse> =>
    api.post<BulkCodeResponse>('/segments/bulk-code', { segment_ids: segmentIds, code_id: codeId, action, attribution }).then(res => res.data),
  // getProgress / getNextUncoded were removed here in Track J · J1 item 3c — all
  // three workbenches compute coverage + jump-to-uncoded client-side (coder-aware,
  // through the blind lens) from the in-memory segment list, which is strictly more
  // correct than the server could be. Backend status since Observations slab 6a:
  // `next-uncoded` is DELETED (#568 — it disagreed with invariant J-A and had no
  // callers), `coding-progress` REMAINS (also caller-less, but J-A-correct; both
  // facts are pinned in test_coding_counts.py so neither drifts unnoticed).
}
