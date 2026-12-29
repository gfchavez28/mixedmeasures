import { useMemo, useCallback } from 'react'
import { toPatternMode, type ChartType, type PatternMode, type SortOrder } from '@/lib/chart-data'
import { useComposableSearchParams } from '@/hooks/useComposableSearchParams'
import { splitTextList } from '@/lib/url-text-list'
import { DEFAULT_LIST_CORRECTION, readListCorrection } from '@/lib/list-correction'
import { parseIntParam } from '@/lib/utils'
import { toComparisonChartType, type ComparisonChartType } from '@/lib/comparison-chart-types'

// ── Helpers ──────────────────────────────────────────────────────────────────

function getDefaultForKey(key: string): string {
  switch (key) {
    case 'tab': return 'descriptives'
    case 'sort': return 'none'
    case 'display': return 'percentage'
    case 'scaling': return 'relative'
    case 'metricType': return 'frequency_distribution'
    case 'chartType': return ''
    case 'showChartN': return ''
    case 'showGroupN': return ''
    case 'showVariableN': return 'off'
    case 'showCI': return ''
    case 'axisTransform': return 'linear'
    case 'crossTabDisplay': return 'count'
    case 'rcView': return 'correlations'
    case 'corrType': return 'pearson'
    case 'sigLevels': return '05,01,001'
    case 'correction': return DEFAULT_LIST_CORRECTION
    case 'bonferroni': return ''
    case 'showScatter': return ''
    case 'showRegLine': return '1'
    case 'showJitter': return ''
    case 'cellFormat': return 'r_stars'
    case 'compareBy': return ''
    case 'compareBy2': return ''
    case 'testType': return 'auto'
    case 'rcChartType': return 'comparison_table'
    case 'dqView': return 'summary'
    case 'dqIncludeNA': return '1'
    case 'dqIncludeEmpty': return '1'
    case 'dqSort': return 'pct_missing'
    default: return ''
  }
}

// ── Hook ─────────────────────────────────────────────────────────────────────

export function useAnalysisUrlState() {
  // #1146 — composable, so two writes in one commit both land (`url-state.md`).
  // `AnalysisView` clears an invalid Group By in one effect and drops invalid params
  // in another; with React Router's own setter the second started from the last
  // render's URL and put the cleared grouping back — kept in the URL, sent with every
  // compute and saved with the chart, under a select that was disabled.
  const [searchParams, setSearchParams] = useComposableSearchParams()

  // ── Tab state ────────────────────────────────────────────────────────
  const activeTab = (searchParams.get('tab') || 'descriptives') as 'descriptives' | 'rc' | 'data_quality'

  // ── R&C sub-tab and correlation state ──────────────────────────────────
  const rcView = (searchParams.get('rcView') || 'correlations') as 'correlations' | 'comparisons'
  const corrType = (searchParams.get('corrType') || 'pearson') as 'pearson' | 'spearman'
  const sigLevelsRaw = searchParams.get('sigLevels') || '05,01,001'
  const sigLevels = useMemo(() => {
    const parts = new Set(sigLevelsRaw.split(','))
    return { show_05: parts.has('05'), show_01: parts.has('01'), show_001: parts.has('001') }
  }, [sigLevelsRaw])
  // #1859 — `bonferroni=1` is how a link made before the *Correction* control says it, and
  // how it is still written: only a saved chart or a link can hold it.
  const correction = readListCorrection(searchParams.get('correction'), searchParams.get('bonferroni') === '1')
  const showScatter = searchParams.get('showScatter') === '1'
  const showRegLine = searchParams.get('showRegLine') !== '0'  // default on
  const showJitter = searchParams.get('showJitter') === '1'
  const corrCellFormat = (searchParams.get('cellFormat') || 'r_stars') as 'r_stars' | 'r_p' | 'r_only'
  const corrColors = searchParams.get('corrColors') || 'diverging_blue_red'

  // ── Comparison state ──────────────────────────────────────────────────
  const compareBy = parseIntParam(searchParams.get('compareBy'))
  const compareBy2 = parseIntParam(searchParams.get('compareBy2'))
  const testType = (searchParams.get('testType') || 'auto') as 'auto' | 't_test' | 'anova'
  const nonparametric = searchParams.get('nonparametric') === '1'
  // Sanitize rather than cast: stale deep links may still carry retired values
  // (e.g. 'forest_plot', removed with #426). The vocabulary lives in ONE place
  // (#525b) — this used to re-declare it as a `||` chain that TypeScript could
  // not check against the union beside it.
  const rcChartType: ComparisonChartType = toComparisonChartType(searchParams.get('rcChartType'))
  const excludeGroupsRaw = searchParams.get('excludeGroups') || ''
  const excludeGroups = useMemo(() => splitTextList(excludeGroupsRaw), [excludeGroupsRaw])
  const rcPalette = searchParams.get('rcPalette') || 'default'
  // The *Patterns* option beside it (2026-12-08); absent or unknown is Off.
  const rcPatterns: PatternMode = toPatternMode(searchParams.get('rcPatterns'))

  // ── Data Quality tab URL state ───────────────────────────────────────────
  const dqView = (searchParams.get('dqView') || 'summary') as 'summary' | 'bar' | 'patterns'
  const dqIncludeNA = searchParams.get('dqIncludeNA') !== '0'
  const dqIncludeEmpty = searchParams.get('dqIncludeEmpty') !== '0'
  const dqSort = (searchParams.get('dqSort') || 'pct_missing') as 'pct_missing' | 'name' | 'dataset'

  // ── URL state extraction ───────────────────────────────────────────────

  // Active material (loaded from materials click).
  // Backward-compat: accept legacy ?element= bookmarks for one release (#343).
  const activeMaterialId = useMemo(() => {
    return parseIntParam(searchParams.get('material') ?? searchParams.get('element'))
  }, [searchParams])

  // Question/domain selection from URL
  const columnsRaw = searchParams.get('columns') || ''
  const domainsRaw = searchParams.get('domains') || ''
  const metricType = searchParams.get('metricType') || 'frequency_distribution'

  const selectedColumnIds = useMemo(() => {
    if (!columnsRaw) return new Set<number>()
    return new Set(columnsRaw.split(',').map(Number).filter(n => !isNaN(n) && n > 0))
  }, [columnsRaw])

  const selectedDomainIds = useMemo(() => {
    if (!domainsRaw) return new Set<number>()
    return new Set(domainsRaw.split(',').map(Number).filter(n => !isNaN(n) && n > 0))
  }, [domainsRaw])

  const decompose = searchParams.get('decompose') === '1'


  const sortOrder = (searchParams.get('sort') || 'none') as SortOrder
  const display = (searchParams.get('display') || 'percentage') as 'percentage' | 'count'
  const scaling = (searchParams.get('scaling') || 'relative') as 'relative' | 'absolute'

  // N display URL state
  const showChartN = searchParams.get('showChartN') === '1'
  const showGroupN = searchParams.get('showGroupN') === '1'
  // Backward-compat: legacy bookmarks/saved configs may use 'showQuestionN'
  const showVariableN = (
    searchParams.get('showVariableN')
    ?? searchParams.get('showQuestionN')
    ?? 'off'
  ) as 'off' | 'differing' | 'all'
  const showSampleSizes = showChartN || showGroupN || showVariableN !== 'off'

  // CI / error bar URL state
  const showCI = searchParams.get('showCI') === '1'

  // Chart type URL state
  const chartTypeParam = searchParams.get('chartType') as ChartType | null

  // Group By and Exclude Values URL state
  const groupingColumnId = useMemo(() => {
    return parseIntParam(searchParams.get('groupBy'))
  }, [searchParams])
  const groupingColumnId2 = useMemo(() => {
    return parseIntParam(searchParams.get('groupBy2'))
  }, [searchParams])
  const groupingMode = (searchParams.get('groupMode') || 'column') as 'column' | 'dataset'
  const excludeValuesRaw = searchParams.get('exclude') || ''
  const excludeValues = useMemo(() => splitTextList(excludeValuesRaw), [excludeValuesRaw])

  // Diverging stacked bar URL state
  const divergingMode = searchParams.get('diverging') === '1'
  const divergingCenter = searchParams.get('divergingCenter') || null

  // Axis transform URL state
  const axisTransform = (searchParams.get('axisTransform') || 'linear') as 'linear' | 'log'

  // Cross-tab URL state
  const crossTabColumnId = useMemo(() => {
    return parseIntParam(searchParams.get('crossTabCol'))
  }, [searchParams])
  const crossTabDisplay = searchParams.get('crossTabDisplay') || 'count'

  // ── URL state helpers ──────────────────────────────────────────────────

  const setUrlParam = useCallback((key: string, value: string) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      if (!value || value === getDefaultForKey(key)) {
        next.delete(key)
      } else {
        next.set(key, value)
      }
      return next
    }, { replace: true })
  }, [setSearchParams])

  return {
    // Raw access for callbacks that need direct searchParams manipulation
    searchParams,
    setSearchParams,
    // Parsed tab state
    activeTab,
    // R&C state
    rcView, corrType, sigLevelsRaw, sigLevels, correction,
    showScatter, showRegLine, showJitter, corrCellFormat, corrColors,
    // Comparison state
    compareBy, compareBy2, testType, nonparametric, rcChartType, excludeGroups, rcPalette, rcPatterns,
    // Data Quality state
    dqView, dqIncludeNA, dqIncludeEmpty, dqSort,
    // Palette
    activeMaterialId,
    // Selection state
    columnsRaw, domainsRaw, metricType, selectedColumnIds, selectedDomainIds, decompose,
    // Chart display state
    sortOrder, display, scaling,
    showChartN, showGroupN, showVariableN, showSampleSizes, showCI,
    chartTypeParam,
    // Grouping state
    groupingColumnId, groupingColumnId2, groupingMode, excludeValuesRaw, excludeValues,
    // Diverging state
    divergingMode, divergingCenter,
    // Axis transform
    axisTransform,
    // Cross-tab state
    crossTabColumnId, crossTabDisplay,
    // Helpers
    setUrlParam,
  }
}

export type AnalysisUrlState = ReturnType<typeof useAnalysisUrlState>
