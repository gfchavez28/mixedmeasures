/**
 * Pure helpers for turning a canvas material/block `content` config into a
 * quickCompute request. Extracted from InlineChartRenderer.tsx so they live in
 * a non-component module (consumed by both InlineChartRenderer and the canvas
 * export pipeline) — keeps Fast Refresh working for the component file.
 */
import { GROUPINGS_TRIED_KEY, savedSentence } from '@/lib/groupings-tried'
import { toComparisonChartType, type ComparisonChartType } from '@/lib/comparison-chart-types'
import { comparisonFormatting, toPatternMode, type PatternMode } from '@/lib/chart-fills'
import {
  effectiveCategoryOrder, parseCategoryOrder, selectionHasOrderedScale,
  type CategoryOrder, type ChartFormatting, type ChartType, type LabelMode,
} from '@/lib/chart-data'
import { parseSortOrder, proportionLabel, type DescriptivesChartOptions } from '@/lib/chart-options'
import { comparisonCorrection, type ComparisonCorrection } from '@/lib/list-correction'
import type {
  QuickComputeRequest,
  GroupingMode,
  SourceFrequenciesRequest,
  CodeAnalysisFilterParams,
  DemographicComparisonRequest,
  SaturationParams,
} from '@/lib/api'
import { asLayerScope, type LayerScope } from '@/lib/coding-layers'
import { serverDetailMessage } from '@/lib/api/error-utils'
import { groupingRequestFields, qualGroupingFrom, type QualGrouping } from '@/lib/qual-grouping'
import {
  comparisonSources, cooccurrenceCodeIds, cooccurrenceFilterParams, cooccurrenceNeedsAnotherCode,
  saturationParams,
} from '@/lib/qual-comparison'
import { drawsCodedShare } from '@/components/qualitative-analysis/qual-chart-data'
import {
  orientationFromToken,
  type QualChartType,
  type QualValueMode,
  type QualDenominatorMode,
  type QualSortOrder,
  type QualTimelineTableMode,
  type QualOrientation,
  type QualRelView,
  type QualComparisonChartMode,
  type QualCooccurrenceLevel,
} from '@/lib/qual-analysis-types'

/** Extract quickCompute params from material config stored in block content. */
export function extractComputeParams(content: Record<string, unknown>): {
  columnIds: number[]
  domainIds: number[]
  metricType: string
  config: Record<string, unknown>
  groupingColumnId: number | null
  groupingColumnId2: number | null
  groupingMode: GroupingMode | null
  excludeValues: string[] | null
  /** *Split by variable*: a variable group's own variables, never the group pooled (#1439). */
  decompose: boolean
} {
  // Palette config uses column_ids/domain_ids (not selected_columns/selected_domains)
  const columnIds = (content.column_ids as number[]) ?? (content.selected_columns as number[]) ?? []
  const domainIds = (content.domain_ids as number[]) ?? (content.selected_domains as number[]) ?? []
  const metricType = (content.metric_type as string) ?? 'frequency_distribution'
  const groupingColumnId = (content.grouping_column_id as number) ?? null
  const groupingColumnId2 = (content.grouping_column_id_2 as number) ?? null
  const groupingMode = (content.grouping_mode as GroupingMode) ?? null
  const excludeValues = (content.exclude_values as string[]) ?? null

  // Build config object based on metric type
  let config: Record<string, unknown> = {}
  if (metricType === 'proportion') {
    const propConfig = content.proportion_config as Record<string, unknown> | undefined
    if (propConfig) {
      config = propConfig.mode === 'numeric'
        ? { mode: 'numeric', operator: propConfig.operator, threshold_numeric: propConfig.threshold_numeric }
        : { mode: 'values', threshold_values: propConfig.threshold_values }
    }
  } else if (metricType === 'domain_aggregate') {
    config = { child_metric_type: 'mean', child_config: {}, aggregation: 'mean' }
  }

  return {
    columnIds, domainIds, metricType, config, groupingColumnId, groupingColumnId2, groupingMode, excludeValues,
    decompose: Boolean(content.decompose),
  }
}

// ── Qualitative materials (#652 slab 1) ──────────────────────────────────────
//
// The quantitative pair above assumes ONE endpoint and TWO source types. A
// qualitative config carries code_ids + four SOURCE kinds and needs a different
// endpoint, so these are siblings rather than a widening of the same function.
//
// Everything here mirrors `QualitativeAnalysisView`'s live request construction
// on purpose. Four of those details are load-bearing and silent if dropped:
//
//   1. **An empty `code_ids` list means NONE, not ALL.** The service filters
//      `if code_ids is not None`, so `[]` yields an empty codes array and an
//      empty chart. The live view never sends one because its query `enabled`
//      gate requires a non-empty selection — so a canvas embed MUST carry the
//      same gate, or it renders "no data" for a reason that is our fault.
//      (`participant_ids` is the opposite — the service tests it for truthiness,
//      so `[]` there is safely "no filter". The inconsistency is why each list
//      is handled explicitly below rather than by one generic rule.)
//   2. **The grouping is chart-type-conditional.** The view sends it (`group_by_subtype`
//      or `group_by_column_id`) only for the bar chart. A stored config keeps it regardless, so
//      sending it unconditionally would fetch DIFFERENT data than the
//      researcher saw when they saved.
//   3. **`aggregation` is derived from `code_mode`**, not stored directly.
//   4. **The show/hide flags are written to config only in their NON-default
//      state** (`show_summary_row` only when false; `show_chart_n` only when
//      true), so their defaults are asymmetric and reading them with a uniform
//      `?? false` inverts two of the three.
//
// Blind mode deliberately does NOT apply to the CODING a figure counts: the view
// narrows the sent scope to self while blind, but a canvas embed replays the
// coder scope that was SAVED. It is a snapshot of a figure. (#1615 D281: the
// quantitative path no longer behaves the same way — a quantitative embed has
// no saved coder scope and follows the viewer.)
//
// 🔴 #1615 (D297's Canvas path): the RATINGS question does follow the viewer. A
// grouping by a variable worked out from participant scores (a score band) would
// sort people by every coder's ratings, so the two grouping requests — source
// frequencies and the comparison — carry the VIEWER's id while withholding
// (`lib/analysis-scope.ts::ratingsViewerField`, spread at the call site, never
// here: these builders read the saved config alone). Its own field because this
// request's `coder_ids` is the figure's, not the viewer's. The server refuses
// such a grouping (D284, a 409) and the embed and its export print that sentence
// (`qualChartRefusal`); the counts of every other figure do not move.
//
// ── Slab 2 (saturation · co-occurrence · comparisons) ────────────────────────
//
// ⚠️ **THE FOUR ENDPOINTS DISAGREE WITH EACH OTHER ABOUT EMPTY LISTS**, all
// three variants verified in the service, and no generic request builder can be
// correct for more than one of them:
//
//   · `source-frequencies.code_ids` filters `if code_ids is not None`
//        ⇒ `[]` means **NONE**
//   · `demographic-comparison.code_ids` filters `if code_ids:`
//        ⇒ `[]` means **ALL**
//   · `saturation` takes **no `code_ids` at all**, and its source lists read as the
//        comparison's (#1544): absent ⇒ ALL SOURCES of the kind, `''` ⇒ NONE of it
//
// So each builder below mirrors ITS OWN live caller in `QualitativeAnalysisView`
// field by field. That is the discipline this seam requires; it is not
// defensive style.
//
// Two more shape traps in the same family:
//
//   · **`category_level` vs `aggregation` encode the SAME concept differently.**
//     Saturation takes `category_level: boolean`; source-frequencies takes
//     `aggregation: 'category' | undefined`. Both derive from
//     `code_mode === 'categories'`. Copying the wrong one silently changes what
//     is being counted rather than erroring.
//   · **Saturation SENDS no `text_column_ids`, `participant_ids` or `code_ids`**
//     — the view's own saturation query omits all three, so an embed must too,
//     even though the config carries them. (#1544: the question selection is still
//     READ — it decides whether an unselected passage kind is none or all.)
//
// **Demographic comparison (#1297/#1298, 1.5.9) counts conversations, documents and
// open-text answers** — each reaches a person (speaker link, `Document.participant_id`,
// the answer row's participant); observations have none and are reported as left out.
// Its source lists come from `lib/qual-comparison.ts::comparisonSources`, the view's
// own builder, so an embed and the view cannot read one selection two ways.

export interface QualComputeParams {
  request: SourceFrequenciesRequest
  /** Mirrors the qual view's query `enabled` gate — see note 1 above. */
  hasSelection: boolean
  /**
   * ⚠️ Read this BEFORE `chartType`. `buildCurrentConfig` writes `chart_type`
   * unconditionally, so a material saved from the Relationships tab still
   * carries whatever descriptives chart type was last selected — typically
   * `'heatmap'`. Dispatching on `chart_type` alone would draw a co-occurrence
   * material as a descriptives heatmap over source-frequencies data: a
   * confidently-wrong chart, which is worse than the honest empty state.
   */
  tab: string
  chartType: QualChartType
  /**
   * #685 — the Timeline's table breakdown, read from the saved config so the
   * embed draws the breakdown the researcher arranged. Absent on every material
   * saved before that landed, which is why it falls back to `'code'` — the same
   * value those materials have always rendered.
   */
  tableMode: QualTimelineTableMode
  valueMode: QualValueMode
  denominatorMode: QualDenominatorMode
  sortOrder: QualSortOrder
  /**
   * #675 — the code-axis order behind `sortOrder: 'custom'`.
   *
   * ⚠️ The #675 entry says the canvas gets this "free once the shaping honours
   * it, since `sort_order` and `custom_order` are already in the config". Half
   * true and the wrong half: `buildCurrentConfig` does WRITE `custom_order`, but
   * nothing here ever read it and `QualComputeParams` had no field for it — so
   * shaping alone would have left a custom-ordered chart rendering in import
   * order on the canvas while the analysis view showed the researcher's order.
   * The two agreed before the fix, and that agreement is the thing worth keeping.
   */
  customOrder: number[]
  orientation: QualOrientation
  /** What the saved chart groups by — `group_by` (an attribute) or `group_by_column_id` (a
   *  column, #1357 LIVE-07), read through `lib/qual-grouping.ts::qualGroupingFrom` as the page reads it. */
  grouping: QualGrouping | null
  showSummaryRow: boolean
  showRowN: boolean
  showChartN: boolean
  categoryMode: boolean
  // ── Relationships-tab axes (slab 2) ──
  relView: QualRelView
  comparisonChartMode: QualComparisonChartMode
  cooccurrenceLevel: QualCooccurrenceLevel
  showProportion: boolean
  cooccurrencePreset: string
  comparisonPalette: string
  /** The *Patterns* option beside it (`comparison_patterns`, stored only when on; absent = Off). */
  comparisonPatterns: PatternMode
  showEffectSize: boolean
  /** #1607 session E (D416) — a saved comparison's visit line ("Made in a visit that …"), or null. */
  groupingsTried: string | null
  /**
   * #1758 (AL-4) — does a co-occurrence embed count only its saved `code_ids`? TRUE only for a
   * chart saved since #1758 (`cooccurrence_follows_codes`): until then the matrix took no code
   * list at all, so every co-occurrence embed placed earlier drew every code whatever its saved
   * `code_ids` say, and keeps doing so — a figure must not change under a researcher who placed
   * it (#1757's lesson: making an inert setting act must not quietly redraw existing figures).
   */
  cooccurrenceFollowsCodes: boolean
  source: 'all' | 'conversations' | 'text'
  /**
   * ⚠️ Also reachable as `request.layer_scope`, and duplicated here ON PURPOSE
   * (#652 slab 4). For the source-frequency four it is an endpoint parameter;
   * for the Timeline it is a DISPATCH input — the chart reads the human coding
   * layer and refuses under consensus (DEC-6c-7) — and a dispatch input should
   * not be reachable only by digging into a request body.
   */
  layerScope: LayerScope
}

function idList(value: unknown): number[] {
  return Array.isArray(value) ? value.filter((n): n is number => typeof n === 'number') : []
}

/** Extract source-frequencies params from a qualitative material config. */
export function extractQualComputeParams(content: Record<string, unknown>): QualComputeParams {
  const codeIds = idList(content.code_ids)
  const conversationIds = idList(content.conversation_ids)
  const textColumnIds = idList(content.text_column_ids)
  const documentIds = idList(content.document_ids)
  const observationIds = idList(content.observation_ids)
  const participantIds = idList(content.participant_ids)
  const coderIds = idList(content.coder_ids)

  const chartType = (content.chart_type as QualChartType) ?? 'heatmap'
  const grouping = qualGroupingFrom(content.group_by, content.group_by_column_id)
  const categoryMode = content.code_mode === 'categories'
  // #1098 — through the ONE narrowing, never a ternary: `=== 'consensus' ? … :
  // 'human'` turned a chart saved on the Machine layer into a chart of PEOPLE's
  // coding on the canvas, every kind of chart, with nothing on screen to say so.
  const layerScope = asLayerScope(content.layer_scope)
  const tableMode: QualTimelineTableMode = content.timeline_table_mode === 'coder' ? 'coder' : 'code'

  const hasSourceSelection =
    conversationIds.length > 0 ||
    textColumnIds.length > 0 ||
    documentIds.length > 0 ||
    observationIds.length > 0

  return {
    request: {
      code_ids: codeIds,
      conversation_ids: conversationIds,
      text_column_ids: textColumnIds,
      document_ids: documentIds,
      observation_ids: observationIds,
      exclude_facilitator: content.exclude_facilitator !== false,
      participant_ids: participantIds.length > 0 ? participantIds : undefined,
      // Note 2 — bar chart only, exactly as the view sends it (either kind, #1357 LIVE-07).
      ...(chartType === 'bar' ? groupingRequestFields(grouping) : {}),
      aggregation: categoryMode ? 'category' : undefined,
      coder_ids: coderIds.length > 0 ? coderIds : null,
      layer_scope: layerScope,
    },
    hasSelection: codeIds.length > 0 && hasSourceSelection,
    layerScope,
    tableMode,
    tab: (content.tab as string) ?? 'descriptives',
    chartType,
    valueMode: (content.value_mode as QualValueMode) ?? 'count',
    denominatorMode: (content.denominator_mode as QualDenominatorMode) ?? 'total',
    sortOrder: (content.sort_order as QualSortOrder) ?? 'import',
    customOrder: idList(content.custom_order),
    // The stored value is the URL TOKEN ('sr'/'cr') — see qual-analysis-types.
    orientation: orientationFromToken(content.orientation),
    grouping,
    // Note 4 — absent means SHOWN for these two...
    showSummaryRow: content.show_summary_row !== false,
    showRowN: content.show_row_n !== false,
    // ...and absent means HIDDEN for this one.
    showChartN: content.show_chart_n === true,
    categoryMode,
    source: (content.source as 'all' | 'conversations' | 'text') ?? 'all',
    relView: (content.rel_view as QualRelView) ?? 'cooccurrence',
    comparisonChartMode: (content.comparison_chart_mode as QualComparisonChartMode) ?? 'table',
    cooccurrenceLevel: (content.cooccurrence_level as QualCooccurrenceLevel) ?? 'segment',
    showProportion: content.show_proportion === true,
    cooccurrencePreset: (content.cooccurrence_preset as string) ?? 'green',
    comparisonPalette: (content.comparison_palette as string) ?? 'default',
    comparisonPatterns: toPatternMode(content.comparison_patterns),
    // Defaults TRUE in the view (`showEffect` param defaults to '1') and is
    // always written — but an older config may predate the key, so absent must
    // mean shown, not hidden.
    showEffectSize: content.show_effect_size !== false,
    groupingsTried: savedSentence(content[GROUPINGS_TRIED_KEY], 'codes'),
    // #1758: absent (every chart saved before it) means every code, as it always drew.
    cooccurrenceFollowsCodes: content.cooccurrence_follows_codes === true,
  }
}

/**
 * WHICH CHART a saved qualitative config describes — the single discriminant.
 *
 * ⚠️ It takes **four** config keys, because the analysis view selects a chart
 * along four axes and only one of them is `chart_type`:
 *
 *   `tab` ──┬─ 'descriptives'  → `chart_type`
 *           └─ 'relationships' → `rel_view` ──┬─ 'cooccurrence' → done
 *                                             └─ 'comparisons'  → `comparison_chart_mode`
 *
 * `buildCurrentConfig` writes ALL of them unconditionally, so a Relationships
 * material still carries a stale, perfectly drawable `chart_type` (typically
 * `'heatmap'`). Reading that key first draws a co-occurrence material as a
 * Descriptives heatmap over source-frequencies data — confidently wrong, which
 * is worse than the honest "not yet" message.
 *
 * Returning ONE kind (rather than exposing the axes) is what stops the
 * renderer, the router, the export tables and the user-facing message from each
 * re-deriving the dispatch and disagreeing. Adding a chart type = one entry
 * here plus a case in each consumer, and TypeScript finds the consumers.
 *
 * `null` = "this build cannot draw it". Since slab 4 shipped the Timeline, the
 * only member left is `qual_content` — which is unreachable dead code (the save
 * gate offers only Descriptives and Relationships), so nothing reachable
 * returns null today. Keep the arm anyway: it is what makes a NINTH kind added
 * here fail visibly at its consumers instead of rendering blank.
 */
export type QualChartKind =
  | 'heatmap'
  | 'bar'
  | 'stacked_bar'
  | 'summary'
  | 'saturation'
  | 'timeline'
  | 'cooccurrence'
  | 'comparison_table'
  | 'comparison_bar'

const SOURCE_FREQUENCY_CHART_TYPES: ReadonlySet<QualChartType> = new Set<QualChartType>([
  'heatmap',
  'bar',
  'stacked_bar',
  'summary',
])

export function qualChartKind(params: QualComputeParams): QualChartKind | null {
  if (params.tab === 'descriptives') {
    if (SOURCE_FREQUENCY_CHART_TYPES.has(params.chartType)) return params.chartType as QualChartKind
    if (params.chartType === 'saturation') return 'saturation'
    if (params.chartType === 'timeline') return 'timeline'
    return null
  }
  if (params.tab === 'relationships') {
    if (params.relView === 'cooccurrence') return 'cooccurrence'
    return params.comparisonChartMode === 'bar' ? 'comparison_bar' : 'comparison_table'
  }
  return null
}

export function isQualChartRenderable(params: QualComputeParams): boolean {
  return qualChartKind(params) !== null
}

/**
 * #1758 (review) — a co-occurrence saved BEFORE #1758 drew every code whatever its saved
 * `code_ids` say (the matrix took no code list then). Two readers ask it: the Canvas builder
 * (through `cooccurrenceFollowsCodes`) and `useQualitativeAnalysis.loadMaterial`, which must not
 * restore those ticks into a page whose matrix now follows them — reopening the chart from the
 * Materials list or *Open in Analysis* would draw another figure than the one saved.
 */
export function savedCooccurrenceDrawsEveryCode(config: Record<string, unknown>): boolean {
  const params = extractQualComputeParams(config)
  return qualChartKind(params) === 'cooccurrence' && !params.cooccurrenceFollowsCodes
}

/**
 * #1529 D94 (1.5.9) — does this source-frequency embed draw a share of the CODED total? The summary
 * table always does (*% of Coded*); a heatmap, bar or stacked bar only under *Proportion · Coded
 * only* (`qual-chart-data.ts::drawsCodedShare`, the rule the charts themselves apply). Decides
 * whether `figure-baseline.ts::fingerprintSourceFrequencies` records the universal rows, so an
 * embed whose drawn shares changed says so and one that draws counts stays quiet.
 */
export function sourceFrequencyDrawsCodedShare(params: QualComputeParams): boolean {
  switch (qualChartKind(params)) {
    case 'summary':
      return true
    case 'heatmap':
    case 'bar':
    case 'stacked_bar':
      return drawsCodedShare(params.valueMode, params.denominatorMode)
    default:
      return false
  }
}

/**
 * Does this chart have everything it needs to be fetched at all?
 *
 * Deliberately per-kind, because the four endpoints do NOT share a notion of
 * "enough to ask":
 *   · the source-frequency four need codes AND a source (an empty `code_ids`
 *     means none, so asking would return an empty chart that reads as our bug);
 *   · **saturation needs nothing** — it has no `code_ids`, and a config with no
 *     source saved is every source (#1544: one with a selection is exactly that);
 *   · **comparisons need a grouping** (`group_by` or `group_by_column_id`) — the view
 *     builds a null request without one and never fires;
 *   · **co-occurrence needs nothing from the config** — except, for a chart saved since
 *     #1758 (`cooccurrenceFollowsCodes`), not exactly ONE ticked code (no ticks = every
 *     code; earlier charts are every code whatever their `code_ids` say);
 *   · **the Timeline needs codes AND a source** — see the note on its branch,
 *     which is spelled out rather than falling through to the shared tail
 *     because the config alone argues for the opposite answer.
 */
export function qualChartHasEnoughToFetch(params: QualComputeParams): boolean {
  const kind = qualChartKind(params)
  if (kind === null) return false
  if (kind === 'saturation') return true
  // #1758: a chart saved since it counts its ticked codes, and one ticked code is no matrix —
  // the view's own empty state (`cooccurrenceNeedsAnotherCode`), so the save gate refuses it too.
  if (kind === 'cooccurrence') {
    return !(params.cooccurrenceFollowsCodes && cooccurrenceNeedsAnotherCode(params.request.code_ids?.length ?? 0))
  }
  if (kind === 'comparison_table' || kind === 'comparison_bar') return params.grouping != null
  if (kind === 'timeline') {
    // ⚠️ `code_ids: []` means TWO contradictory things on this path, and this
    // branch is the tie-break (#652 slab 4).
    //
    //   · `QualitativeAnalysisView::timedCodes` — empty selection ⇒ ALL ACTIVE
    //     codes, and `generateAutoName()` even NAMES such a material
    //     "All codes", agreeing with it;
    //   · `hasQualSelection` (= codes AND ≥1 source) gates the entire
    //     Descriptives body, so with no codes selected the view renders its
    //     empty state and the chart never mounts.
    //
    // The GATE is what the researcher actually saw, so the embed reproduces the
    // gate — which keeps the "all active" branch as dead here as it is there.
    // Do not "fix" this to render all codes on the strength of the name.
    return params.hasSelection
  }
  return params.hasSelection
}

/*
 * #749 — the summary table's SECOND endpoint is gone.
 *
 * `qualChartNeedsFrequencies` / `buildQualFrequencyParams` existed because
 * `QualSummaryTable` drew its per-kind columns and totals from
 * `code-frequencies` while everything else came from `source-frequencies`. Both
 * halves now come from the one payload, so a canvas summary embed makes one
 * request instead of two — and it can no longer render a selection-scoped body
 * above a project-scoped totals row.
 */

/**
 * Saturation params — the view's own builder (`lib/qual-comparison.ts::saturationParams`),
 * so the embed and its export read a saved selection exactly as the view does.
 *
 * ⚠️ Deliberately NARROWER than the other builders: no `code_ids` (the endpoint
 * has no such parameter), no `participant_ids` (`FILTER_NOT_APPLIED.saturation`). The curve
 * is "unique codes accumulated as sources are added", so it is scoped by SOURCE
 * only. 🔴 #1544: the saved QUESTION selection is read — never sent (the route walks
 * passages only) — because it decides whether an empty passage kind means none of it or
 * every source of it: a saved selection holding only questions is an empty curve.
 *
 * Note `category_level` is a BOOLEAN here where source-frequencies takes
 * `aggregation: 'category'` — same concept, two encodings, both derived from
 * `code_mode`.
 */
export function buildQualSaturationParams(params: QualComputeParams): SaturationParams {
  const req = params.request
  const csv = (ids: number[] | null | undefined) => (ids && ids.length > 0 ? ids.join(',') : undefined)
  return saturationParams({
    exclude_facilitator: req.exclude_facilitator,
    category_level: params.categoryMode,
    coder_ids: csv(req.coder_ids),
    layer_scope: req.layer_scope ?? 'human',
  }, {
    conversations: req.conversation_ids ?? [], textColumns: req.text_column_ids ?? [],
    documents: req.document_ids ?? [], observations: req.observation_ids ?? [],
  })
}

/**
 * Co-occurrence filter params — mirrors the view's `cooccurrenceParams`.
 *
 * ⚠️ `code_ids` ONLY for a chart saved since #1758 (`cooccurrenceFollowsCodes`), through the
 * view's own rule (`cooccurrenceCodeIds`: the ticked codes, none = every code). A chart saved
 * before it drew every code — the matrix took no code list then — and keeps drawing every code.
 * `level` is NOT set here — `QualCooccurrence` merges its own.
 */
export function buildQualCooccurrenceParams(params: QualComputeParams): CodeAnalysisFilterParams {
  // Inlined when #749 removed the summary table's second fetch — this became
  // the only caller of the shared builder, and a one-caller indirection named
  // after the other chart type reads as if the two still share a contract.
  const csv = (ids: number[] | null | undefined) => (ids && ids.length > 0 ? ids.join(',') : undefined)
  const req = params.request
  // #1527 D84: the source lists through the view's own builder — a saved selection is
  // counted exactly, an unselected kind as none (it counted in full until 1.5.9).
  return cooccurrenceFilterParams({
    exclude_facilitator: req.exclude_facilitator,
    participant_ids: csv(req.participant_ids),
    source: params.source,
    coder_ids: csv(req.coder_ids),
    layer_scope: req.layer_scope ?? 'human',
    code_ids: params.cooccurrenceFollowsCodes ? cooccurrenceCodeIds(req.code_ids ?? []) : undefined,
  }, {
    conversations: req.conversation_ids ?? [], textColumns: req.text_column_ids ?? [],
    documents: req.document_ids ?? [], observations: req.observation_ids ?? [],
  })
}

/**
 * Demographic-comparison request — mirrors the view's `comparisonRequest`.
 *
 * Returns `null` without a grouping, exactly as the view does, so the caller
 * cannot accidentally fire a request the analysis surface would never send.
 *
 * #1297/#1298 (1.5.9): the four source lists go through `comparisonSources`, the
 * view's own builder — nothing saved selects every source; anything saved selects
 * exactly that. ⚠️ An OLD material keeps its saved lists, so a comparison saved with
 * documents selected (ignored until 1.5.9) now counts them: the upgrade note's
 * "recheck" item, not a regression.
 */
export function buildQualComparisonRequest(params: QualComputeParams): DemographicComparisonRequest | null {
  if (!params.grouping) return null
  const req = params.request
  const nonEmpty = (ids: number[] | null | undefined) => (ids && ids.length > 0 ? ids : undefined)
  return {
    ...groupingRequestFields(params.grouping),
    code_ids: nonEmpty(req.code_ids),
    ...comparisonSources({
      conversations: req.conversation_ids ?? [], textColumns: req.text_column_ids ?? [],
      documents: req.document_ids ?? [], observations: req.observation_ids ?? [],
    }),
    exclude_facilitator: req.exclude_facilitator,
    participant_ids: nonEmpty(req.participant_ids),
    coder_ids: req.coder_ids ?? null,
    layer_scope: req.layer_scope ?? 'human',
  }
}

/**
 * #1615 (D284 on the Canvas) — what a qualitative embed says when its grouping request is
 * REFUSED: the server's own sentence for a 409 (it names the variable and why — *"“Score group”
 * cannot form groups while blind: …"*), read by the embed AND by the export, so the chart, its
 * Markdown/HTML and its Word fallback say the same words. Any other failure → `null`, and the
 * caller keeps its own words (the embed's *Chart unavailable*).
 */
export function qualChartRefusal(error: unknown): string | null {
  const status = (error as { status?: unknown } | null)?.status
  return status === 409 ? serverDetailMessage(error) : null
}

// ── Quantitative CROSS-TAB materials (#823g / #832) ──────────────────────────
//
// 🔴 **A cross-tab is the one descriptives type that needs its OWN endpoint**,
// and #823(g) taught only the RENDERER about it. `lib/canvas-export.ts` kept
// falling through to `quickCompute` → `metricsToMarkdownTable`, which has no
// `cross_tab` case, so the export emitted the marginal frequency distribution
// where a cross-tabulation belongs — the second axis silently absent.
//
// ⚠️ **Round 3 did not create the export defect; it created the DIVERGENCE**,
// which is worse. Before it, the renderer printed the literal token
// `"cross_tab chart"` and the export emitted the wrong table: both useless,
// consistently. After it the canvas was right and `.md` was wrong, so nothing
// on screen gave the researcher a reason to doubt the file.
//
// 🔴 **These live here, beside `extractComparisonParams`, for the reason #824
// exists.** The renderer derived the two axis ids inline (`cross_tab_column_id`
// for the column, `columnIds[0]` when exactly one variable is selected for the
// row). Re-inlining that in the export would be a SECOND derivation of one
// question — the shape that made a panel advertise a chord firing a different
// code. One derivation, two consumers.

export interface CrossTabEmbedParams {
  /** The POST body for `metricsApi.crossTabulation`, or null when unusable. */
  request: {
    row_column_id: number
    col_column_id: number
    include_chi_square: boolean
  } | null
  /** `'count' | 'row_pct' | 'col_pct' | 'total_pct'` — mirrors the saved view. */
  display: string
  /** `'reversed'` flips both axes; anything else leaves them alone. */
  scaleOrder: string
}

/**
 * Is this material config a quantitative cross-tabulation?
 *
 * ⚠️ Keyed on `chart_type` ALONE. `'cross_tab'` is not a default any writer
 * omits (`buildCurrentChartConfig` writes the chart type it drew), so its
 * presence is unambiguous. It is asked AFTER the R&C marker in `quantChartKind`
 * because `chart_type` is a Descriptives key the saver writes on EVERY tab (only
 * the R&C keys were scoped to their sub-view, #1315), so a correlation saved
 * after a cross-tab visit carries it. The MISSING-axis case is a separate
 * question — see `extractCrossTabParams`, which answers it with a null request
 * rather than by denying the material is a cross-tab.
 */
export function isCrossTabMaterialConfig(
  content: Record<string, unknown> | null | undefined,
): boolean {
  if (!content || typeof content !== 'object') return false
  return content.chart_type === 'cross_tab'
}

/**
 * The cross-tab request and display options a saved material implies.
 *
 * ⚠️ **A null request means "configured incompletely", not "not a cross-tab".**
 * The two consumers answer it differently and both are right: the renderer says
 * *"This cross-tab has no comparison column saved."* (an embed cannot prompt for
 * the missing axis the way the analysis view can), and the export emits nothing
 * — the same thing it does for every other unusable config, rather than a table
 * of whatever `quickCompute` happened to return.
 *
 * ⚠️ **The row axis is the selection, not a stored id.** A cross-tab is defined
 * over exactly one row variable, so a material carrying two or more selected
 * columns has no row axis — `columnIds[0]` would silently pick one.
 */
export function extractCrossTabParams(
  content: Record<string, unknown>,
): CrossTabEmbedParams {
  const { columnIds } = extractComputeParams(content)
  const rowColumnId = columnIds.length === 1 ? columnIds[0] : null
  const colColumnId = (content.cross_tab_column_id as number) ?? null

  return {
    request: (rowColumnId != null && colColumnId != null)
      ? { row_column_id: rowColumnId, col_column_id: colColumnId, include_chi_square: true }
      : null,
    display: (content.cross_tab_display as string) ?? 'count',
    scaleOrder: (content.scaleOrder as string) ?? 'natural',
  }
}

/** The saved chart type, `bar` by the name it has now (as `loadMaterial` reads it); `null` = none was saved. */
export function savedChartType(content: Record<string, unknown>): ChartType | null {
  return content.chart_type === 'bar' ? 'horizontal_bar' : (content.chart_type as ChartType) ?? null
}

export interface SavedDescriptivesChart {
  /** Handed whole to `DescriptivesChart`. ⚠️ `categoryOrder` is the SAVED one: draw `drawnCategoryOrder`. */
  options: DescriptivesChartOptions
  /** Metric ids, for `orderMetrics`. */
  customOrder: number[]
  labelMode: LabelMode
  showChartN: boolean
}

/**
 * How a saved descriptives chart is drawn: its settings, read ONCE for the embed and for the export's
 * tables, as `AnalysisView.tsx::loadMaterial` reads them when it reopens the chart.
 *
 * 🔴 The return type is what makes it complete. `DescriptivesChartOptions`' members are all required,
 * so a setting added to the page does not compile until it is read here; before, the Canvas passed
 * the ones someone had remembered, and a saved log axis, intervals, sample sizes, line style and order
 * were dropped (#1967, #1442). `saved-chart-settings-1967.test.tsx` holds every key the page saves.
 */
export function savedDescriptivesChart(content: Record<string, unknown>): SavedDescriptivesChart {
  const list = <T,>(v: unknown) => (Array.isArray(v) ? v as T[] : [])
  const p = (content.proportion_config ?? {}) as Record<string, unknown>
  return {
    options: {
      display: content.display === 'count' ? 'count' : 'percentage',
      scaling: content.scaling === 'absolute' ? 'absolute' : 'relative',
      sortOrder: parseSortOrder(content.sort),
      categoryOrder: parseCategoryOrder(content.scaleOrder),
      hiddenResponseOptions: list<string>(content.hiddenResponseOptions),
      hiddenGroupValues: list<string>(content.hidden_group_values),
      groupOrganization: content.group_organization === 'group-first' ? 'group-first' : 'variable-first',
      showVariableN: content.showVariableN === 'differing' || content.showVariableN === 'all' ? content.showVariableN : 'off',
      showGroupN: Boolean(content.showGroupN),
      showCI: Boolean(content.showCI),
      axisTransform: content.axis_transform === 'log' ? 'log' : 'linear',
      showErrorBand: Boolean(content.show_error_band),
      lineStyle: content.line_style === 'markers' ? 'markers' : 'connected',
      lineOverlay: Boolean(content.line_overlay),
      divergingMode: Boolean(content.diverging),
      divergingCenter: typeof content.diverging_center === 'string' && content.diverging_center ? content.diverging_center : null,
      // Numeric or values as `extractComputeParams` asks for it, so the heading names what was counted.
      proportionLabel: content.proportion_config == null ? undefined : proportionLabel(String(content.metric_type), {
        mode: p.mode === 'numeric' ? 'numeric' : 'values',
        operator: String(p.operator ?? '>='),
        threshold: Number(p.threshold_numeric ?? 4),
        values: list<string>(p.threshold_values),
      }),
    },
    customOrder: list<number>(content.custom_order),
    labelMode: content.label_mode === 'short' ? 'short' : 'full',
    showChartN: Boolean(content.showChartN),
  }
}

type VariableList = readonly { id: number; column_type: string; domain_ids: number[] }[]

/** Whether drawing the chart needs the project's variables: their types (*Most common first*) or their short names. */
export function needsVariableList(saved: SavedDescriptivesChart): boolean {
  return saved.options.categoryOrder === 'count_desc' || saved.labelMode === 'short'
}

/**
 * #1813 (c) — *Category order* as the page DRAWS it, not only as the chart saved it: *Most common first*
 * on a nominal variable stands down to Natural once a variable the chart reads has an order of its own
 * (retyped to ordinal, say), by the page's own rule. `null` = the variables could not be read: Natural,
 * the order that never scrambles a scale.
 */
export function drawnCategoryOrder(
  saved: CategoryOrder,
  variables: VariableList | null,
  selection: { columnIds: number[]; domainIds: number[] },
  chartType: ChartType | null,
): CategoryOrder {
  if (saved !== 'count_desc') return saved
  return effectiveCategoryOrder(saved, {
    selectionHasOrderedScale: variables == null
      || selectionHasOrderedScale(variables, new Set(selection.columnIds), new Set(selection.domainIds)),
    chartType,
  })
}

/** Build the quickCompute API request from extracted params. */
export function buildRequest(params: ReturnType<typeof extractComputeParams>): QuickComputeRequest {
  const sources = [
    ...params.columnIds.map(id => ({ source_type: 'dataset_column' as const, source_id: id })),
    ...params.domainIds.map(id => ({ source_type: 'dataset_domain' as const, source_id: id })),
  ]
  return {
    sources,
    metric_type: params.metricType,
    config: params.config,
    grouping_column_id: params.groupingColumnId,
    grouping_column_id_2: params.groupingColumnId2,
    grouping_mode: params.groupingMode,
    exclude_values: params.excludeValues,
    // Left out unless asked for, as the page sends it (`useQuickCompute`); the server refuses to
    // split a Group Aggregate, which the page never offers (an edited or imported file could hold it).
    ...(params.decompose && params.metricType !== 'domain_aggregate' ? { decompose: true } : {}),
  }
}

// ── #795: which of this embed's variables need recomputing ───────────────────

/**
 * The variables feeding this chart that are COMPUTED and out of date.
 *
 * 🔴 **What this signal is, and what it is NOT.** A canvas chart embed is
 * LIVE — `InlineChartRenderer` re-fetches through `quickCompute` on every
 * render — so its figures are never "old" and the dead `isStale` prop's "Data
 * stale" wording could not have been true. What CAN be wrong is upstream: a
 * computed column whose dependency changed and has not been recomputed still
 * holds its earlier values, so a chart reading it draws those.
 *
 * ⚠️ **It does NOT mean "these numbers changed since you wrote the prose
 * around them".** That is the thing a researcher actually wants from a canvas
 * and the app cannot answer it — no baseline is stored anywhere to diff
 * against. Filed separately (#808). Do not reword this to imply it.
 *
 * ⚠️ **A saved chart's staleness is a different flag.** `lib/chart-export.tsx`
 * rolls up `MetricDefinition.stale`; an embed computes ad-hoc and has no
 * MetricDefinition, so that precedent does not transfer — which is why this
 * reads the COLUMN's flag off the analysis-columns payload instead.
 *
 * Domains are included because a variable group's scale score aggregates its
 * member columns, so a stale member makes the group's number stale too; the
 * membership rides `domain_ids` on each column, so one project-wide payload
 * answers both without a second request.
 */
export function staleComputedInputs<
  T extends { id: number; stale?: boolean; domain_ids?: number[] },
>(
  params: Pick<ReturnType<typeof extractComputeParams>, 'columnIds' | 'domainIds'>,
  allColumns: T[],
): T[] {
  const columnIds = new Set(params.columnIds)
  const domainIds = new Set(params.domainIds)
  if (columnIds.size === 0 && domainIds.size === 0) return []
  return allColumns.filter(
    c =>
      c.stale === true &&
      (columnIds.has(c.id) || (c.domain_ids ?? []).some(d => domainIds.has(d))),
  )
}

// ── Quantitative COMPARISON materials (#817) ─────────────────────────────────
//
// 🔴 **A comparison embed used to render a DIFFERENT figure, silently.**
// Measured on the GSS canvas: *"Comparison · Trust scale A (Depends = middle)
// by degree"* drew
//
//     Metric                             1       2       3
//     Trust scale A (Depends = middle)   47.1%   6.3%    46.6%
//
// — the pooled frequency distribution of the scale — with `F = 690.88`, the
// per-group n/M/SD, the p-value, ω² and the whole Tukey block absent, and
// nothing on screen saying a substitution had happened.
//
// **The mechanism, and the filed entry describes it the wrong way round.** It
// says `isComparison` routes `comparison_table` through the qualitative API "so
// a quantitative comparison falls past it". The qualitative branch never sees
// it at all: `isQualitativeMaterialConfig` keys on `code_mode`/`code_ids`, which
// a quantitative comparison has neither of, so it lands in the quantitative
// branch — **which only knows how to draw METRICS via `quickCompute`.** There
// was no quantitative-comparison renderer to fall past. `chart_type` is absent
// on these configs, so `detectChartType` picked `heatmap` from the frequency
// metrics and drew a plausible, wrong table.
//
// ⚠️ **CORRELATION and SCATTER materials had the same fall-through — closed by
// #831**, which made the saver write `rc_view` UNCONDITIONALLY. That fix was
// half right: it wrote `rc_view` on EVERY tab, so a Descriptives chart carried
// `rc_view: 'correlations'` and was refused on the canvas, or — saved after a
// visit to Comparisons — `rc_view: 'comparisons'` plus `compare_by`, and was
// drawn as a group comparison under the frequency chart's title (#1315).
//
// 🔴 **#1315 — `rc_view` IS THE R&C MARKER, AND IT CAN BE TRUSTED NOW, for three
// reasons together:**
//   1. the saver writes each R&C key only on its own sub-view, and `rc_view`
//      only on the two R&C views (`AnalysisView::buildCurrentChartConfig`);
//   2. the backend repair (`services/material_config.py::normalise_rc_keys`, at
//      startup, after a restore and after a `.mmproject` import) strips every
//      R&C key from a stored Descriptives material and from every canvas copy
//      of it, and STAMPS `rc_view` on an R&C material saved before #831 —
//      which closes #831's accepted legacy default-Pearson residual;
//   3. ONE function, `quantChartKind`, decides the kind for BOTH the renderer
//      and the export, so their order cannot diverge again. It had: the
//      renderer asked "comparison?" first and the export "correlation?" first,
//      so a comparison carrying `show_scatter` drew on the canvas and exported
//      as "Chart data not available".
//
// ⚠️ **The residual: an ORPHAN embed** — one whose material row was deleted. The
// repair joins an embed to its row (`source_tab` + `material_type` decide), so
// it cannot reach an orphan, and an orphan saved by a pre-#1315 build keeps
// whatever the old saver leaked. That is why `quantChartKind` keeps the two
// LEGACY tells (`corr_type`, `show_scatter`) for a config with no `rc_view`: no
// stored row needs them any more.
//
// Reading the material row's `source_tab` at THIS seam was put and declined
// (`material-kind.ts` — it can disappear; it arrives late); the repair reads it
// on the server instead, where neither is true.

export interface ComparisonEmbedParams {
  /** The POST body for `comparisonsApi.groupComparison`, or null when unusable. */
  request: {
    column_ids: number[]
    domain_ids: number[]
    grouping_column_id: number
    grouping_column_id_2: number | null
    test_type: string
    include_effect_size_ci: boolean
    exclude_groups?: string[]
    nonparametric?: boolean
    correction: ComparisonCorrection
    include_qq?: boolean
  } | null
  chartType: ComparisonChartType
  /**
   * The palette and *Patterns* the comparison was saved with (`rc_palette` / `rc_patterns`),
   * laid over the embed's formatting. The embed drew the DESCRIPTIVE `formatting`'s palette
   * until #1919 — a comparison saved in Warm drew the default colours on the Canvas.
   */
  formatting: Pick<ChartFormatting, 'colorPalette' | 'patterns'>
  sigLevels: { show_05: boolean; show_01: boolean; show_001: boolean }
  nonparametric: boolean
  postHocExpanded: boolean
  /** #1607 session E — the groups the request leaves out, named in every picture. */
  excludedGroups: string[]
  /** #1607 session E (D416) — the saved visit's line ("Made in a visit that …"), or null. */
  groupingsTried: string | null
}

/**
 * Which quantitative figure a saved config is — one kind per renderer branch
 * AND per export branch.
 *
 * - `comparison` → `comparisonsApi.groupComparison`, drawn by `ComparisonChartRouter`
 * - `correlation` → REFUSED on the canvas (there is no inline correlation or
 *   scatter renderer) and exported as nothing — a visible limit instead of a
 *   frequency chart of the correlation's own variables (#831)
 * - `cross_tab` → `metricsApi.crossTabulation` (#823g / #832)
 * - `metric` → `metricsApi.quickCompute`
 */
export type QuantChartKind = 'comparison' | 'correlation' | 'cross_tab' | 'metric'

/**
 * 🔴 **THE ONE DISPATCH for a quantitative embed (#1315), the `qualChartKind`
 * shape.** `InlineChartRenderer` and `lib/canvas-export.ts::fetchChartTables`
 * both ask it, so the order below is the order of both. Ask it only for a
 * config `isQualitativeMaterialConfig` has already said is not qualitative —
 * the two consumers do.
 *
 * The order, and why:
 *   1. **`rc_view` decides, first.** Present ⇒ an R&C material: `'comparisons'`
 *      is a comparison, anything else a correlation (the saver's own split —
 *      it names any R&C view but `comparisons` a correlation matrix). A
 *      comparison WITHOUT `compare_by` is still a comparison: its request is
 *      null and both consumers say so, rather than drawing a metric chart of
 *      its variables under the comparison's title (the cross-tab precedent —
 *      a missing setting is a null request, not a different kind). FIRST
 *      because every other marker below can ride an R&C config: `show_scatter`
 *      and `corr_type` on a comparison saved by a pre-#1315 build, `chart_type`
 *      on any R&C save.
 *   2. **The legacy tells, for an ORPHAN embed only.** `corr_type` (a
 *      non-Pearson correlation) and `show_scatter` (a scatter matrix) are what
 *      a correlation saved before #831 carried instead of `rc_view`. Every
 *      STORED one has `rc_view` stamped by the repair now; an embed whose
 *      material was deleted cannot be reached by it, and these keep such an
 *      embed refused rather than drawn as a metric. ⚠️ Tested with `in`: the
 *      saver writes `show_scatter: … || undefined`, so the key's PRESENCE is
 *      the signal.
 *   3. **`chart_type: 'cross_tab'`**, then
 *   4. **a metric**.
 */
export function quantChartKind(
  content: Record<string, unknown> | null | undefined,
): QuantChartKind {
  if (!content || typeof content !== 'object') return 'metric'
  if (content.rc_view != null) {
    return content.rc_view === 'comparisons' ? 'comparison' : 'correlation'
  }
  if ('corr_type' in content || 'show_scatter' in content) return 'correlation'
  if (isCrossTabMaterialConfig(content)) return 'cross_tab'
  return 'metric'
}

/**
 * The comparison request and display options a saved material implies.
 *
 * Mirrors `AnalysisView`'s live query construction. ⚠️ `include_qq` is opt-in
 * there for a reason (#525b — the only O(n) field in the payload), so it is
 * requested only by the chart that draws it here too.
 */
export function extractComparisonParams(
  content: Record<string, unknown>,
): ComparisonEmbedParams {
  const columnIds = (content.column_ids as number[]) ?? (content.selected_columns as number[]) ?? []
  const domainIds = (content.domain_ids as number[]) ?? (content.selected_domains as number[]) ?? []
  const compareBy = content.compare_by as number | undefined
  const excludeGroups = (content.exclude_groups as string[]) ?? []
  const nonparametric = content.nonparametric === true
  // `rc_chart_type` is stored only in its NON-default state, exactly like the
  // qualitative flags above — reading it with a bare cast would render every
  // saved table as `undefined`.
  const chartType = toComparisonChartType((content.rc_chart_type as string) ?? null)
  const sig = content.sig_levels as ComparisonEmbedParams['sigLevels'] | undefined

  const hasSelection = columnIds.length > 0 || domainIds.length > 0
  return {
    request: (hasSelection && compareBy != null)
      ? {
        column_ids: columnIds,
        domain_ids: domainIds,
        grouping_column_id: compareBy,
        grouping_column_id_2: (content.compare_by_2 as number) ?? null,
        test_type: (content.test_type as string) ?? 'auto',
        include_effect_size_ci: true,
        exclude_groups: excludeGroups.length > 0 ? excludeGroups : undefined,
        nonparametric,
        // #1859: saved only when it is *None*. A chart saved before the setting reached this
        // view holds nothing, or the correlation view's `bonferroni`, and takes Holm.
        correction: comparisonCorrection(content.correction),
        include_qq: chartType === 'comparison_qq' || undefined,
      }
      : null,
    chartType,
    formatting: comparisonFormatting(content.rc_palette, content.rc_patterns),
    sigLevels: sig ?? { show_05: true, show_01: true, show_001: true },
    nonparametric,
    postHocExpanded: content.post_hoc_expanded === true,
    excludedGroups: hasSelection && compareBy != null ? excludeGroups : [],
    groupingsTried: savedSentence(content[GROUPINGS_TRIED_KEY], 'variables'),
  }
}
