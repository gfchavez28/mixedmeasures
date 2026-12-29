import { useState, useRef, useMemo, useCallback, useEffect, useId, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useLocation, useParams, Link } from 'react-router'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Panel, Group as PanelGroup, Separator as PanelResizeHandle, useDefaultLayout } from 'react-resizable-panels'
import { ANALYSIS_DEFAULT_LAYOUT, ANALYSIS_SIDEBAR_PANEL } from '@/lib/analysis-sidebar'
import {
  RefreshCw,
  ChevronDown,
  ChevronRight,
  Play,
  Plus,
  Trash2,
  TriangleAlert,
  FlaskConical,
  Layers,
  Download,
  SwatchBook,
} from 'lucide-react'
import { metricsApi, domainsApi, datasetsApi, materialsApi, statisticalTestsApi, correlationsApi, comparisonsApi, dataQualityApi, retryUnanswered } from '@/lib/api'
import { useListLoad } from '@/hooks/useListLoad'
import { LoadState } from '@/components/LoadStatus'
import type {
  MetricDefinitionResponse,
  MaterialResponse,
  MaterialCollectionDetailResponse,
  StatisticalTestResponse,
} from '@/lib/api'
import { toast } from 'sonner'
import { reportsItsOwnFailure } from '@/lib/query-client'
import {
  DEFAULT_FORMATTING,
  formatPValue,
  effectiveCategoryOrder,
  parseCategoryOrder,
  toPatternMode,
  type CategoryOrder,
  type ChartType,
  type MetricType,
  type ChartFormatting,
  type LabelMode,
  type GroupOrganization,
} from '@/lib/chart-data'
import { CORRECTION_BONFERRONI, CORRECTION_NONE } from '@/lib/comparison-basis'
import { comparisonCorrection, readListCorrection } from '@/lib/list-correction'
import { joinTextList } from '@/lib/url-text-list'
import { comparisonFormatting } from '@/lib/chart-fills'
import { computeInvalidAnalysisParams } from '@/lib/analysis-url-params'
import { pickGroupDifferenceTest, groupDifferenceTestLabel } from '@/lib/group-test-pick'
import { ChartErrorBoundary } from '@/components/ChartErrorBoundary'
import { OutOfDateDot } from '@/components/OutOfDateDot'
import ChartTypeToolbar from '@/components/charts/ChartTypeToolbar'
import AnalysisChartRenderer from '@/components/analysis/AnalysisChartRenderer'
import ParticipantTableOutOfDateNotice from '@/components/analysis/ParticipantTableOutOfDateNotice'
import { compareScales, type ScaleAgreement } from '@/lib/scale-comparison'
import CorrelationsComparisonsContent from '@/components/analysis/CorrelationsComparisonsContent'
import { DataQualityContent } from '@/components/analysis/DataQualityTab'
import AnalysisSidebar from '@/components/analysis/AnalysisSidebar'
import AlphaItemDiagnostics, { type AlphaItem } from '@/components/analysis/AlphaItemDiagnostics'
import { splitBasisLabel, splitBasisDetail, describeHalves } from '@/lib/split-basis'
import { reliabilityFacetQualifier } from '@/lib/reliability-basis'
import { useAnalysisUrlState } from '@/hooks/useAnalysisUrlState'
import { useSavedChartInAddress } from '@/hooks/useSavedChartInAddress'
import { useGroupingsTried } from '@/hooks/useGroupingsTried'
import { comparisonTriedToken, savedGroupingsTried, shownComparison, triedFileParam, visitSentence } from '@/lib/groupings-tried'
import { useAnalysisDerived } from '@/hooks/useAnalysisDerived'
import { useQuickCompute, type QuickComputeParams } from '@/hooks/useQuickCompute'
import { useAnalysisScope } from '@/hooks/useAnalysisScope'
import { coderIdsField, withheldSelection } from '@/lib/analysis-scope'
import { groupingLeavesADatasetOut, groupingNameOf } from '@/lib/chart-groupings'
import { whyNoChart } from '@/lib/chart-groups'
import { INCLUDES_COLLEAGUES, withheldDoorNotice, withheldSelectionNotice } from '@/lib/blind-rating-columns'
import { useChartAnnouncements, describeChartTypeChange } from '@/hooks/useChartAnnouncements'
import { useEnsureMaterialCollection } from '@/hooks/useEnsureMaterialCollection'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { metricDisplayLabel } from '@/lib/metric-label'
import { TEST_TYPE_LABELS, savedTestLabel } from '@/lib/saved-test-label'
import { comparisonAnnouncement, comparisonTestState, type ComparisonTestState } from '@/lib/comparison-announcement'
import { generateMaterialAutoName } from '@/lib/material-auto-name'
import { VALUE_NUMERIC_TYPES } from '@/lib/dataset-constants'
import { untestedGroupsNote } from '@/lib/untested-groups'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

// ── Constants ────────────────────────────────────────────────────────────────

const METRIC_TYPE_OPTIONS = [
  { value: 'frequency_distribution', label: 'Frequency Distribution' },
  { value: 'proportion', label: 'Proportion' },
  { value: 'mean', label: 'Mean' },
  { value: 'domain_aggregate', label: 'Group Aggregate' },
]

/**
 * The per-item diagnostics on a Cronbach's alpha result, or `null`.
 *
 * `null` for results computed before #707a — an older row has no `items` key,
 * and recomputing is what fills it. Deliberately does NOT synthesise rows from
 * the legacy `item_variances` list: that list is positional with no labels, so
 * the rows would be numbered rather than named, which is the state this feature
 * exists to leave behind.
 */
function alphaItems(test: StatisticalTestResponse): AlphaItem[] | null {
  const rd = test.result_data as Record<string, unknown> | null
  const items = rd?.items
  return Array.isArray(items) && items.length > 0 ? (items as AlphaItem[]) : null
}

/**
 * The split-half basis line: how the items were split, and into what.
 *
 * `null` on a result computed before #710 — it was split over an internal
 * column order, and labelling it with the current basis would assert a split
 * that did not happen.
 */
function splitNote(test: StatisticalTestResponse): string | null {
  const rd = test.result_data as Record<string, unknown> | null
  const label = splitBasisLabel(rd?.split_basis as string | undefined)
  if (!label) return null
  const halves = describeHalves(
    rd?.half1_items as string[] | undefined,
    rd?.half2_items as string[] | undefined,
  )
  return halves ? `Split ${label} — ${halves}` : `Split ${label}`
}

function formatTestResult(test: StatisticalTestResponse): string {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rd = test.result_data as Record<string, any> | null
  // #1615 — the server held the stored result back: the test reads a rating score hidden from
  // this viewer while blind. "Not yet computed" would send her to Compute, which cannot help.
  if (test.withheld_while_blind) return `Hidden while blind: it reads a variable ${INCLUDES_COLLEAGUES}.`
  if (!rd) return 'Not yet computed'

  if (test.test_type === 'cronbachs_alpha') {
    // #35 \u2014 the stated facet. This \u03B1 is over ITEMS; the Reliability tab's \u03B1 is
    // over CODERS, and the letter alone cannot tell them apart. Read from the
    // payload, never inferred from the test type; absent on rows computed
    // before the field existed, which render exactly as they did.
    const facet = reliabilityFacetQualifier(rd.reliability_facet)
    return `Cronbach's \u03B1 = ${rd.alpha} (${rd.interpretation})${facet ? ` ${facet}` : ''}, k = ${rd.k}, n = ${rd.n}`
  }
  if (test.test_type === 'independent_t_test') {
    return `t(${typeof rd.df === 'number' ? rd.df.toFixed(1) : rd.df}) = ${rd.t_statistic}, ${formatPValue(rd.p_value)}, d = ${rd.cohens_d} (${rd.effect_size_label}) \u2014 ${rd.group1_label} (M = ${rd.group1_mean}) vs ${rd.group2_label} (M = ${rd.group2_mean})`
  }
  if (test.test_type === 'one_way_anova') {
    // #742: the label is classified from eta-squared, so it sits with
    // eta-squared. It used to trail the whole string, i.e. immediately after
    // omega-squared, which reads as describing the number it does not describe.
    const omegaStr = rd.omega_squared != null ? `, \u03C9\u00B2 = ${rd.omega_squared}` : ''
    // #1329 (D51): a group with one value is listed and left out of the F.
    const untested = untestedGroupsNote(Array.isArray(rd.untested_groups) ? rd.untested_groups : null)
    return `F(${rd.df_between}, ${rd.df_within}) = ${rd.f_statistic}, ${formatPValue(rd.p_value)}, \u03B7\u00B2 = ${rd.eta_squared} (${rd.effect_size_label})${omegaStr}${untested ? ` \u2014 ${untested}` : ''}`
  }
  if (test.test_type === 'split_half') {
    const negNote = rd.negative_half_correlation ? ' — negative half-correlation, scale may lack internal consistency' : ''
    return `Split-half r = ${rd.split_half_r}, Spearman-Brown = ${rd.spearman_brown} (${rd.interpretation}), k = ${rd.k}, n = ${rd.n}${negNote}`
  }
  return JSON.stringify(rd)
}

function getQuickComputeConfig(
  metricType: string,
  proportionConfig: { mode: string; operator: string; threshold: number; values: string[] },
): Record<string, unknown> {
  switch (metricType) {
    case 'proportion':
      return proportionConfig.mode === 'numeric'
        ? { mode: 'numeric', operator: proportionConfig.operator, threshold_numeric: proportionConfig.threshold }
        : { mode: 'values', threshold_values: proportionConfig.values }
    case 'domain_aggregate': return { child_metric_type: 'mean', child_config: {}, aggregation: 'mean' }
    default: return {}
  }
}

// ── Main component ──────────────────────────────────────────────────────────

/** One name for a grouping, from the link or from a saved chart's settings. */
function groupingOf(first?: number | null, second?: number | null, mode?: string | null): string {
  return `${first || ''}|${second || ''}|${mode || 'column'}`
}

export default function AnalysisView() {
  const { projectId } = useParams<{ projectId: string }>()
  const queryClient = useQueryClient()
  const pid = Number(projectId)

  // Track last-used analysis type for hub page
  useEffect(() => {
    localStorage.setItem(`mm-last-analysis-${pid}`, 'quantitative')
  }, [pid])

  const {
    setSearchParams,
    activeTab,
    rcView, corrType, sigLevelsRaw, sigLevels, correction,
    showScatter, showRegLine, showJitter, corrCellFormat, corrColors,
    compareBy, compareBy2, testType, nonparametric, rcChartType, excludeGroups, rcPalette, rcPatterns,
    dqView, dqIncludeNA, dqIncludeEmpty, dqSort,
    activeMaterialId,
    columnsRaw, domainsRaw, metricType, selectedColumnIds, selectedDomainIds, decompose,
    sortOrder, display, scaling, showChartN, showGroupN, showVariableN, showSampleSizes, showCI, chartTypeParam,
    groupingColumnId, groupingColumnId2, groupingMode, excludeValues,
    divergingMode, divergingCenter,
    axisTransform,
    crossTabColumnId, crossTabDisplay,
    setUrlParam,
  } = useAnalysisUrlState()

  // #1615 — every read below that can carry a rating score sends the viewer's scope while
  // blind (the server leaves the scores out and says so), keys on it, and waits for it.
  const { coderIds, coderScope, scopeKey, scopeReady } = useAnalysisScope(pid)

  // ── Local state ────────────────────────────────────────────────────────

  // Metric type switch prompt (when chart type requires different metric type)
  const [metricTypePrompt, setMetricTypePrompt] = useState<{
    chartType: ChartType
    options: MetricType[]
  } | null>(null)

  // Dismiss metric type prompt when metricType changes externally (e.g. sidebar selector)
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- dismiss prompt when metric type changes
    setMetricTypePrompt(null)
  }, [metricType])

  // Chart config state
  const [chartTitle, setChartTitle] = useState('')
  const [chartSubtitle, setChartSubtitle] = useState('')
  const [chartFootnote, setChartFootnote] = useState('')

  // Formatting + display-only state (not in URL — saved in chart_config)
  const [formatting, setFormatting] = useState<ChartFormatting>(DEFAULT_FORMATTING)
  const [hiddenResponseOptions, setHiddenResponseOptions] = useState<string[]>([])
  // #1737 — *Category order* as CHOSEN; what is drawn and saved is `scaleOrder`, below.
  const [chosenScaleOrder, setScaleOrder] = useState<CategoryOrder>('natural')
  // The selection a grouping was cleared for, and the grouping left; the notice stands while this
  // is set. A timer in the clearing effect was cancelled, and the notice hidden, by the very re-run
  // the clearing caused, so it flashed past (row 62, 3c-2).
  const [groupByCleared, setGroupByCleared] = useState<{ selection: string; left: number | null } | null>(null)
  // Keeps the object it has when it would say the same, so an effect that runs again before the
  // link has moved changes nothing.
  const noteGroupByCleared = useCallback((selection: string, left: number | null) => {
    setGroupByCleared(prev => (prev?.selection === selection && prev.left === left ? prev : { selection, left }))
  }, [])
  const [customOrder, setCustomOrder] = useState<number[]>([])
  const [labelMode, setLabelMode] = useState<LabelMode>('full')
  // With the grouping they are the groups of (#2187).
  const [hiddenGroups, setHiddenGroups] = useState<{ of: string; values: string[] }>({ of: '', values: [] })
  const hiddenGroupValues = hiddenGroups.values
  const grouping = groupingOf(groupingColumnId, groupingColumnId2, groupingMode)
  const [groupOrganization, setGroupOrganization] = useState<GroupOrganization>('variable-first')

  // Line chart / error band state (local, saved in chart_config)
  const [showErrorBand, setShowErrorBand] = useState(false)
  const [lineStyle, setLineStyle] = useState<'connected' | 'markers'>('connected')
  const [lineOverlay, setLineOverlay] = useState(false)

  // Proportion threshold config state
  const [proportionMode, setProportionMode] = useState<'numeric' | 'values'>('values')
  const [proportionOperator, setProportionOperator] = useState('>=')
  const [proportionThreshold, setProportionThreshold] = useState(4)
  const [proportionValues, setProportionValues] = useState<string[]>([])

  // The "Column Details…" item this dialog served is GONE from the variable
  // picker's context menu (design note E — the popover thinning). It saved
  // through the manual-only PATCH with NO source gate, so it 403'd on every
  // imported and computed column — nearly all of them in a real corpus. The
  // picker's "Edit in the Variables view" item is the working path, and the
  // Variables view is where the gate lives.

  // Resizable panel layout persistence
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: 'analysis-view-panels',
    storage: localStorage,
  })

  // Statistical tests state
  const [statsExpanded, setStatsExpanded] = useState(true)
  const [testDialog, setTestDialog] = useState<{
    open: boolean
    step: 1 | 2
    type: 'cronbachs_alpha' | 'group_difference' | 'split_half' | null
    targetId: number
  }>({ open: false, step: 1, type: null, targetId: 0 })
  // a11y-name-sweep run 12: the dialog's target picker sat beside a `<label>` that
  // named nothing, so it announced as an unnamed combobox. A `<label htmlFor>` names
  // a SelectTrigger (a button is labelable — run 3's measurement).
  const testTargetId = useId()
  const [postHocExpanded, setPostHocExpanded] = useState(true)

  // ── Data loading ───────────────────────────────────────────────────────

  // Materials — fetch collections list to get the default collection ID,
  // then load that collection's detail for the per-material list.
  // #375: short staleTime so materials created elsewhere (e.g. from the canvas
  // "Add to Materials" flow) or in another session show up on navigation/refocus
  // rather than being hidden behind a 10-minute cache.
  const { data: collectionsData } = useQuery({
    queryKey: ['material-collections', pid],
    queryFn: () => materialsApi.list(pid),
    enabled: !!pid,
    staleTime: 30_000,
  })

  const defaultPalette = collectionsData?.collections?.[0] ?? null
  const defaultCollectionId = defaultPalette?.id ?? null
  // Lazily creates the default "Materials" collection on first save for a
  // collection-less project so "Add to Materials" is never a dead-end (#469b).
  const ensureCollectionId = useEnsureMaterialCollection(pid, defaultCollectionId)

  const { data: collectionDetail } = useQuery({
    queryKey: ['material-collection-detail', pid, defaultCollectionId],
    queryFn: () => materialsApi.get(pid, defaultCollectionId!),
    enabled: !!pid && !!defaultCollectionId,
    staleTime: 30_000,
  })

  const materials = useMemo(() => collectionDetail?.materials ?? [], [collectionDetail])

  // ── Correlation queries (R&C tab) ──────────────────────────────────────
  const rcColumnIds = useMemo(() => [...selectedColumnIds].sort((a, b) => a - b), [selectedColumnIds])
  const rcDomainIds = useMemo(() => [...selectedDomainIds].sort((a, b) => a - b), [selectedDomainIds])
  const hasRcSelection = activeTab === 'rc' && (rcColumnIds.length >= 2 || rcDomainIds.length >= 2)

  const { data: corrMatrixData, isFetching: isCorrFetching } = useQuery({
    queryKey: ['correlation-matrix', pid, rcColumnIds, rcDomainIds, corrType, correction, scopeKey],
    queryFn: () => correlationsApi.correlationMatrix(pid, {
      column_ids: rcColumnIds,
      domain_ids: rcDomainIds,
      correlation_type: corrType,
      correction,
      ...coderIdsField(coderIds),
    }),
    enabled: hasRcSelection && rcView === 'correlations' && scopeReady,
    staleTime: 30_000,
  })

  const { data: scatterMatrixData, isFetching: isScatterFetching } = useQuery({
    queryKey: ['scatter-matrix', pid, rcColumnIds, rcDomainIds, showScatter, scopeKey],
    queryFn: () => correlationsApi.scatterMatrix(pid, {
      column_ids: rcColumnIds,
      domain_ids: rcDomainIds,
      id_type: rcColumnIds.length > 0 ? 'column' : 'domain',
      max_variables: 10,
      ...coderIdsField(coderIds),
    }),
    enabled: hasRcSelection && rcView === 'correlations' && showScatter && scopeReady,
    staleTime: 30_000,
  })

  // ── Comparison query (R&C tab) ──────────────────────────────────────
  const hasComparisonSelection = activeTab === 'rc' && rcView === 'comparisons'
    && (rcColumnIds.length >= 1 || rcDomainIds.length >= 1) && compareBy !== null

  // #525b — the QQ points are O(n) and only one panel draws them, so they are
  // requested rather than always sent. ⚠️ `includeQq` MUST be in the queryKey:
  // a query that sends a parameter and does not key on it serves the cached
  // response from before the parameter changed (the #454 family), which here
  // means switching to the QQ panel would render an empty chart from cache.
  const includeQq = rcChartType === 'comparison_qq'

  // #1859: one *Correction* for both views, as the star levels are. A comparison takes Holm
  // or None, so a Bonferroni held for a saved correlation is Holm here, never sent.
  const listCorrection = comparisonCorrection(correction)

  const { data: comparisonData, isFetching: isComparisonFetching } = useQuery({
    queryKey: ['group-comparison', pid, rcColumnIds, rcDomainIds, compareBy, compareBy2, testType, excludeGroups, nonparametric, listCorrection, includeQq, scopeKey],
    queryFn: () => comparisonsApi.groupComparison(pid, {
      column_ids: rcColumnIds,
      domain_ids: rcDomainIds,
      grouping_column_id: compareBy!,
      grouping_column_id_2: compareBy2,
      test_type: testType,
      include_effect_size_ci: true,
      exclude_groups: excludeGroups.length > 0 ? excludeGroups : undefined,
      nonparametric,
      correction: listCorrection,
      include_qq: includeQq || undefined,
      ...coderIdsField(coderIds),
    }),
    enabled: hasComparisonSelection && scopeReady,
    staleTime: 30_000,
  })

  // Formatting override for R&C comparison charts — the Appearance section's palette and
  // *Patterns* (a Canvas embed reads the same two saved keys, `inline-chart-params.ts`).
  const rcFormatting = useMemo<Partial<ChartFormatting>>(
    () => comparisonFormatting(rcPalette, rcPatterns),
    [rcPalette, rcPatterns],
  )

  // Domains and columns for color mapping + backward compat
  const { data: domainsData } = useQuery({
    queryKey: ['analysis-domains', pid],
    queryFn: () => domainsApi.list(pid),
    enabled: !!pid,
    staleTime: 300_000,
  })

  const { data: columnsData } = useQuery({
    queryKey: ['project-columns', pid],
    queryFn: () => datasetsApi.allColumns(pid),
    enabled: !!pid,
    staleTime: 300_000,
  })

  const { data: analysisColumnsData } = useQuery({
    queryKey: ['analysis-columns', pid, scopeKey],
    queryFn: () => metricsApi.analysisColumns(pid, coderScope),
    staleTime: 60_000,
    enabled: !!pid && scopeReady,
  })

  // #1607 session E (D416): the groupings this visit has SHOWN with a test run, named as the menus
  // name them (a pair as one), and the variables tested under them. Only once the answer for the
  // current grouping is in hand, never while its request is in flight.
  const currentTriedToken = comparisonTriedToken(compareBy, compareBy2)
  const shownTried = shownComparison(comparisonData, isComparisonFetching, compareBy, compareBy2, analysisColumnsData)
  const comparisonsTried = useGroupingsTried(
    pid, 'comparisons', shownTried?.token ?? null, shownTried?.name ?? null, shownTried?.variableKeys ?? '',
  )
  const groupingsTriedLine = visitSentence(comparisonsTried, currentTriedToken, true)

  // Statistical tests
  const testsQuery = useQuery({
    queryKey: ['statistical-tests', pid, scopeKey],
    queryFn: () => statisticalTestsApi.list(pid, coderScope),
    enabled: !!pid && scopeReady,
    staleTime: 300_000,
    retry: retryUnanswered,
  })
  const testsData = testsQuery.data

  const allTests = useMemo(() => testsData?.tests ?? [], [testsData?.tests])
  /**
   * #963 — whether the saved-test list is an ANSWER.
   *
   * Two claims rest on it, and the second is the harmful one. The panel said
   * *"No reliability tests yet — add one with the button below"* for the whole
   * load and permanently after a failure; and #395's duplicate guard in
   * `submitTest` reads the same `allTests`, so during that window the test a
   * researcher had already saved was invisible AND its duplicate was
   * creatable. Nothing on the server refuses a second identical test — that
   * check is the only guard there is.
   */
  const testsLoad = useListLoad(testsQuery)

  // Metric list — needed for test creation dialog (grouped metrics) and backward compat
  // #1675 D358: the list's counts over a rating score are the server's to withhold while
  // blind, so it is asked under the page's scope, keyed by it (#454).
  const { data: metricList } = useQuery({
    queryKey: ['metrics', pid, scopeKey],
    queryFn: () => metricsApi.list(pid, coderScope),
    enabled: !!pid && scopeReady,
    staleTime: 300_000,
  })

  const allMetrics = metricList?.metrics ?? []

  // ── Data Quality queries ──────────────────────────────────────────────
  const dqColumnIds = useMemo(() => [...selectedColumnIds].sort((a, b) => a - b), [selectedColumnIds])
  const hasDqSelection = activeTab === 'data_quality' && dqColumnIds.length > 0

  const { data: dqSummaryData, isFetching: isDqSummaryFetching, error: dqSummaryError } = useQuery({
    queryKey: ['dq-summary', pid, dqColumnIds, dqIncludeNA, dqIncludeEmpty, scopeKey],
    queryFn: () => dataQualityApi.summary(pid, {
      column_ids: dqColumnIds,
      include_na_as_missing: dqIncludeNA,
      include_empty_as_missing: dqIncludeEmpty,
      ...coderIdsField(coderIds),
    }),
    enabled: hasDqSelection && scopeReady,
    staleTime: 30_000,
  })

  const { data: dqPatternsData, isFetching: isDqPatternsFetching } = useQuery({
    queryKey: ['dq-patterns', pid, dqColumnIds, dqIncludeNA, dqIncludeEmpty, scopeKey],
    queryFn: () => dataQualityApi.patterns(pid, {
      column_ids: dqColumnIds,
      include_na_as_missing: dqIncludeNA,
      include_empty_as_missing: dqIncludeEmpty,
      ...coderIdsField(coderIds),
    }),
    enabled: hasDqSelection && dqView === 'patterns' && scopeReady,
    staleTime: 30_000,
  })

  const mcarMutation = useMutation({
    mutationFn: () => dataQualityApi.mcarTest(pid, {
      column_ids: dqColumnIds,
      include_na_as_missing: dqIncludeNA,
      include_empty_as_missing: dqIncludeEmpty,
      ...coderIdsField(coderIds),
    }),
    // The Data Quality tab shows the failure (`mcarError`) — #1776.
    onError: reportsItsOwnFailure,
  })

  // Determine if DQ selection spans multiple datasets (for pattern/MCAR warnings)
  const dqDatasetIds = useMemo(() => {
    if (!analysisColumnsData) return new Set<number>()
    const ids = new Set<number>()
    for (const ds of analysisColumnsData.datasets) {
      for (const q of ds.columns) {
        if (selectedColumnIds.has(q.id)) ids.add(q.dataset_id)
      }
    }
    return ids
  }, [analysisColumnsData, selectedColumnIds])
  const dqIsMultiDataset = dqDatasetIds.size > 1

  // Check if DQ selection includes numeric-operand variables (#399, invariant I-D)
  const dqHasNumericVars = useMemo(() => {
    if (!analysisColumnsData) return false
    for (const ds of analysisColumnsData.datasets) {
      for (const q of ds.columns) {
        if (selectedColumnIds.has(q.id) && VALUE_NUMERIC_TYPES.includes(q.column_type)) return true
      }
    }
    return false
  }, [analysisColumnsData, selectedColumnIds])

  // ── Quick compute ──────────────────────────────────────────────────────

  const {
    metrics: qcMetrics,
    isComputing,
    error: qcError,
    participantTableOutOfDate: qcTableOutOfDate,
    answeredFor,
    compute: triggerCompute,
  } = useQuickCompute(pid)

  const quickComputeConfig = useMemo(
    () => getQuickComputeConfig(metricType, {
      mode: proportionMode,
      operator: proportionOperator,
      threshold: proportionThreshold,
      values: proportionValues,
    }),
    [metricType, proportionMode, proportionOperator, proportionThreshold, proportionValues],
  )

  const asked = useMemo<QuickComputeParams>(() => {
    const columnIds = columnsRaw
      ? columnsRaw.split(',').map(Number).filter(n => !isNaN(n) && n > 0)
      : []
    const domainIds = domainsRaw
      ? domainsRaw.split(',').map(Number).filter(n => !isNaN(n) && n > 0)
      : []
    return {
      columnIds,
      domainIds,
      metricType,
      config: quickComputeConfig,
      groupingColumnId,
      groupingColumnId2,
      groupingMode: groupingMode !== 'column' ? groupingMode : null,
      excludeValues: excludeValues.length > 0 ? excludeValues : null,
      decompose: decompose || undefined,
      coderIds,
    }
  }, [columnsRaw, domainsRaw, metricType, quickComputeConfig, groupingColumnId, groupingColumnId2, groupingMode, excludeValues, decompose, coderIds])

  // Trigger quick-compute when selections or metric type change
  useEffect(() => {
    if (!scopeReady) return   // #1615 — never before the blind scope is known (D96)
    triggerCompute(asked)
  }, [asked, triggerCompute, scopeReady])

  /** #2188 — whether the metrics in hand are the answer to what the link asks now. Until they are,
   *  the chart type and what can be grouped are the PREVIOUS chart's, and no setting of this one may
   *  be judged by them: a saved chart opened over another lost its second variable or its grouping. */
  const answersTheLink = useMemo(() => answeredFor === JSON.stringify(asked), [answeredFor, asked])

  // #1615 — how many selected variables the list marks withheld from this viewer.
  const withheldSelectionCount = withheldSelection(
    analysisColumnsData, selectedColumnIds, selectedDomainIds,
    [groupingColumnId, groupingColumnId2, compareBy, compareBy2, crossTabColumnId],
  )
  const withheldSelectionText = withheldSelectionNotice(withheldSelectionCount)

  // Quick-compute metrics are the source of truth for chart rendering
  const selectedMetrics: MetricDefinitionResponse[] = qcMetrics
  const {
    selectedMetricIds, orderedMetrics, metricLabelsMap,
    availableScaleValues, hasShortLabels, activeLabelMap,
    colorMap, hasGrouping, chartTypeInfo, activeChartType, chartType,
    hasResults, hasAnySelection, responseLabels, hasMixedScales, hasMixedTypes, selectionHasOrderedScale,
    divergingCenterAuto, charted, selectedColumnIdsKey,
    crossTabEligibleColumns, groupByAvailability, canGroupBy, groupByDisabledReason,
    canDecompose, sharedGroupings, availableGroupValues,
  } = useAnalysisDerived({
    selectedMetrics, customOrder,
    sortOrder, metricType, selectedColumnIds, selectedDomainIds,
    chartTypeParam, excludeValues, groupingColumnId, groupingMode,
    labelMode,
    analysisColumnsData, columnsData, domainsData,
  })

  // #1737 — what the figure draws and a saved material carries: *Most common first*
  // stands down to Natural wherever the panel withholds it (never saved).
  const scaleOrder = effectiveCategoryOrder(chosenScaleOrder, { selectionHasOrderedScale, chartType })

  /**
   * #693 — do the items behind the charted scale scores share a scale?
   *
   * Distinct from `hasMixedScales` above, which asks whether the SELECTED
   * METRICS disagree with each other (and gates chart types on it). This asks
   * whether the items INSIDE one domain aggregate do — the question that
   * decides whether the score means anything, and the one nothing on this
   * screen was asking. Detection is shared with the crosswalk grid and the
   * domain picker so all three reach the same verdict.
   *
   * `mismatch` outranks `unknown`: a demonstrated disagreement is the more
   * actionable statement, and only one notice is rendered.
   */
  const scaleScoreAgreement = useMemo<ScaleAgreement | null>(() => {
    const domains = domainsData?.domains
    if (!domains?.length) return null
    const byId = new Map(domains.map(d => [d.id, d]))
    let sawUnknown = false
    for (const m of orderedMetrics) {
      if (m.input_source_type !== 'dataset_domain') continue
      const domain = byId.get(m.input_source_id)
      if (!domain) continue
      const verdict = compareScales(domain.members)
      if (verdict === 'mismatch') return 'mismatch'
      if (verdict === 'unknown') sawUnknown = true
    }
    return sawUnknown ? 'unknown' : null
  }, [orderedMetrics, domainsData])

  // Auto-select top two scale values for proportion "values" mode when none are selected
  useEffect(() => {
    if (proportionMode === 'values' && proportionValues.length === 0 && availableScaleValues.length >= 2) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- auto-populate default proportion values
      setProportionValues(availableScaleValues.slice(-2))
    }
  }, [proportionMode, availableScaleValues]) // eslint-disable-line react-hooks/exhaustive-deps -- intentionally omit proportionValues to avoid re-triggering after user clears

  const selectionKey = `${columnsRaw}|${domainsRaw}|${metricType}`
  // Compared with the link only when a link COMMITS (`url-state.md` §2): between setting the notice
  // and the link's own render the two disagree, and nothing may be decided from that. Adjusted while
  // rendering, the previous key held in state.
  const location = useLocation()
  const [clearedCheckedAt, setClearedCheckedAt] = useState(location.key)
  if (location.key !== clearedCheckedAt) {
    setClearedCheckedAt(location.key)
    if (groupByCleared && !(groupByCleared.selection === selectionKey && groupByCleared.left === groupingColumnId
      && groupingColumnId2 == null && groupingMode === 'column')) setGroupByCleared(null)
  }

  // ── Grouping cascade: 3 effects that MUST stay separate ──
  // Effect A clears groupBy/groupBy2/groupMode when invalid.
  // Effect B cascades: clears groupBy2 when groupBy is null (child depends on parent).
  // Effect C drops the hidden groups of another grouping when any grouping param changes.
  // Merging these would lose the dependency chain — B must observe A's output.
  /* eslint-disable react-hooks/set-state-in-effect -- auto-clear invalid grouping from URL params */
  useEffect(() => {
    // #505: chartType is null while quick-compute metrics hydrate — grouping
    // validity is indeterminate then, and clearing groupBy/groupMode here would
    // strip a deep-link's or saved material's grouping before it can render. #2188: the same while
    // the metrics in hand are another selection's.
    if (chartType == null || !answersTheLink) return
    // Likewise until both lists a grouping is judged by have answered (row 62, 3c-2).
    if (!analysisColumnsData || !columnsData) return
    if (!canGroupBy) {
      // Clear both demographic and dataset grouping
      if (groupingColumnId != null || groupingMode !== 'column') {
        setSearchParams(prev => {
          const next = new URLSearchParams(prev)
          next.delete('groupBy')
          next.delete('groupBy2')
          next.delete('groupMode')
          return next
        }, { replace: true })
        noteGroupByCleared(selectionKey, null)
      }
    } else if (groupingLeavesADatasetOut(analysisColumnsData, charted, sharedGroupings, groupingColumnId)
      || groupingLeavesADatasetOut(analysisColumnsData, charted, sharedGroupings, groupingColumnId2)) {
      // Several datasets are charted and this variable covers one of them: not a variable they
      // share, nor one that answers for a person. Said, like the others: it used to go in silence.
      const firstGoes = groupingLeavesADatasetOut(analysisColumnsData, charted, sharedGroupings, groupingColumnId)
      setSearchParams(prev => {
        const next = new URLSearchParams(prev)
        if (firstGoes) next.delete('groupBy')
        next.delete('groupBy2')
        return next
      }, { replace: true })
      noteGroupByCleared(selectionKey, firstGoes ? null : groupingColumnId)
    } else if (!groupByAvailability.datasetGroupingAvailable && groupingMode === 'dataset') {
      // Switching away from multi-dataset domain → clear dataset grouping
      setSearchParams(prev => {
        const next = new URLSearchParams(prev)
        next.delete('groupBy2')
        next.delete('groupMode')
        return next
      }, { replace: true })
      noteGroupByCleared(selectionKey, groupingColumnId)
    }
  }, [chartType, answersTheLink, canGroupBy, groupByAvailability.datasetGroupingAvailable, groupingColumnId, groupingColumnId2, groupingMode, analysisColumnsData, columnsData, charted, sharedGroupings, selectionKey, noteGroupByCleared, setSearchParams])
  /* eslint-enable react-hooks/set-state-in-effect */

  // Auto-clear second dimension when first dimension is cleared
  useEffect(() => {
    if (groupingColumnId == null && groupingColumnId2 != null) {
      setSearchParams(prev => {
        const next = new URLSearchParams(prev)
        next.delete('groupBy2')
        return next
      }, { replace: true })
    }
  }, [groupingColumnId, groupingColumnId2, setSearchParams])

  // The groups that were hidden are the last grouping's: another one starts with none hidden. #2187: a
  // saved chart brings its grouping and its hidden groups together, so its own are kept. Compared here,
  // where the link's new grouping has rendered, and never while rendering (`url-state.md` §2).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset group filters on grouping change
    setHiddenGroups(hidden => (hidden.of === grouping ? hidden : { of: grouping, values: [] }))
  }, [grouping])

  // ── Auto-clear independent URL params when they become invalid ──
  // These 4 validations are independent (no cascading dependencies)
  // so they're safe in one effect with a single setSearchParams call.
  // Decision logic lives in computeInvalidAnalysisParams (#505): while metrics
  // hydrate chartType is null = indeterminate, and chart-dependent params survive.
  //
  // 🔴 #1146 — decide FIRST, write only when something is invalid. This effect lists
  // the setter, whose identity changes with every URL change, so it runs after every
  // one — and it used to navigate every time, returning `prev` unchanged. That
  // navigation started from the last render's URL and undid the Group By auto-clear
  // made earlier in the same commit (the setter is composable now as well).
  useEffect(() => {
    const invalid = computeInvalidAnalysisParams({
      decompose, canDecompose, divergingMode, axisTransform, metricType, crossTabColumnId,
      chartType: answersTheLink ? chartType : null,
    })
    if (invalid.length === 0) return
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      invalid.forEach(k => next.delete(k))
      return next
    }, { replace: true })
  }, [decompose, canDecompose, divergingMode, chartType, answersTheLink, axisTransform, metricType, crossTabColumnId, setSearchParams])

  // Cross-tab query — only when cross_tab chart type + column selected
  const { data: crossTabData } = useQuery({
    queryKey: ['analysis-cross-tab', pid, selectedColumnIdsKey, crossTabColumnId, scopeKey],
    queryFn: () => {
      const rowColId = Array.from(selectedColumnIds)[0]
      return metricsApi.crossTabulation(pid, {
        row_column_id: rowColId,
        col_column_id: crossTabColumnId!,
        include_chi_square: true,
        ...coderIdsField(coderIds),
      })
    },
    enabled: !!pid && chartType === 'cross_tab' && selectedColumnIds.size === 1 && crossTabColumnId != null && scopeReady,
    staleTime: 60_000,
  })

  // #1615 D295 — the ACTIVE door's own count of the rating variables it left out while blind
  // (`withheld_rating_variables`, the server's). The selection line counts the list's marks,
  // which can miss what a door left out (a metric's sibling grouping column in another
  // dataset, a variable group holding a score); this line says the server's number when it is
  // more than that line already said. Only the panel on screen speaks.
  const doorWithheldCount = activeTab === 'rc'
    ? (rcView === 'comparisons'
        ? comparisonData?.withheld_rating_variables ?? 0
        : Math.max(corrMatrixData?.withheld_rating_variables ?? 0,
            showScatter ? scatterMatrixData?.withheld_rating_variables ?? 0 : 0))
    : activeTab === 'data_quality'
      ? Math.max(dqSummaryData?.withheld_rating_variables ?? 0,
          dqView === 'patterns' ? dqPatternsData?.withheld_rating_variables ?? 0 : 0)
      : chartType === 'cross_tab' ? crossTabData?.withheld_rating_variables ?? 0 : 0
  const withheldDoorText = withheldDoorNotice(doorWithheldCount, withheldSelectionCount)

  // Chart announcements (aria-live)
  const chartAnnouncement = useChartAnnouncements({
    isComputing,
    metricCount: selectedMetrics.length,
    // #786 — the SYNC selection, never `selectedMetrics.length`. The metric list
    // is the quick-compute result and lags the checkbox by a commit, which is the
    // window in which the derived chart type flips to a value nobody sees.
    hasChart: hasAnySelection,
    chartType: activeChartType,
    chartTypeDisabledReasons: chartTypeInfo.disabledReasons,
    groupingColumnId,
    groupingColumnId2,
    groupingName: groupingNameOf(analysisColumnsData, groupingColumnId),
    groupingName2: groupingNameOf(analysisColumnsData, groupingColumnId2),
    noChartReason: whyNoChart(orderedMetrics, chartType),
    divergingMode,
    axisTransform,
  })

  /**
   * #786 — the sighted half of an AUTOMATIC chart-type change.
   *
   * Selecting a second continuous variable silently replaced the histogram with a
   * horizontal bar, and the only banner on screen talked about heatmap and stacked
   * bar. The reason was already authored — `disabledReasons.histogram` says
   * "Select a single variable to see its distribution" — it simply never reached
   * anyone: it lives on the chart-type picker, which is not where you are looking
   * when the chart changes under you.
   *
   * ⚠️ Rendered WITHOUT `role="status"`. The same sentence goes out through the
   * chart-announcements live region, and two channels carrying one fact is how a
   * screen reader ends up saying it twice (#525b).
   */
  const [autoChartNotice, setAutoChartNotice] = useState<string | null>(null)
  const prevActiveChartType = useRef<ChartType | null>(null)
  const disabledReasonsRef = useRef(chartTypeInfo.disabledReasons)
  disabledReasonsRef.current = chartTypeInfo.disabledReasons
  useEffect(() => {
    const prev = prevActiveChartType.current
    prevActiveChartType.current = activeChartType
    // Only an automatic change earns a banner: a deliberate switch is the user's
    // own click, and `disabledReasons` has nothing to say about the type they left.
    const reason = prev && activeChartType && prev !== activeChartType
      ? disabledReasonsRef.current?.[prev]
      : undefined
    if (!reason || !hasAnySelection) return
    setAutoChartNotice(describeChartTypeChange(prev, activeChartType, disabledReasonsRef.current))
    const timer = setTimeout(() => setAutoChartNotice(null), 6000)
    return () => clearTimeout(timer)
  }, [activeChartType, hasAnySelection])

  // Comparison test announcement (screen reader) — a change of test AND a refused test,
  // through `lib/comparison-announcement.ts` (#1890). No answer yet keeps the last state,
  // so a reload in between swallows nothing.
  const [compAnnouncement, setCompAnnouncement] = useState('')
  const prevCompTest = useRef<ComparisonTestState | null>(null)
  useEffect(() => {
    const next = comparisonTestState(comparisonData)
    if (next == null) return
    const said = comparisonAnnouncement(prevCompTest.current, next)
    if (said) setCompAnnouncement(said)
    prevCompTest.current = next
  }, [comparisonData])

  // #1315 — the R&C sub-view a save is ON, or null on Descriptives / Data
  // Quality. ONE derivation feeds the config's R&C keys below AND the row's
  // `source_tab` / `material_type` in `handleAddToMaterials`, so the three can
  // never disagree — the backend repair (`material_config.normalise_rc_keys`)
  // trusts a row only when `source_tab` and `material_type` agree. Any view but
  // `comparisons` is a correlation, as the material type has always said.
  const rcSubView: 'correlations' | 'comparisons' | null = activeTab !== 'rc'
    ? null
    : rcView === 'comparisons' ? 'comparisons' : 'correlations'
  const savingCorrelations = rcSubView === 'correlations'
  const savingComparisons = rcSubView === 'comparisons'

  // #1823 — a Descriptives chart is saved as the type the page DRAWS: `activeChartType`, the chosen type while
  // the selection allows it, else the default. The URL's `chartType` is absent for the default (so a chart saved
  // that way stored none, and the Canvas guessed a heatmap table), and it KEEPS a chosen type after a later change
  // makes it unavailable (Stacked Bar, then a grouping: the page drew a Horizontal Bar, the Canvas, Word and the
  // R script a stacked bar). Before anything is drawn (no metric yet) there is no drawn type, and the parameter is
  // all there is. ONE value for the config's `chart_type` and the material's type.
  const savedChartType: ChartType | undefined = activeChartType ?? (chartTypeParam || undefined)

  // Build chart config for saving — useCallback so save/saveAs/unsaved detection share one reference
  const buildCurrentChartConfig = useCallback(() => ({
    // #2189 — a Descriptives chart's own words. Relationships & Comparisons shows none of them and has no
    // field for them, so a comparison saved after a titled chart printed that chart's title and footnote on
    // the Canvas and in its exports.
    title: rcSubView ? undefined : chartTitle,
    subtitle: rcSubView ? undefined : chartSubtitle,
    footnote: rcSubView ? undefined : chartFootnote,
    sort: sortOrder,
    display,
    scaling,
    showChartN: showChartN || undefined,
    showGroupN: showGroupN || undefined,
    showVariableN: showVariableN !== 'off' ? showVariableN : undefined,
    showCI: showCI || undefined,
    selected_columns: Array.from(selectedColumnIds),
    selected_domains: Array.from(selectedDomainIds),
    metric_type: metricType,
    chart_type: savedChartType,
    grouping_column_id: groupingColumnId || undefined,
    grouping_column_id_2: groupingColumnId2 || undefined,
    grouping_mode: groupingMode !== 'column' ? groupingMode : undefined,
    decompose: decompose || undefined,
    exclude_values: excludeValues.length > 0 ? excludeValues : undefined,
    hiddenResponseOptions: hiddenResponseOptions.length > 0 ? hiddenResponseOptions : undefined,
    scaleOrder: scaleOrder !== 'natural' ? scaleOrder : undefined,
    formatting: JSON.stringify(formatting) !== JSON.stringify(DEFAULT_FORMATTING) ? formatting : undefined,
    custom_order: sortOrder === 'custom' && customOrder.length > 0 ? customOrder : undefined,
    label_mode: labelMode !== 'full' ? labelMode : undefined,
    hidden_group_values: hiddenGroupValues.length > 0 ? hiddenGroupValues : undefined,
    group_organization: groupOrganization !== 'variable-first' ? groupOrganization : undefined,
    proportion_config: metricType === 'proportion' ? {
      mode: proportionMode,
      operator: proportionOperator,
      threshold_numeric: proportionThreshold,
      threshold_values: proportionValues,
    } : undefined,
    diverging: divergingMode || undefined,
    diverging_center: divergingCenter || undefined,
    show_error_band: showErrorBand || undefined,
    line_style: lineStyle !== 'connected' ? lineStyle : undefined,
    line_overlay: lineOverlay || undefined,
    axis_transform: axisTransform !== 'linear' ? axisTransform : undefined,
    cross_tab_column_id: crossTabColumnId || undefined,
    cross_tab_display: crossTabDisplay !== 'count' ? crossTabDisplay : undefined,
    // R&C tab params
    /**
     * 🔴 #1315 — each R&C key is written ONLY on its own sub-view: the
     * correlation keys on the correlations view, the comparison keys on the
     * comparisons view, `rc_view` and `sig_levels` on both, and NONE on
     * Descriptives or Data Quality. The URL keeps the researcher's R&C setup
     * across a tab switch on purpose, and this literal used to copy it into
     * every save: a Descriptives chart carried `rc_view: 'correlations'` and
     * was refused on the canvas, or — after a visit to Comparisons —
     * `rc_view: 'comparisons'` plus `compare_by` and was DRAWN as a group
     * comparison under its own title.
     *
     * `rc_view` is the canvas's R&C marker (`inline-chart-params.ts::
     * quantChartKind`). #831 made it unconditional so a default-Pearson
     * correlation could be told from a descriptives chart — right for the
     * two R&C views, wrong for the other tabs.
     *
     * ⚠️ Inline ternaries, one key per line, on purpose: two backend tests
     * read this literal — `test_material_config_keys.py` (every key
     * classified, `^ {4}key:`) and `test_material_rc_key_repair.py` (each
     * line below opens with its sub-view's gate, against
     * `services/material_config.py`'s R&C key lists). A spread or a nested
     * object would hide keys from both.
     *
     * ⚠️ Safe because `buildCurrentChartConfig` has exactly ONE caller
     * (`handleAddToMaterials`), so the default-omissions here are stored-JSON
     * brevity and nothing reads them as URL state.
     */
    rc_view: rcSubView ?? undefined,
    corr_type: savingCorrelations && corrType !== 'pearson' ? corrType : undefined,
    sig_levels: rcSubView ? sigLevels : undefined,
    bonferroni: savingCorrelations && correction === CORRECTION_BONFERRONI ? true : undefined,
    correction: rcSubView && correction === CORRECTION_NONE ? correction : undefined,
    cell_format: savingCorrelations && corrCellFormat !== 'r_stars' ? corrCellFormat : undefined,
    corr_colors: savingCorrelations && corrColors !== 'diverging_blue_red' ? corrColors : undefined,
    compare_by: savingComparisons ? compareBy || undefined : undefined,
    compare_by_2: savingComparisons ? compareBy2 || undefined : undefined,
    test_type: savingComparisons && testType !== 'auto' ? testType : undefined,
    nonparametric: savingComparisons ? nonparametric : undefined,
    post_hoc_expanded: savingComparisons ? postHocExpanded : undefined,
    rc_chart_type: savingComparisons && rcChartType !== 'comparison_table' ? rcChartType : undefined,
    exclude_groups: savingComparisons && excludeGroups.length > 0 ? excludeGroups : undefined,
    rc_palette: savingComparisons && rcPalette !== 'default' ? rcPalette : undefined,
    rc_patterns: savingComparisons && rcPatterns !== 'off' ? rcPatterns : undefined,
    groupings_tried: savingComparisons ? savedGroupingsTried(comparisonsTried, currentTriedToken, true) : undefined,
    show_scatter: savingCorrelations && showScatter ? true : undefined,
    show_reg_line: savingCorrelations ? showRegLine : undefined,
    show_jitter: savingCorrelations && showJitter ? true : undefined,
  }), [
    chartTitle, chartSubtitle, chartFootnote, sortOrder, display, scaling,
    showChartN, showGroupN, showVariableN, showCI,
    selectedColumnIds, selectedDomainIds, metricType, savedChartType,
    groupingColumnId, groupingColumnId2, groupingMode, decompose, excludeValues, hiddenResponseOptions, scaleOrder, formatting,
    customOrder, labelMode, hiddenGroupValues, groupOrganization,
    proportionMode, proportionOperator, proportionThreshold, proportionValues,
    divergingMode, divergingCenter, showErrorBand, lineStyle, lineOverlay, axisTransform,
    crossTabColumnId, crossTabDisplay,
    rcSubView, savingCorrelations, savingComparisons, comparisonsTried, currentTriedToken,
    corrType, sigLevels, correction, corrCellFormat, corrColors, compareBy, compareBy2, testType, nonparametric, postHocExpanded, rcChartType, showScatter, showRegLine, showJitter,
    excludeGroups, rcPalette, rcPatterns,
  ])

  // Relevant statistical tests — filter to those matching selected metrics/domains
  // On Descriptives tab, only show Cronbach's alpha (reliability)
  const relevantTests = useMemo(() => {
    if (!allTests.length) return []
    // Descriptives tab: reliability tests target a variable group chosen in the dialog,
    // independent of which metric is charted — so don't gate them on chart selection (#372).
    if (activeTab === 'descriptives') {
      return allTests.filter(t => t.test_type === 'cronbachs_alpha' || t.test_type === 'split_half')
    }
    if (!selectedMetricIds.length) return []
    const selectedDomains = new Set<number>()
    for (const m of selectedMetrics) {
      if (m.input_source_type === 'dataset_domain') {
        selectedDomains.add(m.input_source_id)
      }
    }
    const metricIdSet = new Set(selectedMetricIds)
    return allTests.filter(t => {
      if (t.target_type === 'metric_definition') return metricIdSet.has(t.target_id)
      if (t.target_type === 'analysis_domain') return selectedDomains.has(t.target_id)
      return false
    })
  }, [allTests, selectedMetricIds, selectedMetrics, activeTab])

  // ── Mutations ──────────────────────────────────────────────────────────

  // Ask again for the charts on screen: they are computed on request, so no query invalidation
  // reaches them. After *Compute all*, and after the participant table is refreshed (#2036).
  const recomputeShownCharts = useCallback(() => triggerCompute(asked), [asked, triggerCompute])

  const computeAllMutation = useMutation({
    mutationFn: (staleOnly: boolean = true) => metricsApi.computeAll(pid, staleOnly),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['metrics', pid] })
      // Re-trigger quick-compute to pick up freshly computed results
      recomputeShownCharts()
    },
  })

  // #2036 — the chart or cross-tab on screen read a participant table marked out of date. Beside
  // an answer only: while a chart is computed it says so instead.
  const chartTableOutOfDate = hasAnySelection && !isComputing && (
    chartType === 'cross_tab' ? !!crossTabData?.participant_table_out_of_date : qcTableOutOfDate)

  // Phase 4.7: DomainPickerDetail "Create scale score" — invokes the same
  // analysis-domains/{id}/create-score-metric endpoint the crosswalk uses.
  // Idempotent on the backend, so a stray double-click is safe.
  const createScoreMetricMutation = useMutation({
    mutationFn: (domainId: number) => domainsApi.createScoreMetric(pid, domainId),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['metrics', pid] })
      if (data.computed) {
        toast.success('Scale score created')
      } else {
        toast.warning('Scale score created but could not be computed', {
          description: 'Check that members are paired across datasets.',
        })
      }
    },
    onError: () => {
      toast.error('Could not create scale score')
    },
  })

  // Material mutations
  const addToMaterialsMutation = useMutation({
    mutationFn: ({ collectionId, ...data }: { collectionId: number; material_type: string; config: Record<string, unknown>; auto_name: string; source_tab?: string }) =>
      materialsApi.createMaterial(pid, collectionId, data),
    onSuccess: (created) => {
      // Scope to the project (not a specific collectionId) so this still invalidates
      // the right detail query when the collection was lazily created this save (#469b).
      queryClient.invalidateQueries({ queryKey: ['material-collection-detail', pid] })
      queryClient.invalidateQueries({ queryKey: ['material-collections', pid] })
      // Set as active material (for memos and re-load).
      chartIsHere(created.id)
      setSearchParams(prev => {
        const next = new URLSearchParams(prev)
        next.delete('element')  // clear any legacy alias
        next.set('material', String(created.id))
        return next
      }, { replace: true })
      // Toast with undo
      toast.success('Added to Materials', {
        action: {
          label: 'Undo',
          onClick: () => deleteMaterialMutation.mutate(created.id),
        },
        duration: 5000,
      })
    },
  })

  const deleteMaterialMutation = useMutation({
    mutationFn: (materialId: number) =>
      materialsApi.deleteMaterial(pid, defaultCollectionId!, materialId),
    onSuccess: (_, deletedId) => {
      queryClient.invalidateQueries({ queryKey: ['material-collection-detail', pid, defaultCollectionId] })
      queryClient.invalidateQueries({ queryKey: ['material-collections', pid] })
      if (activeMaterialId === deletedId) {
        setSearchParams(prev => {
          const next = new URLSearchParams(prev)
          next.delete('material')
          next.delete('element')  // legacy alias
          return next
        }, { replace: true })
      }
    },
  })

  // #375a: reorder materials with optimistic cache update + rollback.
  const reorderMaterialsMutation = useMutation({
    mutationFn: (orderedIds: number[]) =>
      materialsApi.reorder(pid, defaultCollectionId!, orderedIds),
    onMutate: async (orderedIds: number[]) => {
      const key = ['material-collection-detail', pid, defaultCollectionId]
      await queryClient.cancelQueries({ queryKey: key })
      const previous = queryClient.getQueryData<MaterialCollectionDetailResponse>(key)
      if (previous?.materials) {
        const byId = new Map(previous.materials.map(m => [m.id, m]))
        const reordered = orderedIds.map(id => byId.get(id)).filter((m): m is MaterialResponse => !!m)
        queryClient.setQueryData(key, { ...previous, materials: reordered })
      }
      return { key, previous }
    },
    onError: (_e, _ids, ctx) => {
      if (ctx?.previous) queryClient.setQueryData(ctx.key, ctx.previous)
      toast.error('Could not reorder materials')
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['material-collection-detail', pid, defaultCollectionId] })
    },
  })

  // Statistical test mutations
  const createTestMutation = useMutation({
    mutationFn: (data: { test_type: string; target_type: string; target_id: number }) =>
      statisticalTestsApi.create(pid, data),
    onSuccess: async (created) => {
      setTestDialog({ open: false, step: 1, type: null, targetId: 0 })
      // Auto-compute the newly created test
      try {
        await statisticalTestsApi.compute(pid, created.id, coderScope)
      } catch { /* ignore compute errors — test stays stale */ }
      queryClient.invalidateQueries({ queryKey: ['statistical-tests', pid] })
    },
  })

  // #395: guard against creating a byte-identical statistical test. A test is a
  // duplicate when it shares (test_type, target_type, target_id) with an existing
  // one — same construct + same item set. Skip-with-toast instead of stacking
  // identical rows (the reliability panel was the worst-felt case).
  const submitTest = (testType: string, targetType: string, targetId: number) => {
    // #963 — the duplicate check below is only a check once the list has
    // answered. Refusing here (rather than disabling the dialog's submit) keeps
    // the whole flow reachable: a researcher can pick their scale while the
    // list loads, and the act itself waits.
    if (testsLoad.status !== 'ready') {
      toast.info(
        testsLoad.status === 'failed'
          ? 'Your saved tests could not be loaded, so a duplicate cannot be ruled out. Retry the list first.'
          : 'Still loading your saved tests — try again in a moment.',
      )
      return
    }
    const existing = allTests.find(
      t => t.test_type === testType && t.target_type === targetType && t.target_id === targetId,
    )
    if (existing) {
      const isReliability = testType === 'cronbachs_alpha' || testType === 'split_half'
      toast.info(
        isReliability
          ? `A ${TEST_TYPE_LABELS[testType] || 'reliability'} test for ${existing.target_label || 'this scale'} already exists.`
          : `This test for ${existing.target_label || 'this target'} already exists.`,
      )
      setTestDialog({ open: false, step: 1, type: null, targetId: 0 })
      return
    }
    createTestMutation.mutate({ test_type: testType, target_type: targetType, target_id: targetId })
  }

  const computeTestMutation = useMutation({
    mutationFn: (testId: number) => statisticalTestsApi.compute(pid, testId, coderScope),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['statistical-tests', pid] })
    },
  })

  const deleteTestMutation = useMutation({
    mutationFn: (testId: number) => statisticalTestsApi.delete(pid, testId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['statistical-tests', pid] })
    },
  })

  const computeAllTestsMutation = useMutation({
    mutationFn: (staleOnly: boolean) => statisticalTestsApi.computeAll(pid, staleOnly),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['statistical-tests', pid] })
    },
  })

  // ── Palette helpers ────────────────────────────────────────────────────

  /**
   * What a saved chart holds and no address does: every setting of a chart kept in this page's own state.
   * 🔴 A new one is restored HERE, never in `loadMaterial`, or it is lost when the page is loaded again and
   * another figure stands under the saved title (#2227). `AnalysisView.saved-chart-reload-2227.test.tsx`
   * fails on a setter called there.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const restoreUnaddressed = useCallback((config: Record<string, any>) => {
    // #2189 — one saved from Relationships & Comparisons by an earlier version can hold the words of the
    // chart that was open before it.
    const words = config.rc_view ? {} : config
    setChartTitle(words.title || '')
    setChartSubtitle(words.subtitle || '')
    setChartFootnote(words.footnote || '')
    setHiddenResponseOptions(config.hiddenResponseOptions || [])
    setScaleOrder(parseCategoryOrder(config.scaleOrder))
    setFormatting({ ...DEFAULT_FORMATTING, ...(config.formatting || {}) })
    setCustomOrder(config.custom_order || [])
    setLabelMode(config.label_mode || 'full')
    setHiddenGroups({
      of: groupingOf(config.grouping_column_id, config.grouping_column_id_2, config.grouping_mode),
      values: config.hidden_group_values || [],
    })
    setGroupOrganization(
      config.group_organization === 'question-first'
        ? 'variable-first'  // backward-compat alias for legacy saved Material configs (#309)
        : (config.group_organization || 'variable-first')
    )
    setShowErrorBand(!!config.show_error_band)
    setLineStyle(config.line_style || 'connected')
    setLineOverlay(!!config.line_overlay)
    setPostHocExpanded(config.post_hoc_expanded !== false)
    if (config.proportion_config) {
      setProportionMode(config.proportion_config.mode || 'numeric')
      setProportionOperator(config.proportion_config.operator || '>=')
      setProportionThreshold(config.proportion_config.threshold_numeric ?? 4)
      setProportionValues(config.proportion_config.threshold_values || [])
    } else {
      setProportionMode('values')
      setProportionOperator('>=')
      setProportionThreshold(4)
      setProportionValues([])
    }
  }, [])

  const loadMaterial = useCallback((element: MaterialResponse) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const config = (element.config || {}) as Record<string, any>
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      next.delete('element')  // clear any legacy alias
      next.set('material', String(element.id))

      // Switch to correct tab
      if (element.source_tab && element.source_tab !== 'descriptives') {
        next.set('tab', element.source_tab === 'correlations' || element.source_tab === 'comparisons' ? 'rc' : element.source_tab)
      } else {
        next.delete('tab')
      }

      // Apply column/domain selections
      if (config.column_ids?.length > 0) next.set('columns', config.column_ids.join(','))
      else next.delete('columns')
      if (config.domain_ids?.length > 0) next.set('domains', config.domain_ids.join(','))
      else next.delete('domains')
      if (config.metric_type) next.set('metricType', config.metric_type)
      else next.delete('metricType')

      // Chart display config
      if (config.sort) next.set('sort', config.sort)
      else next.delete('sort')
      if (config.display) next.set('display', config.display)
      else next.delete('display')
      if (config.scaling) next.set('scaling', config.scaling)
      else next.delete('scaling')
      if (config.showChartN) next.set('showChartN', '1')
      else next.delete('showChartN')
      if (config.showGroupN) next.set('showGroupN', '1')
      else next.delete('showGroupN')
      if (config.showVariableN) next.set('showVariableN', config.showVariableN)
      else next.delete('showVariableN')
      if (config.showCI) next.set('showCI', '1')
      else next.delete('showCI')

      const ct = config.chart_type === 'bar' ? 'horizontal_bar' : config.chart_type
      if (ct) next.set('chartType', ct)
      else next.delete('chartType')

      if (config.grouping_column_id) next.set('groupBy', String(config.grouping_column_id))
      else next.delete('groupBy')
      if (config.grouping_column_id_2) next.set('groupBy2', String(config.grouping_column_id_2))
      else next.delete('groupBy2')
      if (config.grouping_mode && config.grouping_mode !== 'column') next.set('groupMode', config.grouping_mode)
      else next.delete('groupMode')
      if (config.exclude_values?.length) next.set('exclude', joinTextList(config.exclude_values))
      else next.delete('exclude')

      if (config.decompose) next.set('decompose', '1')
      else next.delete('decompose')
      if (config.diverging) next.set('diverging', '1')
      else next.delete('diverging')
      if (config.diverging_center) next.set('divergingCenter', config.diverging_center)
      else next.delete('divergingCenter')
      if (config.axis_transform && config.axis_transform !== 'linear') next.set('axisTransform', config.axis_transform)
      else next.delete('axisTransform')
      if (config.cross_tab_column_id) next.set('crossTabCol', String(config.cross_tab_column_id))
      else next.delete('crossTabCol')
      if (config.cross_tab_display && config.cross_tab_display !== 'count') next.set('crossTabDisplay', config.cross_tab_display)
      else next.delete('crossTabDisplay')

      // R&C tab params
      if (config.rc_view && config.rc_view !== 'correlations') next.set('rcView', config.rc_view)
      else next.delete('rcView')
      if (config.corr_type && config.corr_type !== 'pearson') next.set('corrType', config.corr_type)
      else next.delete('corrType')
      if (config.sig_levels) {
        const sl = config.sig_levels
        next.set('sigLevels', [sl.show_05 ? '05' : '', sl.show_01 ? '01' : '', sl.show_001 ? '001' : ''].filter(Boolean).join(',') || '05')
      }
      const savedCorrection = readListCorrection(config.correction, config.bonferroni)
      if (savedCorrection === CORRECTION_BONFERRONI) next.set('bonferroni', '1')
      else next.delete('bonferroni')
      if (savedCorrection === CORRECTION_NONE) next.set('correction', savedCorrection)
      else next.delete('correction')
      if (config.cell_format && config.cell_format !== 'r_stars') next.set('cellFormat', config.cell_format)
      else next.delete('cellFormat')
      if (config.corr_colors && config.corr_colors !== 'diverging_blue_red') next.set('corrColors', config.corr_colors)
      else next.delete('corrColors')
      if (config.compare_by) next.set('compareBy', String(config.compare_by))
      else next.delete('compareBy')
      if (config.compare_by_2) next.set('compareBy2', String(config.compare_by_2))
      else next.delete('compareBy2')
      if (config.test_type && config.test_type !== 'auto') next.set('testType', config.test_type)
      else next.delete('testType')
      if (config.nonparametric === true) next.set('nonparametric', '1')
      else next.delete('nonparametric')
      if (config.rc_chart_type && config.rc_chart_type !== 'table') next.set('rcChartType', config.rc_chart_type)
      else next.delete('rcChartType')
      if (config.exclude_groups?.length) next.set('excludeGroups', joinTextList(config.exclude_groups))
      else next.delete('excludeGroups')
      if (config.rc_palette && config.rc_palette !== 'default') next.set('rcPalette', config.rc_palette)
      else next.delete('rcPalette')
      if (toPatternMode(config.rc_patterns) !== 'off') next.set('rcPatterns', toPatternMode(config.rc_patterns))
      else next.delete('rcPatterns')
      if (config.show_scatter) next.set('showScatter', '1')
      else next.delete('showScatter')
      if (config.show_reg_line === false) next.set('showRegLine', '0')
      else next.delete('showRegLine')
      if (config.show_jitter) next.set('showJitter', '1')
      else next.delete('showJitter')

      return next
    }, { replace: true })

    restoreUnaddressed(config)
    setMetricTypePrompt(null)
  }, [setSearchParams, restoreUnaddressed])

  // A saved chart the address names, arriving from a Canvas or loaded again (#2227). An address that names a
  // variable holds a chart, and what it holds wins; without one the saved chart is opened whole.
  const addressHoldsChart = !!(columnsRaw || domainsRaw)
  const restoreMaterial = useCallback((element: MaterialResponse) => {
    if (!addressHoldsChart) { loadMaterial(element); return }
    restoreUnaddressed(element.config || {})
    // Its hidden groups are its own grouping's. The address may hold another one, chosen since.
    setHiddenGroups(hidden => (hidden.of === grouping ? hidden : { of: grouping, values: [] }))
  }, [addressHoldsChart, restoreUnaddressed, grouping, loadMaterial])
  const chartIsHere = useSavedChartInAddress(activeMaterialId, materials, restoreMaterial)
  const openMaterial = useCallback((element: MaterialResponse) => {
    chartIsHere(element.id)
    loadMaterial(element)
  }, [chartIsHere, loadMaterial])

  /** Generate auto-name from the surface being saved (#419 — an R&C save
   * must not inherit the stale Descriptives metric type). */
  const generateAutoName = useCallback(() => {
    const columnLabel = (id: number | null) => {
      if (id == null) return null
      const col = columnsData?.columns.find(c => c.id === id)
      return col ? (col.column_name || col.column_text || col.column_code) : null
    }
    return generateMaterialAutoName({
      activeTab,
      metricType,
      metricLabels: selectedMetrics.map(m => metricDisplayLabel(m)),
      rcView,
      rcChartType,
      showScatter,
      compareByLabel: columnLabel(compareBy),
      compareBy2Label: columnLabel(compareBy2),
      descriptiveChartType: chartType,
      crossTabColumnLabel: columnLabel(crossTabColumnId),
      groupByLabel: groupingMode === 'dataset' ? 'dataset' : columnLabel(groupingColumnId),
      groupBy2Label: groupingMode === 'dataset' ? null : columnLabel(groupingColumnId2),
    })
  }, [activeTab, metricType, selectedMetrics, rcView, rcChartType, showScatter, compareBy, compareBy2, columnsData, chartType, crossTabColumnId, groupingMode, groupingColumnId, groupingColumnId2])

  const handleAddToMaterials = useCallback(async () => {
    if (!hasAnySelection) return
    const collectionId = await ensureCollectionId()
    const config = buildCurrentChartConfig()
    // Transform to material config shape: selected_columns → column_ids, etc.
    const { selected_columns, selected_domains, ...rest } = config
    const materialConfig: Record<string, unknown> = {
      ...rest,
      column_ids: selected_columns,
      domain_ids: selected_domains,
    }
    // #1315 — `rcSubView` is the SAME derivation the config's R&C keys read.
    let materialType: string
    if (rcSubView === 'comparisons') {
      materialType = rcChartType === 'comparison_table' ? 'comparison_table' : rcChartType || 'comparison_table'
    } else if (rcSubView === 'correlations') {
      materialType = showScatter ? 'scatter_matrix' : 'correlation_matrix'
    } else {
      materialType = savedChartType || 'horizontal_bar'   // #1823: the drawn type, as the config's `chart_type`
    }
    addToMaterialsMutation.mutate({
      collectionId,
      material_type: materialType,
      config: materialConfig,
      auto_name: generateAutoName(),
      source_tab: rcSubView ?? 'descriptives',
    })
  }, [ensureCollectionId, hasAnySelection, buildCurrentChartConfig, savedChartType, addToMaterialsMutation, generateAutoName, rcSubView, rcChartType, showScatter])

  const handleChartTypeSelect = useCallback((type: ChartType) => {
    // #509: no requiresMetricTypeChange entry = type not applicable to the
    // current selection — activeChartType would reject it, leaving a dead
    // chartType param that suddenly activates when the selection changes.
    if (!(type in chartTypeInfo.requiresMetricTypeChange)) return
    const req = chartTypeInfo.requiresMetricTypeChange[type]
    if (req === null || req === undefined) {
      // Compatible — just switch chart type
      setUrlParam('chartType', type)
      setMetricTypePrompt(null)
    } else if (req.length === 1) {
      // Single compatible metric type — switch silently
      setSearchParams(prev => {
        const next = new URLSearchParams(prev)
        next.set('chartType', type)
        next.set('metricType', req[0])
        return next
      }, { replace: true })
      setMetricTypePrompt(null)
    } else {
      // Multiple options — show prompt
      setMetricTypePrompt({ chartType: type, options: req })
    }
  }, [chartTypeInfo, setUrlParam, setSearchParams])

  const handleMetricTypePromptSelect = useCallback((mt: MetricType) => {
    if (!metricTypePrompt) return
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      next.set('chartType', metricTypePrompt.chartType)
      next.set('metricType', mt)
      return next
    }, { replace: true })
    setMetricTypePrompt(null)
  }, [metricTypePrompt, setSearchParams])

  // ── Active analysis name ───────────────────────────────────────────────

  const activeMaterial = materials.find(e => e.id === activeMaterialId)

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Toolbar */}
      <div className="bg-mm-surface border-b px-4 py-3 flex items-center gap-3 flex-shrink-0">
        <h1 className="text-lg font-semibold">
          {activeMaterial ? (activeMaterial.custom_name || activeMaterial.auto_name) : 'Quantitative Analysis'}
        </h1>
        <div className="flex-1" />
        <Link to={`/projects/${pid}/datasets/variable-groups`}>
          <Button variant="ghost" size="sm" className="text-mm-text-muted">
            <Layers className="w-4 h-4 mr-1" />
            Variable Groups
          </Button>
        </Link>
        {selectedMetrics.some(m => m.metric_type !== 'frequency_distribution' && m.results.length > 0) && (
          <Button variant="outline" size="sm" onClick={() => {
            const ids = selectedMetrics
              .filter(m => m.metric_type !== 'frequency_distribution' && m.results.length > 0)
              .map(m => m.id)
            metricsApi.rowMatrix(Number(pid), ids, 'csv', coderScope)
          }} title="Export record x variable matrix as CSV">
            <Download className="w-3 h-3 mr-1" /> Export Matrix
          </Button>
        )}
        {hasAnySelection && (
          <Button size="sm" onClick={handleAddToMaterials} disabled={addToMaterialsMutation.isPending}>
            <SwatchBook className="w-3 h-3 mr-1" />
            Add to Materials
          </Button>
        )}
      </div>

      {/* Tab bar */}
      <div
        className="bg-mm-surface border-b px-4 flex items-end gap-0 flex-shrink-0"
        role="tablist"
        aria-label="Analysis tabs"
        onKeyDown={(e: ReactKeyboardEvent<HTMLDivElement>) => {
          const tabs: ('descriptives' | 'rc' | 'data_quality')[] = ['descriptives', 'rc', 'data_quality']
          const idx = tabs.indexOf(activeTab)
          let next: typeof tabs[number] | undefined
          if (e.key === 'ArrowRight') {
            next = tabs[(idx + 1) % tabs.length]
          } else if (e.key === 'ArrowLeft') {
            next = tabs[(idx - 1 + tabs.length) % tabs.length]
          } else if (e.key === 'Home') {
            next = 'descriptives'
          } else if (e.key === 'End') {
            next = 'data_quality'
          }
          if (next) {
            e.preventDefault()
            setUrlParam('tab', next)
            const target = (e.currentTarget as HTMLDivElement).querySelector(`[data-tab="${next}"]`) as HTMLButtonElement | null
            target?.focus()
          }
        }}
      >
        {(['descriptives', 'rc', 'data_quality'] as const).map(tab => {
          const isActive = activeTab === tab
          const label = tab === 'descriptives' ? 'Descriptives' : tab === 'rc' ? 'Relationships & Comparisons' : 'Data Quality'
          return (
            <button
              key={tab}
              id={`tab-${tab}`}
              role="tab"
              data-tab={tab}
              aria-selected={isActive}
              tabIndex={isActive ? 0 : -1}
              className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors -mb-px ${
                isActive
                  ? 'border-mm-blue text-mm-text'
                  : 'border-transparent text-mm-text-muted hover:text-mm-text-secondary hover:border-mm-border-subtle'
              }`}
              onClick={() => setUrlParam('tab', tab)}
            >
              {label}
            </button>
          )
        })}
      </div>

      <PanelGroup
        orientation="horizontal"
        defaultLayout={defaultLayout ?? ANALYSIS_DEFAULT_LAYOUT}
        onLayoutChanged={onLayoutChanged}
        className="flex-1"
      >
        {/* Left sidebar */}
        <Panel id="sidebar" {...ANALYSIS_SIDEBAR_PANEL}>
          <AnalysisSidebar
            pid={pid}
            activeTab={activeTab}
            setUrlParam={setUrlParam}
            setSearchParams={setSearchParams}
            materials={materials}
            activeMaterialId={activeMaterialId}
            onLoadMaterial={openMaterial}
            onDeleteMaterial={(id) => deleteMaterialMutation.mutate(id)}
            onReorderMaterials={(ids) => reorderMaterialsMutation.mutate(ids)}
            selectedColumnIds={selectedColumnIds}
            selectedDomainIds={selectedDomainIds}
            domainsFull={domainsData?.domains}
            metricsList={allMetrics}
            onCreateScoreMetric={(domainId) => createScoreMetricMutation.mutate(domainId)}
            isCreatingScoreMetric={createScoreMetricMutation.isPending}
            selectedMetrics={selectedMetrics}
            hasAnySelection={hasAnySelection}
            isComputing={isComputing}
            chartType={chartType}
            metricType={metricType}
            sortOrder={sortOrder}
            display={display}
            scaling={scaling}
            scaleOrder={scaleOrder}
            groupingColumnId={groupingColumnId}
            groupingColumnId2={groupingColumnId2}
            groupingMode={groupingMode}
            excludeValues={excludeValues}
            hiddenResponseOptions={hiddenResponseOptions}
            formatting={formatting}
            showCI={showCI}
            showChartN={showChartN}
            showGroupN={showGroupN}
            showVariableN={showVariableN}
            showSampleSizes={showSampleSizes}
            labelMode={labelMode}
            hasShortLabels={hasShortLabels}
            customOrder={customOrder}
            metricLabelsMap={metricLabelsMap}
            responseLabels={responseLabels}
            canGroupBy={canGroupBy}
            groupByDisabledReason={groupByDisabledReason}
            charted={charted}
            chartTitle={chartTitle}
            chartSubtitle={chartSubtitle}
            chartFootnote={chartFootnote}
            hiddenGroupValues={hiddenGroupValues}
            availableGroupValues={availableGroupValues}
            groupOrganization={groupOrganization}
            proportionMode={proportionMode}
            proportionOperator={proportionOperator}
            proportionThreshold={proportionThreshold}
            proportionValues={proportionValues}
            availableScaleValues={availableScaleValues}
            divergingMode={divergingMode}
            divergingCenter={divergingCenter}
            divergingCenterAuto={divergingCenterAuto}
            hasMixedScales={hasMixedScales}
            showErrorBand={showErrorBand}
            lineStyle={lineStyle}
            lineOverlay={lineOverlay}
            axisTransform={axisTransform}
            crossTabColumnId={crossTabColumnId}
            crossTabDisplay={crossTabDisplay}
            crossTabEligibleColumns={crossTabEligibleColumns}
            decompose={decompose}
            canDecompose={canDecompose}
            groupByAvailability={groupByAvailability}
            sharedGroupings={sharedGroupings}
            onFormattingChange={patch => setFormatting(prev => ({ ...prev, ...patch }))}
            onLabelModeChange={setLabelMode}
            onCustomOrderChange={setCustomOrder}
            onScaleOrderChange={v => setScaleOrder(parseCategoryOrder(v))}
            onHiddenResponseOptionsChange={setHiddenResponseOptions}
            onTitleChange={setChartTitle}
            onSubtitleChange={setChartSubtitle}
            onFootnoteChange={setChartFootnote}
            onShowErrorBandChange={setShowErrorBand}
            onLineStyleChange={setLineStyle}
            onLineOverlayChange={setLineOverlay}
            onHiddenGroupValuesChange={values => setHiddenGroups({ of: grouping, values })}
            onGroupOrganizationChange={setGroupOrganization}
            onProportionConfigChange={config => {
              if (config.mode === 'numeric') {
                setProportionMode('numeric')
                if (config.operator !== undefined) setProportionOperator(config.operator)
                if (config.threshold_numeric !== undefined) setProportionThreshold(config.threshold_numeric)
              } else {
                setProportionMode('values')
                if (config.threshold_values !== undefined) setProportionValues(config.threshold_values)
              }
            }}
            selectionHasOrderedScale={selectionHasOrderedScale}
            rcView={rcView}
            rcChartType={rcChartType}
            corrType={corrType}
            sigLevelsRaw={sigLevelsRaw}
            correction={correction}
            showScatter={showScatter}
            showRegLine={showRegLine}
            showJitter={showJitter}
            corrCellFormat={corrCellFormat}
            corrColors={corrColors}
            compareBy={compareBy}
            compareBy2={compareBy2}
            testType={testType}
            nonparametric={nonparametric}
            excludeGroups={excludeGroups}
            rcPalette={rcPalette}
            rcPatterns={rcPatterns}
            comparisonData={comparisonData}
            analysisColumnsData={analysisColumnsData}
            hasComparisonSelection={hasComparisonSelection}
            hasRcSelection={hasRcSelection}
            dqView={dqView}
            dqIncludeNA={dqIncludeNA}
            dqIncludeEmpty={dqIncludeEmpty}
            dqSort={dqSort}
            dqColumnIds={dqColumnIds}
            dqIsMultiDataset={dqIsMultiDataset}
            dqHasNumericVars={dqHasNumericVars}
            mcarIsPending={mcarMutation.isPending}
            mcarResult={mcarMutation.data ?? null}
            mcarError={mcarMutation.error as Error | null}
            onMcarRun={() => mcarMutation.mutate()}
          />
        </Panel>

        {/* Resize handle */}
        {/* A focusable separator with no name announces as bare "separator"
            (#559) — the library supplies the role and the tab stop, not a label. */}
        <PanelResizeHandle
          aria-label="Resize the sidebar"
          className="w-1.5 bg-mm-bg hover:bg-mm-blue/20 active:bg-mm-blue/30 transition-colors cursor-col-resize flex items-center justify-center">
          <div className="w-0.5 h-8 rounded-full bg-mm-border-medium" />
        </PanelResizeHandle>

        {/* Main area */}
        <Panel id="main" defaultSize="78" minSize="50">
          {/* #1995: `relative` — the chart's `sr-only` caption ("Histogram, 6 bins") is absolutely
              positioned; unpositioned, this scroller let it lengthen the DOCUMENT (+50 px at 640×360). */}
          <div className="relative h-full overflow-y-auto p-4">
            {/* #1615 — a selection naming a rating score the viewer cannot see while blind
                (the picker no longer offers one; a link or a Material still can). One line
                above every tab, since the score is left out of each. */}
            {withheldSelectionText && (
              <p className="mb-3 text-xs text-mm-text-muted" role="status" data-testid="withheld-selection">
                {withheldSelectionText}
              </p>
            )}
            {/* D295 — the panel on screen says the server's own count when the marks missed some. */}
            {withheldDoorText && (
              <p className="mb-3 text-xs text-mm-text-muted" data-testid="withheld-door">
                {withheldDoorText}
              </p>
            )}
            {/* #791 / #1890 — the comparison's live region, above the tabs so it is in the page
                (and stays mounted) where comparisons render: R&C › Comparisons. A live region
                must exist before its text changes, so it is never mounted conditionally. */}
            <div role="status" aria-live="polite" className="sr-only" id="comparison-announcements">
              {compAnnouncement}
            </div>
            {activeTab === 'rc' ? (
              <CorrelationsComparisonsContent
                pid={pid}
                rcView={rcView}
                hasRcSelection={hasRcSelection}
                rcColumnIds={rcColumnIds}
                rcDomainIds={rcDomainIds}
                corrType={corrType}
                corrMatrixData={corrMatrixData}
                isCorrFetching={isCorrFetching}
                showScatter={showScatter}
                scatterMatrixData={scatterMatrixData}
                isScatterFetching={isScatterFetching}
                showRegLine={showRegLine}
                showJitter={showJitter}
                corrCellFormat={corrCellFormat}
                corrColors={corrColors}
                sigLevels={sigLevels}
                correction={correction}
                hasComparisonSelection={hasComparisonSelection}
                compareBy={compareBy}
                compareBy2={compareBy2}
                testType={testType}
                nonparametric={nonparametric}
                rcChartType={rcChartType}
                comparisonData={comparisonData}
                isComparisonFetching={isComparisonFetching}
                excludeGroups={excludeGroups}
                rcFormatting={rcFormatting}
                postHocExpanded={postHocExpanded}
                onPostHocToggle={() => setPostHocExpanded(v => !v)}
                domains={domainsData?.domains}
                setUrlParam={setUrlParam}
                onChooseScore={id => setUrlParam('columns', String(id))}
                groupingsTriedLine={groupingsTriedLine}
                groupingsTriedFile={triedFileParam(comparisonsTried, currentTriedToken, true)}
              />
            ) : activeTab === 'data_quality' ? (
              <div className="space-y-4" role="tabpanel" id="tabpanel-data_quality" aria-labelledby="tab-data_quality">
                <DataQualityContent
                  pid={pid}
                  hasDqSelection={hasDqSelection}
                  dqView={dqView}
                  dqIncludeNA={dqIncludeNA}
                  dqIncludeEmpty={dqIncludeEmpty}
                  dqSort={dqSort}
                  dqColumnIds={dqColumnIds}
                  dqIsMultiDataset={dqIsMultiDataset}
                  dqSummaryData={dqSummaryData}
                  dqSummaryError={dqSummaryError as Error | null}
                  isDqSummaryFetching={isDqSummaryFetching}
                  dqPatternsData={dqPatternsData}
                  isDqPatternsFetching={isDqPatternsFetching}
                  selectedDomainIds={selectedDomainIds}
                  selectedColumnIds={selectedColumnIds}
                  setUrlParam={setUrlParam}
                />
              </div>
            ) : <div role="tabpanel" id="tabpanel-descriptives" aria-labelledby="tab-descriptives">
            {/* Chart type toolbar */}
            {hasAnySelection && selectedMetrics.length > 0 && (
              <div className="mb-4 space-y-2" data-exclude-export="">
                <ChartTypeToolbar
                  available={chartTypeInfo.available}
                  active={activeChartType || chartTypeInfo.default}
                  onSelect={handleChartTypeSelect}
                  requiresMetricTypeChange={chartTypeInfo.requiresMetricTypeChange}
                  hasGrouping={hasGrouping}
                  disabledReasons={chartTypeInfo.disabledReasons}
                />

                {/* Metric type switch prompt */}
                {metricTypePrompt && (
                  <div className="flex items-center gap-2 px-3 py-2 bg-mm-blue/12 border border-mm-blue/30 rounded text-xs text-mm-blue-text">
                    <span>Show as:</span>
                    {metricTypePrompt.options.map(mt => (
                      <label key={mt} className="flex items-center gap-1 cursor-pointer">
                        <input
                          type="radio"
                          name="metric-type-switch"
                          className="w-3 h-3 accent-mm-blue"
                          onChange={() => handleMetricTypePromptSelect(mt)}
                        />
                        {METRIC_TYPE_OPTIONS.find(o => o.value === mt)?.label || mt}
                      </label>
                    ))}
                    <button
                      className="ml-auto text-mm-blue hover:text-mm-blue-text text-xs"
                      onClick={() => setMetricTypePrompt(null)}
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            )}

            {/*
              Screen reader announcements — TWO regions, deliberately (#791).

              These are unrelated facts on independent clocks: the chart's own
              state, and which statistical test the comparison picked. Sharing one
              region meant neither could clear the other, so a stale sentence about
              one kept sitting beside a live sentence about the other. The
              comparison's region is mounted above the tabs (#1890): here, in the
              Descriptives branch, it was never in the page where comparisons render.
            */}
            <div role="status" aria-live="polite" className="sr-only" id="chart-announcements">
              {chartAnnouncement}
            </div>

            {/* #786 — chart type changed itself; say why, where the chart is. */}
            {autoChartNotice && (
              <div className="flex items-center gap-2 px-3 py-2 mb-2 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded text-xs text-amber-700 dark:text-amber-300">
                <TriangleAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{autoChartNotice}</span>
              </div>
            )}

            {/* Group By auto-clear notice */}
            {groupByCleared && (
              <div className="flex items-center gap-2 px-3 py-2 mb-2 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded text-xs text-amber-700 dark:text-amber-300" role="status">
                Group By was cleared — not available for the current selection
              </div>
            )}

            <ParticipantTableOutOfDateNotice pid={pid} outOfDate={chartTableOutOfDate} onRefreshed={recomputeShownCharts} />

            {/* Chart rendering */}
            <div className="bg-mm-surface rounded-lg border">
              <ChartErrorBoundary>
                <AnalysisChartRenderer
                  hasAnySelection={hasAnySelection}
                  isComputing={isComputing}
                  qcError={qcError}
                  hasResults={hasResults}
                  chartType={chartType}
                  onComputeAll={() => computeAllMutation.mutate(false)}
                  isComputeAllPending={computeAllMutation.isPending}
                  orderedMetrics={orderedMetrics}
                  selectedMetrics={selectedMetrics}
                  colorMap={colorMap}
                  activeLabelMap={activeLabelMap}
                  chartTitle={chartTitle}
                  chartSubtitle={chartSubtitle}
                  chartFootnote={chartFootnote}
                  display={display}
                  scaling={scaling}
                  showChartN={showChartN}
                  showGroupN={showGroupN}
                  showVariableN={showVariableN}
                  showCI={showCI}
                  metricType={metricType}
                  sortOrder={sortOrder}
                  axisTransform={axisTransform}
                  formatting={formatting}
                  hiddenResponseOptions={hiddenResponseOptions}
                  scaleOrder={scaleOrder}
                  hiddenGroupValues={hiddenGroupValues}
                  groupOrganization={groupOrganization}
                  responseLabels={responseLabels}
                  divergingMode={divergingMode}
                  divergingCenter={divergingCenter}
                  divergingCenterAuto={divergingCenterAuto}
                  hasMixedScales={hasMixedScales}
                  hasMixedTypes={hasMixedTypes}
                  scaleScoreAgreement={scaleScoreAgreement}
                  showErrorBand={showErrorBand}
                  lineStyle={lineStyle}
                  lineOverlay={lineOverlay}
                  proportionMode={proportionMode}
                  proportionOperator={proportionOperator}
                  proportionThreshold={proportionThreshold}
                  proportionValues={proportionValues}
                  crossTabColumnId={crossTabColumnId}
                  crossTabDisplay={crossTabDisplay}
                  crossTabData={crossTabData}
                />
              </ChartErrorBoundary>
            </div>

            {/* Statistics section */}
            {(relevantTests.length > 0 || allTests.length > 0 || hasAnySelection) && (
              <div className="mt-4 bg-mm-surface rounded-lg border">
                <button
                  className="w-full flex items-center gap-1 px-4 py-3 text-sm font-medium text-mm-text-secondary"
                  onClick={() => setStatsExpanded(!statsExpanded)}
                  aria-expanded={statsExpanded}
                  aria-controls="statistics-panel"
                >
                  {statsExpanded
                    ? <ChevronDown className="w-4 h-4" />
                    : <ChevronRight className="w-4 h-4" />
                  }
                  <FlaskConical className="w-4 h-4" />
                  {activeTab === 'descriptives' ? 'Reliability' : 'Statistics'}
                  {relevantTests.length > 0 && (
                    <span className="text-xs text-mm-text-faint ml-1">({relevantTests.length})</span>
                  )}
                  {/* #1174 — this button is named by its CONTENT, so the dot's
                      label joins its name. The text-node space keeps it a word
                      apart: margin is not a space (#908). */}
                  {relevantTests.some(t => t.stale) && (
                    <>
                      {' '}
                      <OutOfDateDot size="md" className="ml-1" label="Some tests are out of date" />
                    </>
                  )}
                </button>
                {statsExpanded && (
                  <div id="statistics-panel" className="px-4 pb-4 space-y-2">
                    {/* #963 — "none yet" is a claim about the researcher's
                        saved work, so it waits for the list. The panel's own
                        count in the header above already gates on
                        `relevantTests.length > 0`, so it says nothing while
                        loading and needs no change.

                        ⚠️ **Reachability, measured rather than assumed.** The
                        whole section is gated on
                        `relevantTests.length > 0 || allTests.length > 0 ||
                        hasAnySelection`, and the first two are `[]` while the
                        list loads — so on a project with saved tests and no
                        selection the section is ABSENT for the duration and
                        then appears. That outer gate is deliberately LEFT: an
                        absent section makes no claim, whereas "No reliability
                        tests yet" does, and rendering a section that vanishes a
                        second later trades a false sentence for a flicker. The
                        consequence to know is that this notice is reachable
                        only when the section renders — which is the ordinary
                        case, since a researcher reading a chart has a
                        selection. `submitTest`'s refusal above is unconditional
                        and is the half that protects the data. */}
                    {testsLoad.status !== 'ready' ? (
                      <LoadState
                        load={testsLoad}
                        size="panel"
                        loadingLabel="Loading your saved tests…"
                        failedTitle="Your saved tests could not be loaded."
                      />
                    ) : relevantTests.length === 0 && (
                      <p className="text-sm text-mm-text-faint italic">
                        {activeTab === 'descriptives'
                          ? 'No reliability tests yet — add one with the button below.'
                          : 'No statistical tests for the selected metrics.'}
                      </p>
                    )}
                    {relevantTests.map(test => (
                      <div key={test.id} className="flex items-start gap-2 p-2 rounded border text-sm">
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-medium text-mm-text">
                              {TEST_TYPE_LABELS[test.test_type] || test.test_type}
                            </span>
                            {test.target_label && (
                              <span className="text-mm-text-faint">— {test.target_label}</span>
                            )}
                            {/* #1174 — the row's Compute button is the fix. */}
                            {test.stale && (
                              <OutOfDateDot size="md" className="ml-1" label="Out of date — compute it again" />
                            )}
                          </div>
                          <div className="text-mm-text-secondary mt-0.5 font-mono text-xs">
                            {formatTestResult(test)}
                          </div>
                          {/* #707a: the per-item diagnostics a reviewer asks for.
                              The result line above is a single string and cannot
                              carry a table, which is why `item_variances` was
                              computed and returned for years without ever being
                              displayed. */}
                          {test.test_type === 'cronbachs_alpha' && alphaItems(test) && (
                            <AlphaItemDiagnostics
                              items={alphaItems(test)!}
                              alpha={
                                ((test.result_data as Record<string, unknown> | null)
                                  ?.alpha as number) ?? 0
                              }
                            />
                          )}
                          {/* #710: the split basis, stated rather than assumed.
                              Split-half is split-DEPENDENT, so the coefficient
                              cannot be judged without knowing which items landed
                              in which half — and the researcher can now change
                              it, because the split follows the domain's own item
                              order. Absent on results computed before #710. */}
                          {test.test_type === 'split_half' && splitNote(test) && (
                            <div
                              className="text-xs text-mm-text-faint mt-0.5"
                              title={
                                splitBasisDetail(
                                  (test.result_data as Record<string, unknown> | null)
                                    ?.split_basis as string | undefined,
                                ) ?? undefined
                              }
                            >
                              {splitNote(test)}
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-1 flex-shrink-0">
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 w-7 p-0"
                            onClick={() => computeTestMutation.mutate(test.id)}
                            disabled={computeTestMutation.isPending}
                            title="Compute"
                            // a11y-name-sweep run 12: the name carries the test — with two
                            // saved tests there were two "Compute test" and two "Delete test",
                            // in no list and under no row header, one of them a delete (#891 a).
                            aria-label={`Compute ${savedTestLabel(test)}`}
                          >
                            <Play className="w-3 h-3" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 w-7 p-0 text-red-500 hover:text-red-700"
                            onClick={() => deleteTestMutation.mutate(test.id)}
                            title="Delete"
                            aria-label={`Delete ${savedTestLabel(test)}`}
                          >
                            <Trash2 className="w-3 h-3" />
                          </Button>
                        </div>
                      </div>
                    ))}
                    <div className="flex items-center gap-2 pt-1">
                      <Button
                        variant="outline"
                        size="sm"
                        className="text-xs h-7"
                        onClick={() => setTestDialog({ open: true, step: 1, type: null, targetId: 0 })}
                      >
                        <Plus className="w-3 h-3 mr-1" /> {activeTab === 'descriptives' ? 'Add Reliability Test' : 'Add Statistical Test'}
                      </Button>
                      {relevantTests.some(t => t.stale) && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="text-xs h-7"
                          onClick={() => computeAllTestsMutation.mutate(true)}
                          disabled={computeAllTestsMutation.isPending}
                        >
                          <RefreshCw className={`w-3 h-3 mr-1 ${computeAllTestsMutation.isPending ? 'animate-spin' : ''}`} />
                          Compute Stale
                        </Button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            </div>}
          </div>
        </Panel>
      </PanelGroup>

      {/* Create Statistical Test Dialog */}
      <Dialog open={testDialog.open} onOpenChange={open => {
        setTestDialog(open ? { ...testDialog, open } : { open: false, step: 1, type: null, targetId: 0 })
      }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Add Statistical Test</DialogTitle>
            <DialogDescription>
              {testDialog.step === 1 ? 'What would you like to test?' : 'Select a target'}
            </DialogDescription>
          </DialogHeader>

          {testDialog.step === 1 && (
            <div className="space-y-2">
              <button
                className="w-full text-left p-3 rounded border hover:bg-mm-surface-hover transition-colors"
                onClick={() => setTestDialog(prev => ({ ...prev, type: 'cronbachs_alpha', step: 2 }))}
              >
                <div className="font-medium text-sm">Reliability (Cronbach's Alpha)</div>
                <div className="text-xs text-mm-text-muted mt-0.5">Assess internal consistency of a group's variables</div>
              </button>
              <button
                className="w-full text-left p-3 rounded border hover:bg-mm-surface-hover transition-colors"
                onClick={() => setTestDialog(prev => ({ ...prev, type: 'split_half', step: 2 }))}
              >
                <div className="font-medium text-sm">Split-Half Reliability</div>
                <div className="text-xs text-mm-text-muted mt-0.5">Assess reliability by correlating odd/even item-half scores</div>
              </button>
              {activeTab !== 'descriptives' && (
                <button
                  className="w-full text-left p-3 rounded border hover:bg-mm-surface-hover transition-colors"
                  onClick={() => setTestDialog(prev => ({ ...prev, type: 'group_difference', step: 2 }))}
                >
                  <div className="font-medium text-sm">Group Difference (T-Test / ANOVA)</div>
                  <div className="text-xs text-mm-text-muted mt-0.5">Compare means between groups on a metric</div>
                </button>
              )}
            </div>
          )}

          {testDialog.step === 2 && (testDialog.type === 'cronbachs_alpha' || testDialog.type === 'split_half') && (
            <div className="space-y-3">
              <label htmlFor={testTargetId} className="text-sm font-medium">Variable Group</label>
              <Select
                value={testDialog.targetId ? String(testDialog.targetId) : ''}
                onValueChange={v => setTestDialog(prev => ({ ...prev, targetId: Number(v) }))}
              >
                <SelectTrigger id={testTargetId}>
                  <SelectValue placeholder="Select a group..." />
                </SelectTrigger>
                <SelectContent>
                  {(domainsData?.domains ?? []).map(d => (
                    <SelectItem key={d.id} value={String(d.id)}>{d.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          {testDialog.step === 2 && testDialog.type === 'group_difference' && (
            <div className="space-y-3">
              <label htmlFor={testTargetId} className="text-sm font-medium">Grouped Metric</label>
              <p id={`${testTargetId}-hint`} className="text-xs text-mm-text-muted">Only metrics with a grouping variable or dataset grouping are eligible.</p>
              <Select
                value={testDialog.targetId ? String(testDialog.targetId) : ''}
                onValueChange={v => setTestDialog(prev => ({ ...prev, targetId: Number(v) }))}
              >
                <SelectTrigger id={testTargetId} aria-describedby={`${testTargetId}-hint`}>
                  <SelectValue placeholder="Select a metric..." />
                </SelectTrigger>
                <SelectContent>
                  {(() => {
                    const eligible = allMetrics.filter(
                      m => m.grouping_column_id != null || m.grouping_mode === 'dataset',
                    )
                    const scaleScores = eligible.filter(m => m.origin_context === 'crosswalk_auto')
                    const custom = eligible.filter(m => m.origin_context !== 'crosswalk_auto')
                    return (
                      <>
                        {scaleScores.length > 0 && (
                          <SelectGroup>
                            <SelectLabel>Scale scores</SelectLabel>
                            {scaleScores.map(m => (
                              <SelectItem key={m.id} value={String(m.id)}>
                                {metricDisplayLabel(m)}
                                {m.real_group_count > 0 && <span className="text-mm-text-faint ml-1">({m.real_group_count} groups)</span>}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        )}
                        {custom.length > 0 && (
                          <SelectGroup>
                            <SelectLabel>Custom metrics</SelectLabel>
                            {custom.map(m => (
                              <SelectItem key={m.id} value={String(m.id)}>
                                {metricDisplayLabel(m)}
                                {m.real_group_count > 0 && <span className="text-mm-text-faint ml-1">({m.real_group_count} groups)</span>}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        )}
                      </>
                    )
                  })()}
                </SelectContent>
              </Select>
              {testDialog.targetId > 0 && (() => {
                const m = allMetrics.find(mm => mm.id === testDialog.targetId)
                if (m && m.result_count > 0) {
                  return (
                    <p className="text-xs text-mm-text-muted">
                      {groupDifferenceTestLabel(m.real_group_count)}
                    </p>
                  )
                }
                return <p className="text-xs text-amber-600 dark:text-amber-400">Compute this metric first to determine group count.</p>
              })()}
            </div>
          )}

          <DialogFooter>
            {testDialog.step === 2 && (
              <Button variant="ghost" size="sm" onClick={() => setTestDialog(prev => ({ ...prev, step: 1, type: null, targetId: 0 }))}>
                Back
              </Button>
            )}
            <Button
              size="sm"
              disabled={testDialog.step !== 2 || !testDialog.targetId || createTestMutation.isPending}
              onClick={() => {
                if (testDialog.type === 'cronbachs_alpha') {
                  submitTest('cronbachs_alpha', 'analysis_domain', testDialog.targetId)
                } else if (testDialog.type === 'split_half') {
                  submitTest('split_half', 'analysis_domain', testDialog.targetId)
                } else if (testDialog.type === 'group_difference') {
                  const m = allMetrics.find(mm => mm.id === testDialog.targetId)
                  const testType = pickGroupDifferenceTest(m?.real_group_count ?? 0)
                  submitTest(testType, 'metric_definition', testDialog.targetId)
                }
              }}
            >
              {createTestMutation.isPending ? 'Creating...' : 'Create & Compute'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

