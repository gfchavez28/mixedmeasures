import type { LayerScope } from '@/lib/coding-layers'
import api from './client'
import type { AppliedCodeIdentity } from './segments'
import { EXPORT_TIMEOUT_MS } from './download'
import type { ReliabilityInterval } from '../reliability-interval'
import type { MagnitudeScale } from '../magnitude'
import type { MachineProvenance } from '@/lib/machine-coder'

// Code Analysis types
export interface CodeFrequencyItem {
  code_id: number
  code_name: string
  code_color: string | null
  is_universal: boolean
  category_id: number | null
  category_name: string | null
  category_color: string | null
  segment_count: number
  /** `null` for a universal code (#1526 D79 — `lib/universal-share.ts`). */
  segment_percentage: number | null
  conversation_count: number
  conversation_percentage: number
  // Emitted since Observations; the client type omitted both for a year, which
  // is why the summary table could only model two source kinds (#679).
  document_count: number
  document_percentage: number
  observation_count: number
  observation_percentage: number
  participant_count: number
  participant_percentage: number
  text_count: number
  row_count: number
  // text_percentage / row_percentage / total_rows: deleted by #1526 D81 — no reader since
  // #749, and their base counted an answer marked only with a universal code.
}

export interface CodeFrequencySummary {
  frequencies: CodeFrequencyItem[]
  total_coded_segments: number
  total_conversations: number
  total_participants: number
  total_codes_active: number
  unlinked_speaker_count: number
  /** J-A since #1526 D78: answers carrying a NON-universal code. `hasCoding` reads it. */
  total_coded_texts: number
  source: string
}

export interface ContextSegment {
  id: number
  sequence_order: number
  speaker_name: string | null
  speaker_color_index: number
  speaker_color: string | null
  is_facilitator: boolean
  text: string
  start_time: number | null
}

/** A sub-clip quote's span, in absolute timeline seconds (slab 5c/D29). */
export interface QuoteRange {
  start_time: number
  end_time: number
}

export interface CodedSegmentWithContext {
  id: number
  sequence_order: number
  speaker_name: string | null
  speaker_color_index: number
  speaker_color: string | null
  is_facilitator: boolean
  text: string
  start_time: number | null
  /** Observation clips only (D25): start_time+end_time = the timecode RANGE; conv/doc rows carry null. */
  end_time: number | null
  is_quoted: boolean
  /** Observation clips only (slab 5c): the SUB-CLIP quote ranges on this clip.
   * A whole-clip quote contributes nothing here — it has no range of its own,
   * and `is_quoted` already carries it. */
  quote_ranges: QuoteRange[]
  applied_code_ids: number[]
  /** #1592 — who applied each code: one per application, from the rows the chips come
   * from (so it follows the layer and, while blind, the viewer's own scope). REQUIRED. */
  applied_code_details: AppliedCodeIdentity[]
  preceding_context: ContextSegment[]
  following_context: ContextSegment[]
  participant_id: number | null
  participant_name: string | null
}

export interface ConversationSegmentGroup {
  conversation_id: number
  conversation_name: string
  segment_count: number
  segments: CodedSegmentWithContext[]
}

export interface DocumentSegmentGroup {
  document_id: number
  document_name: string
  segment_count: number
  segments: CodedSegmentWithContext[]
}

export interface ObservationSegmentGroup {
  observation_id: number
  observation_name: string
  /** The recording's length — the occurrence strip's denominator. Nullable:
   * pre-#574 .mov/.webm rows hold NULL, so consumers degrade to max clip end. */
  media_duration_seconds: number | null
  segment_count: number
  segments: CodedSegmentWithContext[]
}

export interface CodeSegmentsWithContextResponse {
  code_id: number
  code_name: string
  code_color: string | null
  category_name: string | null
  total_segments: number
  /** #969 — each kind's own total (they sum to `total_segments`), for its
   *  section's "Showing N of M". */
  conversation_total: number
  document_total: number
  observation_total: number
  /** True while ANY kind has rows past this page (#969: it was conversations' alone). */
  has_more: boolean
  conversations: ConversationSegmentGroup[]
  documents: DocumentSegmentGroup[]
  observations: ObservationSegmentGroup[]
}

export interface DemographicFilterValue {
  value: string
  participant_ids: number[]
  count: number
}

export interface DemographicFilter {
  subtype: string
  label: string
  values: DemographicFilterValue[]
}

export interface ConversationOption {
  id: number
  name: string
}

export interface DemographicFilterOptionsResponse {
  filters: DemographicFilter[]
  conversations: ConversationOption[]
  /** #1615: subtypes left out while blind (each holds a variable worked out from participant scores). */
  withheld_rating_filters?: number
}

export interface CooccurrenceCodeInfo {
  id: number
  name: string
  color: string | null
  category_name: string | null
  category_color?: string | null
  is_universal: boolean
}

export interface CooccurrenceMatrixResponse {
  codes: CooccurrenceCodeInfo[]
  matrix: number[][]
  max_cooccurrence: number
  /**
   * #1527 D83 — the units the matrix was counted over (passages, paragraphs, clips and
   * answers holding a code it shows; at the source level, the sources): the figure's N.
   * It replaced `total_coded_segments` + `total_coded_texts`, which left documents and
   * clips out (N 0 on a documents-only project, beside a matrix with pairs in it).
   */
  n_units: number
  source: string
}

// Coded texts (QualitativeAnalysisView Examples tab)
export interface CodedTextInfo {
  dataset_value_id: number
  /** #2232 — the cell's record and variable: `dataViewPath` opens the dataset at it. */
  dataset_row_id: number
  column_id: number
  value_text: string
  word_count: number
  row_identifier: string | null
  dataset_name: string
  column_name: string
  applied_code_ids: number[]
  /** #1592 — who applied each code (see `CodedSegmentWithContext`). REQUIRED. */
  applied_code_details: AppliedCodeIdentity[]
  /** #1640 — the project counts this answer as no response (the server's `is_empty_text`,
   *  over the project's own list). It stays in the list, marked, and out of the
   *  Descriptives table's shares. REQUIRED: the client never re-derives it. */
  counted_as_no_response: boolean
}

export interface DatasetTextGroup {
  dataset_id: number
  dataset_name: string
  text_count: number
  texts: CodedTextInfo[]
}

export interface CodeTextsResponse {
  code_id: number
  code_name: string
  code_color: string | null
  category_name: string | null
  total_texts: number
  has_more: boolean
  datasets: DatasetTextGroup[]
}

export interface CodeAnalysisFilterParams {
  code_ids?: string
  exclude_facilitator?: boolean
  conversation_ids?: string
  participant_ids?: string
  text_column_ids?: string
  document_ids?: string
  observation_ids?: string
  source?: 'conversations' | 'text' | 'all'
  level?: 'segment' | 'source'
  /** Track J · J1 item 4 — comma-separated coder (user) IDs; omit = all coders. */
  coder_ids?: string
  /** Track J · J2-5 — analysis coding layer: 'human' (default) or 'consensus'. */
  layer_scope?: LayerScope
}

// Source Frequencies
export interface SourceFrequenciesRequest {
  /** #1615 — sent ONLY while blind mode withholds (D102's shape): `coder_ids` is then the blind scope. */
  ratings_follow_coder_ids?: boolean
  /** #1615 (D297's Canvas path) — a Canvas embed's viewer, ONLY while withholding: its `coder_ids`
   *  is the figure's saved scope, so the ratings question is asked of the viewer instead. */
  ratings_viewer_id?: number
  code_ids?: number[] | null
  conversation_ids?: number[] | null
  text_column_ids?: number[] | null
  document_ids?: number[] | null
  observation_ids?: number[] | null
  exclude_facilitator?: boolean
  participant_ids?: number[] | null
  /** The bar chart's groups — at most one of the two (#1357 LIVE-07); build with
   *  `lib/qual-grouping.ts::groupingRequestFields`. */
  group_by_subtype?: string | null
  group_by_column_id?: number | null
  aggregation?: 'code' | 'category'
  /** Track J · J1 item 4 — coder (user) IDs to include; null/omit = all coders. */
  coder_ids?: number[] | null
  /** Track J · J2-5 — analysis coding layer: 'human' (default) or 'consensus'. */
  layer_scope?: LayerScope | null
}

export interface CodeCountEntry {
  count: number
  word_count: number
}

export interface SourceGroupData {
  total_segments: number
  total_word_count: number
  coded_segments: number
  code_counts: Record<string, CodeCountEntry>
}

/**
 * The kinds of source a code can be applied in — THE enumeration (#679).
 *
 * Declared once, here, because this is the type a new backend source kind must
 * touch: it is the shape of the wire. Every consumer that renders per-kind
 * columns, labels or icons should key a `Record<SourceKind, …>` off this, so a
 * fifth kind is a compile error at each consumer rather than a silently missing
 * column (which is exactly what #679 was — a table modelling two kinds while
 * the payload carried four).
 */
export type SourceKind = 'conversation' | 'text_column' | 'document' | 'observation'

export interface SourceEntry {
  source_type: SourceKind
  source_id: number
  source_label: string
  dataset_id: number | null
  dataset_name: string | null
  total_segments: number
  total_word_count: number
  coded_segments: number
  import_order: number | null
  code_counts: Record<string, CodeCountEntry> | null
  groups: Record<string, SourceGroupData> | null
}

export interface SourceFrequenciesTotals {
  total_segments: number
  total_word_count: number
  coded_segments: number
  total_sources: number
  total_conversations: number
  total_documents: number
  total_observations: number
  total_text_columns: number
  /**
   * #749 — `coded_segments` above pools transcript segments AND coded texts.
   * These split it, so a "% of coded texts" is never divided by a total that
   * also counted segments.
   */
  coded_transcript_segments: number
  coded_texts: number
  total_participants: number
  total_records: number
  unlinked_speaker_count: number
}

export interface CodeInfo {
  id: number
  name: string
  color: string | null
  category_id: number | null
  category_name: string | null
  category_color?: string | null
  is_universal: boolean
  numeric_id: number
  /**
   * #749 — the two counts a client CANNOT derive from `sources`: one
   * participant speaks across conversations and one record can be coded in
   * several text columns, so summing per-source counts double-counts them.
   * Under `aggregation: 'category'` these are per-CATEGORY, keyed by the same
   * id the `codes` entry carries.
   */
  participant_count: number
  record_count: number
}

export interface SourceFrequenciesResponse {
  codes: CodeInfo[]
  sources: SourceEntry[]
  totals: SourceFrequenciesTotals
  /** What `sources[].groups` were formed by — the subtype, or the column (#1357 LIVE-07);
   *  both null = ungrouped. Read through `lib/qual-grouping.ts::isGroupedPayload`. */
  group_by: string | null
  group_by_column_id?: number | null
  /** #2169 — the grouping's name, and whether a code decides who is in a group. Read through
   *  `lib/qual-chart-groups.ts`. */
  group_by_name?: string | null
  group_by_code?: boolean
}

// Demographic Comparison
export interface DemographicComparisonRequest {
  /** #1615 — sent ONLY while blind mode withholds (D102's shape). */
  ratings_follow_coder_ids?: boolean
  /** #1615 (D297's Canvas path) — a Canvas embed's viewer (see `SourceFrequenciesRequest`). */
  ratings_viewer_id?: number
  code_ids?: number[] | null
  /** The groups — EXACTLY one of the two (D166; the server refuses neither and both). Build
   *  with `lib/qual-grouping.ts::groupingRequestFields`. */
  group_by_subtype?: string
  group_by_column_id?: number
  /** #1297/#1298: per kind, absent = every source of that kind, a list = exactly
   *  those (`[]` = none). Build with `lib/qual-comparison.ts::comparisonSources`. */
  conversation_ids?: number[] | null
  text_column_ids?: number[] | null
  document_ids?: number[] | null
  observation_ids?: number[] | null
  exclude_facilitator?: boolean
  participant_ids?: number[] | null
  /** Track J · J1 item 4 — coder (user) IDs to include; null/omit = all coders. */
  coder_ids?: number[] | null
  /** Track J · J2-5 — analysis coding layer: 'human' (default) or 'consensus'. */
  layer_scope?: LayerScope | null
}

export interface GroupTotal {
  /** #1323: the denominator in `basis.unit` — participants with material, or passages. */
  n: number
  participants: number
  total_segments: number
  total_word_count: number
  /** #1626 (D243): of `participants`, those with NO coding in scope — they count as
   *  "not applied" for every code; said through `lib/coding-completeness.ts`. */
  without_coding: number
}

export interface GroupCodeStats {
  /** In `basis.unit`. */
  count: number
  /** #1421: `null` when the group has no material in the sources compared —
   *  `undefined_reason` says why. Never read it with `?? 0`. */
  proportion: number | null
  undefined_reason: string | null
  /** #1323: the passage count — a description beside the tested number, never tested. */
  passages: number
}

export interface StatTestResult {
  method: string
  statistic: number | null
  p_value: number
  /** #1323: corrected (`basis.correction`) across every code tested, shown or not (#1607);
   *  `significant` reads it. */
  p_adjusted: number | null
  significant: boolean
  effect_size: number | null
  effect_size_label: string | null
  /** #1549 (a): why `effect_size` is null while the test ran (`undefined_stats` — today
   *  `zero_cell`). Read it through `lib/stat-format.ts`; a real 0 is a value. */
  effect_size_undefined_reason?: string | null
  min_attainable_p?: number | null
  /** `false` = cannot reach significance at these group sizes under the correction. */
  can_reach_significance?: boolean | null
}

/** #1323 D3 — Δ's interval; mirrors `schemas/code_analysis.py::ComparisonInterval`. */
export interface ComparisonInterval {
  lower: number
  upper: number
  level: number
  /** `comparison_basis.CI_METHOD_*` — read through `lib/ci-label.ts`, never inferred. */
  method: string
}

export interface CodeComparisonEntry {
  code_id: number
  code_name: string
  category_name: string | null
  by_group: Record<string, GroupCodeStats>
  delta_proportion: number | null
  /** Two groups, a tested unit, both shares defined; absent from older payloads. */
  delta_ci?: ComparisonInterval | null
  test: StatTestResult | null
  test_omitted_reason?: string | null
}

/** #1323 — the stated basis (`lib/comparison-basis.ts` reads it). */
export interface ComparisonBasis {
  unit: string
  correction: string
  /** #1607: every active code that could be tested, whatever is ticked. */
  family_size: number
  /** How many of those have a row here: fewer than `family_size` when codes are ticked. */
  family_shown: number
  /** The codes left out because their coding forms these groups, by name. */
  grouping_codes: string[]
  family_reachable: number
  tarone_family_size: number
  alpha: number
  tested_groups: string[]
  test_omitted_reason: string | null
}

/** #1297/#1298 — what was counted and what was left out. */
export interface ComparisonScope {
  conversations: number
  documents: number
  text_columns: number
  observations_left_out: number
  unassigned_passages: number
  participants_without_group: number
  /** #1626 (D244): whose coding `GroupTotal.without_coding` is about — `lib/coding-completeness.ts`. */
  no_coding_scope: string
}

export interface DemographicComparisonResponse {
  groups: string[]
  group_totals: Record<string, GroupTotal>
  codes: CodeComparisonEntry[]
  /** Optional on the CLIENT only: a cached payload from an older server has none,
   *  and must not be relabelled (`comparisonMethodNote` returns null). */
  basis?: ComparisonBasis
  scope?: ComparisonScope
  /** #2036 — a column that forms the groups is in the participant table, which is marked out
   *  of date (`ParticipantTableOutOfDateNotice`). True is a claim; false or absent is none. */
  participant_table_out_of_date?: boolean
}

// Saturation
export interface SaturationPoint {
  source_index: number
  source_label: string
  source_type: string
  cumulative_unique_codes: number
  new_codes_this_source: number
  new_code_names: string[]
}

export interface SaturationResponse {
  points: SaturationPoint[]
  total_unique_codes: number
  total_sources: number
  category_level: boolean
  /** #708: what the x-axis is ordered BY. A saturation curve is entirely
   *  order-dependent, so the ordering is part of the claim, not a detail of it.
   *  Absent on older payloads — the chart then says nothing rather than
   *  asserting an ordering it cannot verify. */
  ordering?: string
}

/**
 * The saturation route's query (`GET …/code-analysis/saturation`). #1544: the three source
 * lists keep "absent" (every source of the kind) apart from `''` (none of it) — built only
 * by `lib/qual-comparison.ts::saturationParams`. The route has NO `text_column_ids`: the
 * curve walks passages, never survey answers.
 */
export interface SaturationParams {
  exclude_facilitator?: boolean
  category_level?: boolean
  conversation_ids?: string
  document_ids?: string
  observation_ids?: string
  coder_ids?: string
  layer_scope?: LayerScope
}

// Reconciliation grid (Track J · J2-5 M-1)
export interface ReconciliationCoder {
  id: number
  name: string
}

export interface ReconciliationCodeInfo {
  id: number
  name: string
  color: string | null
  /** #35 — the declared rating scale, or null. A rating renders only against it. */
  scale?: MagnitudeScale | null
}

/**
 * #35 — the rating consensus for one code on one unit: the MEDIAN of the
 * voters' ratings, and whether they differ by more than one declared step.
 * Mirrors `services/consensus.py::_decide_magnitude`.
 */
export interface ReconciliationRatingConsensus {
  rule: string // "median"
  median: number
  n_rated: number
  /** max − min of the ratings, in the scale's own units. */
  spread: number
  step: number
  /** `spread > step` — the coders differ by more than one step of the scale. */
  flag: boolean
}

export interface ReconciliationConsensusContext {
  rule: string // "unanimous" | "majority"
  agree: number
  voters: number
  /** Present only when the code carries a rating consensus (#35). */
  magnitude?: ReconciliationRatingConsensus | null
}


// ── Open-cut reliability (Observations slab 6b-A) ────────────────────────────

/**
 * What the computation did to the data before measuring it. Not diagnostics —
 * REPRODUCIBILITY: each field is a modelling choice that moves the result.
 */
export interface OpenCutDisclosure {
  tick_ms: number
  continuum_seconds: number
  /** 'recording' | 'marked_extent' — a fallback denominator must never be shown
   *  as if it were the recording's true length (#622's lesson). */
  extent_source: string
  n_merged_overlaps: number
  n_zero_length_dropped: number
  n_clips_without_times: number
  engaged_coder_ids: number[]
  excluded_coder_ids: number[]
  /** #43 — `CiUnavailableReason`: why this coefficient carries no interval when
   *  the Reliability tab's κ and α do. Rendered, never inferred. */
  ci_unavailable_reason: string | null
}

export interface UnitizingCategoryResult {
  code_id: number
  code_name: string
  n_units: number
  alpha: number | null
  interpretation: string | null
  /** Share of the continuum marked with this code — alpha's own prevalence.
   *  Deliberately NOT the same denominator as binned kappa's `prevalence`. */
  coverage_fraction: number | null
}

export interface UnitizingAlphaResponse {
  available: boolean
  reason: string | null
  n_coders: number
  coders: number[]
  overall: { alpha: number | null; interpretation: string | null } | null
  per_category: UnitizingCategoryResult[]
  disclosure: OpenCutDisclosure
  interpretation_thresholds: Record<string, number>
}

export interface BinnedKappaCodeResult {
  code_id: number
  code_name: string
  n_bins: number
  percent_agreement: number | null
  cohens_kappa: number | null
  krippendorff_alpha: number | null
  /** Always rendered beside the coefficient: most bins are empty on a long
   *  recording, so percent agreement can read ~99% while kappa collapses. */
  prevalence: number | null
  interpretation: string | null
}

export interface BinnedKappaResponse {
  available: boolean
  reason: string | null
  n_coders: number
  coders: number[]
  bin_seconds: number
  n_bins: number
  per_code: BinnedKappaCodeResult[]
  disclosure: OpenCutDisclosure
  interpretation_thresholds: Record<string, number>
}

export interface ReconciliationUnit {
  /**
   * A clip IS a Segment, so an observation unit is still 'segment'. A segment
   * GROUP is its own kind (#1334 unit 3, D35): the consensus layer decides it
   * once, so the grid lists it once. The backend field is a plain `str`, so an
   * unknown kind arrives here SILENTLY — `test_reconciliation_groups.py` reads
   * this union and holds it equal to the server's (`reconciliation._UNIT_TYPE`).
   */
  unit_type: 'segment' | 'group' | 'dataset_value'
  /** The segment's, the GROUP's or the value's own id — for a group, never a turn. */
  unit_id: number
  /**
   * The turn this row's link and own-cell actions address: the segment itself,
   * a group's FIRST visible turn (the server's remove and rate find your code on
   * any turn of the group, and an apply fans out to all of them), null for a
   * dataset value. Optional so payloads from before 1.5.9 still type-check.
   */
  anchor_segment_id?: number | null
  /** A group's visible turns in transcript order; empty for any other unit. */
  member_segment_ids?: number[]
  source_type: 'conversation' | 'document' | 'observation' | 'column'
  source_id: number
  source_label: string
  text: string
  /**
   * Observation clips only in practice: a clip's identity is its time range,
   * because `text` holds just its label and is routinely empty. Note the backend
   * field is a plain `str`, so an unknown kind arriving here fails SILENTLY at
   * runtime (types erase) rather than 500ing — the inverse of the Literal trap.
   */
  start_time: number | null
  end_time: number | null
  /** coderId → effective code ids they applied here (an engaged coder who left it blank → []). */
  by_coder: Record<string, number[]>
  /**
   * #35 — coderId → { codeId → rating } for RATED applications on scaled codes,
   * keyed by the canonical code id (the id the chips use). An unrated
   * application is absent — never 0. Optional so older payloads and fixtures
   * still type-check; absent renders as "no rating known".
   */
  ratings_by_coder?: Record<string, Record<string, number>>
  /**
   * #35 — coderId → { codeId → the rating a MERGED copy of that same
   * application carried when it differed }. The target's rating was kept and
   * sits in `ratings_by_coder`; this is the other number.
   */
  rating_conflicts_by_coder?: Record<string, Record<string, number>>
  /** source-engaged coder ids (Option B: reviewed the source). */
  engaged: number[]
  /** effective code ids in the derived consensus. */
  consensus: number[]
  /** effective code id → {rule, agree, voters[, magnitude]}. */
  consensus_context: Record<string, ReconciliationConsensusContext>
  has_disagreement: boolean
  /**
   * #35 — a SECOND fact, never folded into `has_disagreement`: two coders'
   * ratings on some scaled code differ by more than one declared step. Codes
   * can agree while ratings do not, and the row says which.
   */
  has_rating_disagreement?: boolean
  /**
   * #35 — a THIRD fact: some coder's own two copies disagreed at a merge and
   * the coder has not re-rated since. In the review set until adjudicated.
   */
  has_merge_conflict?: boolean
  /**
   * #1334 unit 3 (D37) — coderId → { codeId → the two or more ratings that
   * coder gave the code on different turns of this GROUP, ascending }. Such a
   * coder has NO rating on the group, so the code is absent from their
   * `ratings_by_coder` and from the consensus median; this is why.
   */
  group_rating_conflicts_by_coder?: Record<string, Record<string, number[]>>
  /**
   * …and a FIFTH review fact (groups only), never folded into the merge one,
   * whose words name a merged copy. Rating the code again sets one rating on
   * every turn of the group and settles it.
   */
  has_group_rating_conflict?: boolean
}

export interface ReconciliationResponse {
  available: boolean
  reason: string | null
  n_coders: number
  coders: ReconciliationCoder[]
  codes: ReconciliationCodeInfo[]
  units: ReconciliationUnit[]
  total: number
  /** #1950 — the units the source narrowing holds BEFORE the *Needs review* filter (the *All
   *  units* count). 0 means no two coders have coded the source: an empty page under the review
   *  filter is then not "every unit agrees", which `total` (counted after the filter) cannot
   *  tell apart. */
  units_in_scope: number
  has_more: boolean
}

export interface ReconciliationParams {
  source_type?: 'conversation' | 'document' | 'observation' | 'column'
  source_id?: number
  disagreements_only?: boolean
  coder_ids?: string
  limit?: number
  offset?: number
}

export interface RecomputeConsensusResponse {
  recomputed: number
  remaining: number
}

// Consensus-layer status (Track J · J2-5 M-2)
export interface ConsensusStatus {
  /** GLOBAL roster gate — the instance has >=2 selectable coders. */
  enabled: boolean
  /** This project has materialized consensus rows (offer the consensus view only when true). */
  exists: boolean
  /** Pending ConsensusStaleTarget markers for this project (>0 = consensus may be out of date). */
  stale_count: number
}

// Inter-rater reliability (Track J · J2-4 / J2-5 display)
export interface IrrCoderInfo {
  id: number
  name: string
}

export interface IrrCodeResult {
  code_id: number
  code_name: string
  n_units: number
  percent_agreement: number | null
  prevalence: number | null
  cohens_kappa: number | null
  kappa_interpretation: string | null
  krippendorff_alpha: number | null
  alpha_interpretation: string | null
  /**
   * #1505 (D43) — why κ and α carry NO band word although they have values
   * (`lib/reliability-basis.ts::VerdictWithheldReason`): fewer units than
   * `IrrResponse.verdict_min_units`. One reason per ROW — κ and α rest on the
   * same units. Absent on a payload from before 1.5.9.
   */
  verdict_withheld_reason?: string | null
  /**
   * #829 — why κ/α are null here. `no_variance` = nobody applied this code in
   * scope (or everybody did), so there is nothing to agree about. Reporting
   * κ = 1 "almost perfect" was the defect. `insufficient_n` covers ONE unit
   * too (#1505, D42): over one unit α is 0 for any disagreement.
   */
  undefined_reason: string | null
  /**
   * #43 — each coefficient's own interval, or null when the coefficient itself
   * is undefined (then `undefined_reason` above explains the blank).
   *
   * ⚠️ Two objects, not one shared `ci_method`: κ's interval is analytic and
   * α's is a bootstrap over units, so a single method field would have to lie
   * about one of them.
   */
  kappa_ci: ReliabilityInterval | null
  alpha_ci: ReliabilityInterval | null
  /**
   * #1333 — facilitator turns in scope carrying this code (they are NOT units).
   * Absent/null when facilitator turns are units, or on an older payload.
   */
  facilitator_turns_coded?: number | null
  /**
   * #35 — how α scored a difference (`lib/reliability-basis.ts::AlphaMetric`).
   * `nominal` here; the rating rows below are `interval`. Absent on older
   * payloads, and the client says nothing rather than guessing.
   */
  alpha_metric?: string | null
}

/** The declared instrument a rating row was scored on (mirrors `MagnitudeScale`). */
export interface IrrMagnitudeScale {
  min: number
  max: number
  step: number
  anchors: { value: number; label: string }[]
}

/**
 * Rating agreement for ONE code that declares a scale (#35).
 *
 * Never pooled into a headline — each code is its own instrument with its own
 * range, so there is no "overall rating α".
 */
export interface IrrMagnitudeResult {
  code_id: number
  code_name: string
  scale: IrrMagnitudeScale
  /** Units two or more coders both applied AND rated — the α basis. */
  n_units: number
  /** Applications of this code in scope by roster coders, rated or not. */
  n_applications: number
  /** …of which carry a rating. The coverage a coefficient alone would hide. */
  n_rated: number
  /** Mean |a − b| over coder pairs on shared units, in the scale's own units. */
  mean_abs_difference: number | null
  krippendorff_alpha: number | null
  alpha_interpretation: string | null
  /** #1505 (D43) — as `IrrCodeResult.verdict_withheld_reason`. */
  verdict_withheld_reason?: string | null
  /** `interval`, by the declaration (`lib/reliability-basis.ts`). */
  alpha_metric: string
  /** `insufficient_n` · `no_variance` · null. */
  undefined_reason: string | null
  alpha_ci: ReliabilityInterval | null
}

/** One VALUE of a code set, scored as the binary indicator it used to be. */
export interface IrrSetMemberResult {
  code_id: number
  code_name: string
  n_units: number
  prevalence: number | null
  percent_agreement: number | null
  krippendorff_alpha: number | null
  alpha_interpretation: string | null
  undefined_reason: string | null
}

/**
 * One coder PAIR's k×k confusion counts, in `axis` order both ways.
 *
 * ⚠️ Per pair, never pooled: with three coders a single confusion matrix is not
 * defined, because one unit would have to contribute to several cells.
 */
export interface IrrSetConfusion {
  coder_a_id: number
  coder_b_id: number
  counts: number[][]
}

/**
 * Agreement on ONE code set — a k-valued nominal variable (row 48).
 *
 * 🔴 Never pooled into `overall_alpha`: a binary presence/absence α and a
 * k-valued nominal α are different instruments.
 */
export interface IrrSetResult {
  set_id: number
  label: string
  exhaustive: boolean
  /** 🔴 `lib/code-set-basis.ts::SetBasis` — the TWELFTH stated-basis member. */
  set_basis: string
  /** `nominal`, always (`lib/reliability-basis.ts::AlphaMetric`). */
  alpha_metric: string
  n_units: number
  /** How many values the variable has — the set's member count. */
  n_values: number
  /**
   * 🔴 Occasions where a coder held TWO values at once on one unit. A
   * contradiction, not a value: the cell is dropped and counted rather than
   * resolved, because picking one would fabricate a judgement nobody made.
   */
  n_multiple_selection: number
  /** Member code ids, then `SET_NONE` (−1) when blanks are "none of these". */
  axis: number[]
  /** Axis id (as a string key) → the words for it. */
  value_names: Record<string, string>
  percent_agreement: number | null
  cohens_kappa: number | null
  kappa_interpretation: string | null
  krippendorff_alpha: number | null
  alpha_interpretation: string | null
  /** #1505 (D43) — as `IrrCodeResult.verdict_withheld_reason`. */
  verdict_withheld_reason?: string | null
  /** `degenerate` (fewer than two values) · `insufficient_n` · `no_variance` · null. */
  undefined_reason: string | null
  kappa_ci: ReliabilityInterval | null
  alpha_ci: ReliabilityInterval | null
  members: IrrSetMemberResult[]
  confusion: IrrSetConfusion[]
}

export interface IrrThresholds {
  kappa?: Record<string, number>
  alpha?: Record<string, number>
}

/** One selectable reliability scope (#829). `key` is the wire form "kind:id". */
export interface IrrSourceInfo {
  key: string
  kind: 'conv' | 'doc' | 'obs' | 'col'
  label: string
}

// ── Human-vs-machine agreement (queue row 49) ────────────────────────────────
//
// 🔴 A SEPARATE table, never pooled into the headline. These numbers describe a
// MODEL; they are not reliability and they are not validation of the coding.
// The copy that says so is `lib/machine-agreement-copy.ts`.

export interface MachineCodeAgreement {
  code_id: number
  code_name: string
  n_units: number
  /**
   * 🔴 BOTH coverage counts, on every row, and they are the disclosure: `3`
   * against `480` is a figure about a corpus one side barely touched, and no
   * coefficient can say so on its own.
   */
  human_applied: number
  machine_applied: number
  both_applied: number
  percent_agreement: number | null
  kappa: number | null
  kappa_interpretation: string | null
  /** The base rate, beside the coefficient — the prevalence-paradox teaching. */
  prevalence: number | null
  /** `no_variance` / `insufficient_n` — an undefined statistic is null WITH a reason. */
  undefined_reason: string | null
  /** #1505 (D43) — as `IrrCodeResult.verdict_withheld_reason`, decided over `n_units`. */
  verdict_withheld_reason?: string | null
}

export interface MachinePairAgreement {
  human_id: number
  human_name: string
  machine_id: number
  machine_name: string
  /** Stated even when absent, so "not recorded" is visible rather than missing. */
  machine_provenance: MachineProvenance | null
  n_units: number
  per_code: MachineCodeAgreement[]
}

export interface MachineAgreementResponse {
  available: boolean
  /** `lib/machine-agreement-copy.ts::MachineAgreementUnavailable`. */
  unavailable_reason: string | null
  pairs: MachinePairAgreement[]
  /**
   * #1333 / #1334 — the unit basis this table shares with the human one
   * (`IrrResponse.unit_basis`, `lib/reliability-basis.ts::ReliabilityUnitBasis`).
   * Optional — an older payload predates it and is not relabelled.
   */
  unit_basis?: string | null
  /** #1505 (D43) — as `IrrResponse.verdict_min_units`. */
  verdict_min_units?: number | null
}

export interface IrrResponse {
  available: boolean
  reason: string | null
  /** Every source ≥2 coders engaged — the picker's options (#829). */
  sources: IrrSourceInfo[]
  /** The scope this payload was computed on; null = pooled across all sources. */
  source: string | null
  n_coders: number
  coders: IrrCoderInfo[]
  /** "kappa+alpha" (exactly 2 coders) | "alpha" (n coders). */
  metric_label: string | null
  per_code: IrrCodeResult[]
  overall_alpha: number | null
  overall_alpha_interpretation: string | null
  /** #1505 (D43) — the headline's band withheld: its units are fewer than the floor. */
  overall_verdict_withheld_reason?: string | null
  /** #43 — a CLUSTER bootstrap over units, not over the pooled per-code rows. */
  overall_alpha_ci: ReliabilityInterval | null
  interpretation_thresholds: IrrThresholds
  /**
   * #1505 (D43) — the server's verdict floor (`reliability_basis.VERDICT_MIN_UNITS`):
   * below this many units no coefficient carries a band word. The client never
   * restates it. Absent on a payload from before 1.5.9.
   */
  verdict_min_units?: number | null
  /**
   * #35 — the stated basis: every α on this payload is over CODERS
   * (`lib/reliability-basis.ts::ReliabilityFacet`). Optional so a mocked or
   * older payload still type-checks; the client renders nothing for an absent
   * facet rather than inventing one.
   */
  reliability_facet?: string | null
  /**
   * #1333 / #1334 — what one UNIT is (`lib/reliability-basis.ts::ReliabilityUnitBasis`):
   * whether a facilitator's turns count; a group of turns counts once either way.
   * Optional — an older payload predates it and is not relabelled.
   */
  unit_basis?: string | null
  /** #1333 — facilitator turns in scope the basis left out; null when it keeps them. */
  facilitator_turns_excluded?: number | null
  /** D18 — the speakers whose turns were left out as a facilitator's, sorted. */
  facilitator_speakers?: string[] | null
  /** #35 — rating agreement per scaled code; empty when none declares a scale. */
  magnitude_per_code?: IrrMagnitudeResult[]
  /** Row 48 — the THIRD table: one α per code set, never pooled. */
  set_agreement?: IrrSetResult[]
}

export interface IrrParams {
  /** Comma-separated coder IDs; omit = all roster coders (the display always omits). */
  coder_ids?: string
  /**
   * Scope to ONE source — "conv:7" | "doc:3" | "obs:2" | "col:16" (#829).
   * ⚠️ A UNIT filter, never a coder filter: the matrix stays all-roster.
   */
  source?: string
}

// Text columns
export interface TextColumnInfo {
  column_id: number
  column_name: string | null
  column_text: string
  dataset_id: number
  dataset_name: string
  coded_count: number
}

/** Track J · Group A (#3/#13): a coder who has real codings in scope. */
export interface CoderCoverageItem {
  user_id: number
  username: string
  display_color: string | null
  archived: boolean
  /**
   * #1030 — `human` · `ai`. What lets a surface ask "has a MODEL coded THIS
   * project?" of coverage rather than the install-wide roster, and names an
   * ARCHIVED machine as one (the roster excludes archived coders). Absent reads
   * as human (`lib/coding-layers.ts::isMachineCoder`'s client rule).
   */
  coder_type?: string
}

export interface CoderCoverageResponse {
  coders: CoderCoverageItem[]
  count: number
}

// API functions - Code Analysis
export const codeAnalysisApi = {
  frequencies: (projectId: number, params?: CodeAnalysisFilterParams) =>
    api.get<CodeFrequencySummary>(`/projects/${projectId}/code-analysis/frequencies`, { params }).then(r => r.data),

  segmentsWithContext: (projectId: number, codeId: number, params?: CodeAnalysisFilterParams & {
    context_size?: number
    limit?: number
    offset?: number
    /** #1531 D102 (1.5.9): sent ONLY while blind mode withholds — each passage's chips then
     *  follow `coder_ids` (her own codes); absent, a coder filter keeps whole-unit chips. */
    chips_follow_coder_ids?: boolean
  }) =>
    api.get<CodeSegmentsWithContextResponse>(
      `/projects/${projectId}/code-analysis/codes/${codeId}/segments`, { params }
    ).then(r => r.data),

  /** #1615 (C2): `coderIds` — the viewer's id, ONLY while blind mode withholds. */
  demographicFilters: (projectId: number, coderIds?: string) =>
    api.get<DemographicFilterOptionsResponse>(`/projects/${projectId}/code-analysis/demographic-filters`,
      coderIds ? { params: { coder_ids: coderIds } } : undefined).then(r => r.data),

  /** Track J · Group A (#3/#13): distinct coders who coded a source — or, with no
   *  source selector, anywhere in the project. Derived from codings (not the
   *  roster); includes archived coders (flagged), excludes system coders. */
  coderCoverage: (projectId: number, params?: {
    conversation_id?: number
    document_id?: number
    observation_id?: number
    text_column_ids?: string
  }) =>
    api.get<CoderCoverageResponse>(
      `/projects/${projectId}/code-analysis/coder-coverage`, { params }
    ).then(r => r.data),

  textsWithContext: (projectId: number, codeId: number, params?: {
    participant_ids?: string
    text_column_ids?: string
    /** Track J · J1 item 4 — comma-separated coder (user) IDs; omit = all coders. */
    coder_ids?: string
    /** Track J · J2-5 — analysis coding layer: 'human' (default) or 'consensus'. */
    layer_scope?: LayerScope
    limit?: number
    offset?: number
    /** #1531 D102 — as `segmentsWithContext`: only while blind mode withholds. */
    chips_follow_coder_ids?: boolean
  }) =>
    api.get<CodeTextsResponse>(
      `/projects/${projectId}/code-analysis/codes/${codeId}/texts`, { params }
    ).then(r => r.data),

  cooccurrence: (projectId: number, params?: CodeAnalysisFilterParams) =>
    api.get<CooccurrenceMatrixResponse>(`/projects/${projectId}/code-analysis/cooccurrence`, { params }).then(r => r.data),

  /**
   * `config.timeout` — #1528: the Frequencies CSV is written from this read, so the export
   * passes `EXPORT_TIMEOUT_MS` (#820: an export's cost is the project's, unknowable before
   * asking; the server file it replaced had that budget). The screen keeps the 30 s default.
   */
  sourceFrequencies: (projectId: number, data: SourceFrequenciesRequest, config?: { timeout?: number }) =>
    api.post<SourceFrequenciesResponse>(`/projects/${projectId}/code-analysis/source-frequencies`, data, config)
      .then(r => r.data),

  /**
   * #1548 — the EXPORT budget, not the client's 30 s default (#957's reason, applied):
   * the code-by-group comparison measured 41.0 s on the encrypted D12 corpus at
   * 59a4fe25 (27–28 s after #1548's cheaper gather), and the abort then retried
   * (`retry: 1`), so the server ran the whole comparison twice while the panel showed
   * nothing. The cost is the project's coding volume, which the client cannot know
   * before asking, and the CSV of the same computation already has this budget
   * (`exportApi.demographicComparisonCsv` → `downloadFromApi`). One call serves the
   * page, the Canvas embed and the Canvas export. Pinned by `comparison-budget-1548.test.ts`.
   */
  demographicComparison: (projectId: number, data: DemographicComparisonRequest) =>
    api.post<DemographicComparisonResponse>(
      `/projects/${projectId}/code-analysis/demographic-comparison`, data, { timeout: EXPORT_TIMEOUT_MS },
    ).then(r => r.data),

  saturation: (projectId: number, params?: SaturationParams) =>
    api.get<SaturationResponse>(`/projects/${projectId}/code-analysis/saturation`, { params })
      .then(r => r.data),

  textColumnsWithCoding: (projectId: number) =>
    api.get<TextColumnInfo[]>(`/projects/${projectId}/code-analysis/text-columns`)
      .then(r => r.data),

  // Track J · J2-5 M-2 — drives the layer selector's "offer consensus only when it exists".
  consensusStatus: (projectId: number) =>
    api.get<ConsensusStatus>(`/projects/${projectId}/code-analysis/consensus-status`).then(r => r.data),

  // Track J · J2-5 M-1 — reconciliation grid: per-unit coder pivot + live-derived consensus.
  reconciliation: (projectId: number, params?: ReconciliationParams) =>
    api.get<ReconciliationResponse>(`/projects/${projectId}/code-analysis/reconciliation`, { params }).then(r => r.data),

  // Track J · J2-5 M-3 — sync the stored consensus layer on demand (bounded sweep).
  recomputeConsensus: (projectId: number) =>
    api.post<RecomputeConsensusResponse>(`/projects/${projectId}/code-analysis/recompute-consensus`, {}).then(r => r.data),

  // Track J · J2-4/J2-5 — inter-rater reliability (κ / α / % agreement) over the human roster.
  // #957 — the EXPORT budget, not the client's 30 s default. Pooled reliability
  // measured 46.4 s on a 1.2M-application project, so the default aborted a
  // computation that was going to succeed. Flat for #820's reason: the cost is
  // the project's coding volume, which the client cannot know before asking.
  // The budget is APPLIED, not re-derived — the R export already builds these
  // same pooled matrices under it. Pinned by `irr-budget.test.ts`.
  irr: (projectId: number, params?: IrrParams) =>
    api.get<IrrResponse>(`/projects/${projectId}/code-analysis/irr`, { params, timeout: EXPORT_TIMEOUT_MS })
      .then(r => r.data),

  /**
   * How far each MACHINE layer agrees with each person, per code (row 49).
   *
   * 🔴 Never pooled and never part of the reliability figures — it describes the
   * model. `EXPORT_TIMEOUT_MS` for `irr`'s reason: it builds the same pooled
   * matrices, one coder pair at a time.
   */
  /**
   * #1030 — `humanId` narrows the PEOPLE to one: blind mode's self-scope, so a
   * colleague's comparison never reaches the wire. Omitted = every person.
   */
  machineAgreement: (projectId: number, humanId?: number | null) =>
    api.get<MachineAgreementResponse>(
      `/projects/${projectId}/code-analysis/machine-agreement`,
      {
        timeout: EXPORT_TIMEOUT_MS,
        ...(humanId != null ? { params: { human_id: humanId } } : {}),
      },
    ).then(r => r.data),

  /** Unitizing agreement for ONE observation with open cuts (slab 6b-A). */
  unitizingAlpha: (projectId: number, observationId: number, params?: { coder_ids?: string }) =>
    api.get<UnitizingAlphaResponse>(
      `/projects/${projectId}/code-analysis/unitizing-alpha`,
      { params: { observation_id: observationId, ...params } },
    ).then(r => r.data),

  /** Time-binned agreement for ONE observation with open cuts (slab 6b-A). */
  binnedKappa: (projectId: number, observationId: number, params?: { bin_seconds?: number; coder_ids?: string }) =>
    api.get<BinnedKappaResponse>(
      `/projects/${projectId}/code-analysis/binned-kappa`,
      { params: { observation_id: observationId, ...params } },
    ).then(r => r.data),

  // Track J · J2-5 blind mode (DEC-G) — log that a coder broke blindness (audit trail).
  revealBlindMode: (projectId: number, body: { surface?: string }) =>
    api.post<{ logged: boolean }>(`/projects/${projectId}/code-analysis/reveal`, body).then(r => r.data),
}
