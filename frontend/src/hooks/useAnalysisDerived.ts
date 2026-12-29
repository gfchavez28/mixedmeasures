import { useMemo } from 'react'
import type {
  MetricDefinitionResponse,
  AnalysisColumnsResponse,
  ProjectColumnListResponse,
  AnalysisDomainListResponse,
} from '@/lib/api'
import {
  getApplicableChartTypes,
  getGroupValues,
  buildColumnDomainColorMap,
  detectDivergingCenter,
  metricsHaveMixedScales,
  responseLabelsOf,
  metricTypeTakesGrouping,
  selectionHasOrderedScale as hasOrderedScale,
  type ChartType,
  type SortOrder,
  type LabelMode,
} from '@/lib/chart-data'
import { canGroupAcrossDatasets, type ChartedSelection, type SharedGrouping } from '@/lib/chart-groupings'
import { orderMetrics, shortMetricLabels } from '@/lib/chart-options'
import { metricDisplayLabel } from '@/lib/metric-label'
import { CATEGORICAL_GROUPING_TYPES, CONTINUOUS_TYPES } from '@/lib/dataset-constants'

// ── Hook ─────────────────────────────────────────────────────────────────────

interface UseAnalysisDerivedParams {
  selectedMetrics: MetricDefinitionResponse[]
  customOrder: number[]
  // URL state
  sortOrder: SortOrder
  metricType: string
  selectedColumnIds: Set<number>
  selectedDomainIds: Set<number>
  chartTypeParam: ChartType | null
  excludeValues: string[]
  groupingColumnId: number | null
  groupingMode: 'column' | 'dataset'
  labelMode: LabelMode
  // Query data
  analysisColumnsData: AnalysisColumnsResponse | undefined
  columnsData: ProjectColumnListResponse | undefined
  domainsData: AnalysisDomainListResponse | undefined
}

export function useAnalysisDerived(params: UseAnalysisDerivedParams) {
  const {
    selectedMetrics, customOrder,
    sortOrder, metricType, selectedColumnIds, selectedDomainIds,
    chartTypeParam, excludeValues, groupingColumnId, groupingMode,
    labelMode,
    analysisColumnsData, columnsData, domainsData,
  } = params

  const selectedMetricIds = useMemo(() => selectedMetrics.map(m => m.id), [selectedMetrics])

  // Detect mixed column types in selection (e.g., ordinal + nominal)
  const hasMixedTypes = useMemo(() => {
    if (!analysisColumnsData) return false
    const types = new Set<string>()
    for (const ds of analysisColumnsData.datasets) {
      for (const q of ds.columns) {
        if (selectedColumnIds.has(q.id)) types.add(q.column_type)
      }
    }
    return types.size > 1
  }, [analysisColumnsData, selectedColumnIds])

  // #1737 — *Category order: Most common first* would scramble a scale whose values
  // carry an order of their own (Disagree → Agree, an age 18…80), so it is withheld
  // while any selected variable, or any member of a selected variable group, is one:
  // a type whose answers carry NUMBERS (`VALUE_NUMERIC_TYPES` — ordinal, numeric,
  // percentage, binary). A nominal or demographic variable's answers are labels with
  // no order of their own. Decided 2026-11-24c for ordinal; the review widened it to
  // every numbered type (a numeric variable charted as frequencies is ordered too).
  // The rule is `chart-data.ts::selectionHasOrderedScale`, shared with the Canvas (#1813 c).
  const selectionHasOrderedScale = useMemo(() => {
    if (!analysisColumnsData) return false
    return hasOrderedScale(
      analysisColumnsData.datasets.flatMap(ds => ds.columns), selectedColumnIds, selectedDomainIds,
    )
  }, [analysisColumnsData, selectedColumnIds, selectedDomainIds])

  // The order drawn (*Variable sort*) — a Canvas embed of the saved chart asks the same function (#1442).
  const orderedMetrics = useMemo(
    () => orderMetrics(selectedMetrics, sortOrder, customOrder),
    [selectedMetrics, customOrder, sortOrder],
  )

  // Labels for the DnD reorder list in ChartOptionsPanel
  const metricLabelsMap = useMemo(() => {
    const map = new Map<number, string>()
    for (const m of selectedMetrics) {
      map.set(m.id, metricDisplayLabel(m))
    }
    return map
  }, [selectedMetrics])

  // Short labels (no dataset prefix); a Canvas embed reads the same function.
  const shortLabelMap = useMemo(
    () => shortMetricLabels(selectedMetrics, analysisColumnsData?.datasets.flatMap(ds => ds.columns) ?? []),
    [selectedMetrics, analysisColumnsData],
  )

  // Available scale values for proportion "values" mode picker — union of scale_labels from selected questions
  const availableScaleValues = useMemo(() => {
    const datasets = analysisColumnsData?.datasets ?? []
    const vals = new Set<string>()
    for (const ds of datasets) {
      for (const q of ds.columns) {
        if (selectedColumnIds.has(q.id) && q.scale_labels) {
          for (const label of q.scale_labels) vals.add(label)
        }
      }
    }
    return Array.from(vals)
  }, [analysisColumnsData, selectedColumnIds])

  // Whether any selected metrics have short labels available (controls UI toggle visibility)
  const hasShortLabels = shortLabelMap.size > 0

  // Active label overrides — only used when mode is 'short'
  const activeLabelMap = useMemo(
    () => labelMode === 'short' ? shortLabelMap : undefined,
    [labelMode, shortLabelMap],
  )

  // ── Derived data ───────────────────────────────────────────────────────

  const colorMap = useMemo(
    () => buildColumnDomainColorMap(domainsData?.domains ?? []),
    [domainsData],
  )

  const hasGrouping = useMemo(
    () => selectedMetrics.some(m => m.grouping_column_id != null || m.grouping_mode === 'dataset'),
    [selectedMetrics],
  )

  const hasResults = selectedMetrics.some(m => m.results.length > 0)
  const hasAnySelection = selectedColumnIds.size > 0 || selectedDomainIds.size > 0

  // Extract response labels from current metric results (for Exclude Values + Hide from Chart).
  // Also include currently-excluded values so they remain visible in the checkbox list
  // even after recomputation removes them from result data.
  // #1925: one reading with a Canvas embed's diverging centre (`chart-data.ts`).
  const responseLabels = useMemo(
    () => responseLabelsOf(selectedMetrics, excludeValues),
    [selectedMetrics, excludeValues],
  )

  // Detect whether selected metrics have mixed scale orders
  const hasMixedScales = useMemo(() => metricsHaveMixedScales(orderedMetrics), [orderedMetrics])

  // Scale compatibility: disable frequency charts when types or scales are mixed
  const scaleCompatible = !hasMixedTypes && !hasMixedScales

  /**
   * #522 — histogram eligibility. `CONTINUOUS_TYPES` rather than a hand-rolled
   * array: the #399 rule, and it is deliberately narrower than
   * VALUE_NUMERIC_TYPES (ordinal and binary are discrete response options where
   * one bar per level IS the honest chart).
   */
  const continuousSelection = useMemo(() => {
    if (!analysisColumnsData) return false
    let seen = 0
    for (const ds of analysisColumnsData.datasets) {
      for (const q of ds.columns) {
        if (!selectedColumnIds.has(q.id)) continue
        if (!CONTINUOUS_TYPES.includes(q.column_type)) return false
        seen++
      }
    }
    return seen > 0
  }, [analysisColumnsData, selectedColumnIds])

  /** Distinct response values in the payload — drives the histogram default. */
  const distinctValueCount = useMemo(() => {
    let max = 0
    for (const m of selectedMetrics) {
      for (const r of m.results) {
        const order = (r.result_data as { scale_order?: string[] })?.scale_order
        if (Array.isArray(order)) max = Math.max(max, order.length)
      }
    }
    return max
  }, [selectedMetrics])

  const chartTypeInfo = useMemo(
    () => getApplicableChartTypes(
      metricType, hasGrouping, selectedMetrics.length, scaleCompatible,
      continuousSelection, distinctValueCount,
    ),
    [metricType, hasGrouping, selectedMetrics.length, scaleCompatible, continuousSelection, distinctValueCount],
  )

  const activeChartType: ChartType | null = useMemo(() => {
    if (selectedMetrics.length === 0) return null
    if (chartTypeParam && chartTypeInfo.available.includes(chartTypeParam)) return chartTypeParam
    return chartTypeInfo.default
  }, [chartTypeParam, chartTypeInfo, selectedMetrics.length])

  const chartType = activeChartType

  // Diverging stacked bar: auto-detect center point from response labels
  const divergingCenterAuto = useMemo(() => {
    if (responseLabels.length < 3) return { centerLabel: null, mode: 'boundary' as const }
    return detectDivergingCenter(responseLabels)
  }, [responseLabels])

  // Compute dataset IDs from selected metrics (columns + domains)
  const relevantDatasetIds = useMemo(() => {
    const dsIds = new Set<number>()
    const allQ = columnsData?.columns ?? []
    const dsNameToId = new Map<string, number>()
    for (const ds of analysisColumnsData?.datasets ?? []) {
      dsNameToId.set(ds.name, ds.id)
    }
    for (const m of selectedMetrics) {
      if (m.input_source_type === 'dataset_column') {
        const q = allQ.find(q => q.id === m.input_source_id)
        if (q) dsIds.add(q.dataset_id)
      } else if (m.input_source_type === 'dataset_domain') {
        // Resolve domain dataset names → IDs
        const domain = (analysisColumnsData?.domains ?? []).find(d => d.id === m.input_source_id)
        if (domain) {
          for (const dsName of domain.datasets) {
            const dsId = dsNameToId.get(dsName)
            if (dsId) dsIds.add(dsId)
          }
        }
      }
    }
    return dsIds
  }, [selectedMetrics, columnsData, analysisColumnsData])

  // Stable string key for selected column IDs (for React Query deps)
  const selectedColumnIdsKey = useMemo(
    () => Array.from(selectedColumnIds).sort((a, b) => a - b).join(','),
    [selectedColumnIds],
  )

  // Cross-tab eligible columns: categorical columns in the same dataset as the
  // selected column, excluding the selected column itself.
  const crossTabEligibleColumns = useMemo(() => {
    if (selectedColumnIds.size !== 1) return []
    const selectedColId = Array.from(selectedColumnIds)[0]
    const allQ = columnsData?.columns ?? []
    const selectedCol = allQ.find(q => q.id === selectedColId)
    if (!selectedCol) return []
    return allQ
      .filter(q =>
        q.dataset_id === selectedCol.dataset_id &&
        q.id !== selectedColId &&
        // #399: cross-tab axes are categorical-only (the backend buckets the cross
        // axis by value_text). Continuous numeric/percentage are excluded — bin via
        // recode first. Shared with the other grouping surfaces (invariant I-D).
        CATEGORICAL_GROUPING_TYPES.includes(q.column_type)
      )
      .map(q => ({
        id: q.id,
        label: q.column_name || q.column_text,
        datasetId: q.dataset_id,
      }))
  }, [selectedColumnIds, columnsData])

  // Group By availability — nuanced logic for domains vs columns
  const groupByAvailability = useMemo(() => {
    if (selectedMetrics.length === 0) {
      return { enabled: false, datasetGroupingAvailable: false, reason: '' }
    }
    // #1757 AQ-15: the server refuses every grouping of a Group Aggregate
    // (`metricTypeTakesGrouping`), and the chart then showed its wire-worded refusal.
    // Disabled with the reason instead; the request never carries one, and the
    // page's effect clears a grouping already set.
    if (!metricTypeTakesGrouping(metricType)) {
      return {
        enabled: false,
        datasetGroupingAvailable: false,
        reason: 'A Group Aggregate cannot be split by group — choose Mean to compare groups',
      }
    }
    const hasDomains = selectedDomainIds.size > 0
    const hasColumns = selectedColumnIds.size > 0

    // Mixed column + domain → disabled
    if (hasDomains && hasColumns) {
      return {
        enabled: false,
        datasetGroupingAvailable: false,
        reason: 'Select only variable group metrics or only individual variables to enable grouping',
      }
    }

    if (hasDomains) {
      // Check if any selected domain spans 2+ datasets
      const domains = analysisColumnsData?.domains ?? []
      const selectedDomains = domains.filter(d => selectedDomainIds.has(d.id))
      const anySpansMultiple = selectedDomains.some(d => d.datasets.length >= 2)

      if (anySpansMultiple) {
        // Multi-dataset domain → by dataset, a shared variable, or one that answers for a person
        return { enabled: true, datasetGroupingAvailable: true, reason: '' }
      }
      // Single-dataset domain → demographic columns from that dataset
      return { enabled: true, datasetGroupingAvailable: false, reason: '' }
    }

    // Variables of several datasets: only a variable that answers for a person covers them all.
    if (relevantDatasetIds.size !== 1 && !canGroupAcrossDatasets(analysisColumnsData, relevantDatasetIds)) {
      return {
        enabled: false,
        datasetGroupingAvailable: false,
        reason: 'Select variables from one dataset to enable Group By',
      }
    }
    return { enabled: true, datasetGroupingAvailable: false, reason: '' }
  }, [selectedMetrics.length, metricType, selectedDomainIds, selectedColumnIds, relevantDatasetIds, analysisColumnsData])

  const canGroupBy = groupByAvailability.enabled
  const groupByDisabledReason = groupByAvailability.reason || undefined

  // Decompose: show individual variables within a domain
  const canDecompose = selectedDomainIds.size > 0 && metricType !== 'domain_aggregate'

  // What is charted, for the menus that group it.
  const charted = useMemo<ChartedSelection>(
    () => ({ datasetIds: relevantDatasetIds, columnIds: selectedColumnIds, domainIds: selectedDomainIds }),
    [relevantDatasetIds, selectedColumnIds, selectedDomainIds],
  )

  // The variables the datasets of a charted variable group share, paired as the server pairs them
  // (`SHARED_GROUPING_TYPES`, the types its `demographics` list holds).
  const sharedGroupings = useMemo<SharedGrouping[]>(() => {
    if (!groupByAvailability.datasetGroupingAvailable) return []
    const candidates = analysisColumnsData?.demographics ?? []
    const domains = analysisColumnsData?.domains ?? []
    const selectedDomains = domains.filter(d => selectedDomainIds.has(d.id))

    // Collect all dataset names from selected multi-dataset domains
    const relevantDsNames = new Set<string>()
    for (const d of selectedDomains) {
      if (d.datasets.length >= 2) {
        for (const name of d.datasets) relevantDsNames.add(name)
      }
    }
    if (relevantDsNames.size < 2) return []

    // Grouped by match key: subtype (primary) > column_name lowercase (fallback)
    const groups = new Map<string, typeof candidates>()
    for (const item of candidates) {
      if (!relevantDsNames.has(item.dataset_name)) continue
      const key = item.subtype
        ? `subtype:${item.subtype.toLowerCase()}`
        : item.column_name
          ? `name:${item.column_name.trim().toLowerCase()}`
          : null
      if (!key) continue
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key)!.push(item)
    }

    // Keep groups covering at least 2 relevant datasets
    const people = analysisColumnsData?.people_dataset_id ?? null
    const result: SharedGrouping[] = []
    for (const [, items] of groups) {
      const datasetNames = Array.from(new Set(items.map(d => d.dataset_name)))
      // 🔴 Never the participant table's own: the server gives that one no partner, since it
      // answers for a person in every linked survey, and the menu lists it under the table.
      const anchor = items.find(d => d.dataset_id !== people)
      if (datasetNames.length < 2 || !anchor) continue
      result.push({ anchor, label: anchor.column_name || anchor.column_text, datasetNames })
    }
    return result
  }, [groupByAvailability.datasetGroupingAvailable, analysisColumnsData, selectedDomainIds])

  // Available group values from current metrics (for group filter UI)
  const availableGroupValues = useMemo(() => {
    if (!groupingColumnId && groupingMode !== 'dataset') return [] as string[]
    return getGroupValues(selectedMetrics)
  }, [selectedMetrics, groupingColumnId, groupingMode])

  return {
    selectedMetricIds,
    orderedMetrics,
    metricLabelsMap,
    shortLabelMap,
    availableScaleValues,
    hasShortLabels,
    activeLabelMap,
    colorMap,
    hasGrouping,
    chartTypeInfo,
    activeChartType,
    chartType,
    hasResults,
    hasAnySelection,
    responseLabels,
    hasMixedScales,
    hasMixedTypes,
    selectionHasOrderedScale,
    divergingCenterAuto,
    selectedColumnIdsKey,
    crossTabEligibleColumns,
    groupByAvailability,
    canGroupBy,
    groupByDisabledReason,
    canDecompose,
    sharedGroupings,
    charted,
    availableGroupValues,
  }
}

export type AnalysisDerived = ReturnType<typeof useAnalysisDerived>
