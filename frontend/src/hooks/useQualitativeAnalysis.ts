import { useState, useCallback, useMemo } from 'react'
import { useLocation } from 'react-router'
import { useComposableSearchParams } from './useComposableSearchParams'
import { parseIntParam } from '@/lib/utils'
import type {
  QualTab,
  QualCodeMode,
  QualChartType,
  QualValueMode,
  QualDenominatorMode,
  QualSortOrder,
  QualOrientation,
  QualRelView,
  QualCooccurrenceLevel,
  QualComparisonChartMode,
  QualTimelineTableMode,
  QualContentMode,
  QuoteGroupBy,
  QuoteSort,
  QuoteDensity,
  QuoteLayout,
} from '@/lib/qual-analysis-types'
import { orientationFromToken } from '@/lib/qual-analysis-types'
import { DEFAULT_FORMATTING, toPatternMode, type ChartFormatting, type PatternMode } from '@/lib/chart-data'
import type { DemographicFilter, MaterialResponse } from '@/lib/api'
import { asLayerScope, type LayerScope } from '@/lib/coding-layers'
import { choiceProducedList, resolveFilterValues, type FilterChoice, type FilterValues } from '@/lib/participant-filter'
import { savedCooccurrenceDrawsEveryCode } from '@/components/canvas/inline-chart-params'
import { qualGroupingFrom, type QualGrouping } from '@/lib/qual-grouping'

function getDefaultForKey(key: string): string {
  switch (key) {
    case 'tab': return 'descriptives'
    case 'codeMode': return 'codes'
    case 'layer': return 'human'
    case 'excl': return '1'
    case 'chart': return 'heatmap'
    case 'val': return 'count'
    case 'denom': return 'total'
    case 'sort': return 'import'
    case 'orient': return 'sr'
    case 'relView': return 'cooccurrence'
    case 'coLevel': return 'segment'
    case 'contentMode': return 'by-code'
    case 'showProp': return '0'
    case 'compMode': return 'table'
    case 'timedMode': return 'code'
    case 'coPreset': return 'green'
    case 'compPalette': return 'default'
    case 'compPatterns': return 'off'
    case 'showEffect': return '1'
    case 'showChartN': return ''
    case 'showSum': return '1'
    case 'showRowN': return '1'
    case 'sGroupBy': return 'code'
    case 'sSort': return 'source'
    case 'sDensity': return 'quote'
    case 'sLayout': return 'auto'
    case 'qbHideCodes': return ''
    case 'qbHideUncoded': return ''
    case 'qbHideConvs': return ''
    case 'qbHideCcols': return ''
    case 'qbHideDocs': return ''
    case 'qbHideObs': return ''
    default: return ''
  }
}

export interface QualitativeAnalysisState {
  // Top-level
  tab: QualTab
  source: 'all' | 'conversations' | 'text'

  // Code selection
  codeMode: QualCodeMode
  selectedCodeIds: Set<number>

  // Source selection
  selectedConversationIds: Set<number>
  selectedTextColumnIds: Set<number>
  selectedDocumentIds: Set<number>
  selectedObservationIds: Set<number>

  // Filters
  excludeFacilitator: boolean
  /** The APPLIED participant filter — the URL's `pids`, what every request sends. */
  participantIds: number[]
  /**
   * #1537/#1538 (D122/D123, 1.6.0) — the *Filters* panel's chosen values, held here so a
   * collapsed panel keeps them, with the list they produced. Null unless the panel's last act
   * wrote the applied list: every other writer clears it. Read it through
   * `lib/participant-filter.ts::participantFilterState`, never directly.
   */
  filterChoice: FilterChoice | null
  /** Track J · J1 item 4 — coder (user) IDs to INCLUDE; empty = all coders. */
  coderIds: number[]
  /** Track J · J2-5 — analysis coding layer: 'human' (default) or the derived 'consensus' layer. */
  layerScope: LayerScope

  // Descriptives
  chartType: QualChartType
  valueMode: QualValueMode
  denominatorMode: QualDenominatorMode
  sortOrder: QualSortOrder
  orientation: QualOrientation

  // Relationships
  relView: QualRelView
  cooccurrenceLevel: QualCooccurrenceLevel
  showProportion: boolean
  cooccurrencePreset: string
  comparisonChartMode: QualComparisonChartMode
  /** #685 — the Timeline's table breakdown, a per-CHART property so it survives a save. */
  timelineTableMode: QualTimelineTableMode
  comparisonPalette: string
  /** The *Patterns* option beside the comparison palette (`compPatterns`, saved `comparison_patterns`). */
  comparisonPatterns: PatternMode
  showEffectSize: boolean
  /** What the comparison and the bar chart group participants by (#1357 LIVE-07) — URL
   *  `groupBy` (an attribute's subtype) or `groupCol` (a column id), never both;
   *  `lib/qual-grouping.ts`. */
  grouping: QualGrouping | null

  // Content
  contentMode: QualContentMode
  contentCodeId: number | null
  contentSource: string | null

  // Quote Board
  quoteGroupBy: QuoteGroupBy
  quoteSort: QuoteSort
  quoteDensity: QuoteDensity
  quoteLayout: QuoteLayout

  // Quote Board exclude filters
  qbHiddenCodeIds: Set<number>
  qbHideUncoded: boolean
  qbHiddenConversationIds: Set<number>
  qbHiddenTextColumnIds: Set<number>
  qbHiddenDocumentIds: Set<number>
  qbHiddenObservationIds: Set<number>

  // Text annotations (not URL-persisted — saved via palette only)
  descTitle: string
  descSubtitle: string
  descFootnote: string
  relTitle: string
  relSubtitle: string
  relFootnote: string

  // Heatmap / Summary table annotations
  showSummaryRow: boolean
  showRowN: boolean

  // Chart N
  showChartN: boolean

  // Formatting (not URL-persisted)
  formatting: ChartFormatting
  customOrder: number[]

  // Palette
  activeMaterialId: number | null
  /** The address holds settings beside the saved analysis it names: the page was loaded again, or Back. The codes
   *  cannot say so, because no code ticked is every code. */
  addressHoldsSettings: boolean
}

export interface QualitativeAnalysisActions {
  setTab: (tab: QualTab) => void
  setSource: (source: 'all' | 'conversations' | 'text') => void
  setCodeMode: (mode: QualCodeMode) => void
  setSelectedCodeIds: (ids: Set<number>) => void
  setSelectedConversationIds: (ids: Set<number>) => void
  setSelectedTextColumnIds: (ids: Set<number>) => void
  setSelectedDocumentIds: (ids: Set<number>) => void
  setSelectedObservationIds: (ids: Set<number>) => void
  setAllSourceIds: (convIds: Set<number>, ccolIds: Set<number>, docIds: Set<number>, obsIds: Set<number>) => void
  setExcludeFacilitator: (exclude: boolean) => void
  /**
   * #1537/#1538 (D123) — the panel's write: a researcher chose or removed a value (or the
   * options those values read changed). Writes the list the values select — none at all when
   * they match no one (D125: there is no wire form for "no one"). With `clearParticipantFilter`
   * and `loadMaterial` (which clears the values), the ONLY writers of `pids` — a fourth must
   * clear `filterChoice` too, or the panel shows values that no longer describe the filter.
   */
  chooseFilterValues: (values: FilterValues, options: readonly DemographicFilter[], projectId: number) => void
  /** The panel's *Clear all* / *Clear filter*: no values, no list. */
  clearParticipantFilter: () => void
  setCoderIds: (ids: number[]) => void
  setLayerScope: (scope: LayerScope) => void
  setChartType: (type: QualChartType) => void
  setValueMode: (mode: QualValueMode) => void
  setDenominatorMode: (mode: QualDenominatorMode) => void
  setSortOrder: (order: QualSortOrder) => void
  setOrientation: (orient: QualOrientation) => void
  setRelView: (view: QualRelView) => void
  setCooccurrenceLevel: (level: QualCooccurrenceLevel) => void
  setShowProportion: (show: boolean) => void
  setCooccurrencePreset: (preset: string) => void
  setComparisonChartMode: (mode: QualComparisonChartMode) => void
  setTimelineTableMode: (mode: QualTimelineTableMode) => void
  setComparisonPalette: (palette: string) => void
  setComparisonPatterns: (mode: PatternMode) => void
  setShowEffectSize: (show: boolean) => void
  /** The ONE writer of both grouping params, so an attribute and a column are never both set. */
  setGrouping: (grouping: QualGrouping | null) => void
  setDescTitle: (v: string) => void
  setDescSubtitle: (v: string) => void
  setDescFootnote: (v: string) => void
  setRelTitle: (v: string) => void
  setRelSubtitle: (v: string) => void
  setRelFootnote: (v: string) => void
  setShowSummaryRow: (v: boolean) => void
  setShowRowN: (v: boolean) => void
  setShowChartN: (v: boolean) => void
  setContentMode: (mode: QualContentMode) => void
  setContentCodeId: (codeId: number | null) => void
  setContentSource: (source: string | null) => void
  setQuoteGroupBy: (v: QuoteGroupBy) => void
  setQuoteSort: (v: QuoteSort) => void
  setQuoteDensity: (v: QuoteDensity) => void
  setQuoteLayout: (v: QuoteLayout) => void
  setQbHiddenCodeIds: (ids: Set<number>) => void
  setQbHideUncoded: (v: boolean) => void
  setQbHiddenConversationIds: (ids: Set<number>) => void
  setQbHiddenTextColumnIds: (ids: Set<number>) => void
  setQbHiddenDocumentIds: (ids: Set<number>) => void
  setQbHiddenObservationIds: (ids: Set<number>) => void
  clearQbFilters: () => void
  setFormatting: (f: ChartFormatting) => void
  onFormattingChange: (patch: Partial<ChartFormatting>) => void
  setCustomOrder: (ids: number[]) => void
  viewCodeInContent: (codeId: number) => void
  /** #683 — takes the BLIND-FORCED coder scope; required so a caller cannot forget it. */
  buildCurrentConfig: (effectiveCoderIds: number[]) => Record<string, unknown>
  loadMaterial: (element: MaterialResponse) => void
  /** Only what no address holds: the words over the chart and its formatting (#2227). */
  restoreUnaddressed: (element: MaterialResponse) => void
  setUrlParam: (key: string, value: string) => void
}

function parseIds(raw: string): Set<number> {
  if (!raw) return new Set()
  const ids = raw.split(',').map(Number).filter(n => !isNaN(n) && n > 0)
  return new Set(ids)
}

function serializeIds(ids: Set<number>): string {
  return Array.from(ids).sort((a, b) => a - b).join(',')
}

export function useQualitativeAnalysis(): QualitativeAnalysisState & QualitativeAnalysisActions {
  // #1129 — composable: the setters below are called several to a tick (the
  // Content tab's auto-select calls five), and React Router's own setter lets
  // only the last write of a tick land.
  const [searchParams, setSearchParams] = useComposableSearchParams()
  const [formatting, setFormatting] = useState<ChartFormatting>({ ...DEFAULT_FORMATTING })
  // #1537 (D122) — the panel's chosen values live HERE, not in the panel, which mounts only
  // while *Filters* is open. Not URL-persisted in 1.6.0 (decided 2026-11-06: later).
  const [filterChoice, setFilterChoice] = useState<FilterChoice | null>(null)

  // Text annotations (per-tab, not URL-persisted — saved via palette only)
  const [descTitle, setDescTitle] = useState('')
  const [descSubtitle, setDescSubtitle] = useState('')
  const [descFootnote, setDescFootnote] = useState('')
  const [relTitle, setRelTitle] = useState('')
  const [relSubtitle, setRelSubtitle] = useState('')
  const [relFootnote, setRelFootnote] = useState('')

  // ── Read URL params (stable primitive deps) ──────────────────────────

  const tabRaw = searchParams.get('tab') || 'descriptives'
  const sourceRaw = searchParams.get('source') || 'all'
  const codeModeRaw = searchParams.get('codeMode') || 'codes'
  const codesRaw = searchParams.get('codes') ?? ''
  const convsRaw = searchParams.get('convs') ?? ''
  const ccolsRaw = searchParams.get('ccols') ?? ''
  const docsRaw = searchParams.get('docs') ?? ''
  const obsRaw = searchParams.get('obs') ?? ''
  const exclRaw = searchParams.get('excl')
  const pidsRaw = searchParams.get('pids') ?? ''
  const codersRaw = searchParams.get('coders') ?? ''
  const layerRaw = searchParams.get('layer') || 'human'
  const chartRaw = searchParams.get('chart') || 'heatmap'
  const valRaw = searchParams.get('val') || 'count'
  const denomRaw = searchParams.get('denom') || 'total'
  const sortRaw = searchParams.get('sort') || 'import'
  const orientRaw = searchParams.get('orient') || 'sr'
  const relViewRaw = searchParams.get('relView') || 'cooccurrence'
  const coLevelRaw = searchParams.get('coLevel') || 'segment'
  const showPropRaw = searchParams.get('showProp') ?? '0'
  const coPresetRaw = searchParams.get('coPreset') || 'green'
  const compModeRaw = searchParams.get('compMode') || 'table'
  const timedModeRaw = searchParams.get('timedMode') === 'coder' ? 'coder' : 'code'
  const compPaletteRaw = searchParams.get('compPalette') || 'default'
  const comparisonPatterns = toPatternMode(searchParams.get('compPatterns'))
  const showEffectRaw = searchParams.get('showEffect') ?? '1'
  const showSumRaw = searchParams.get('showSum') ?? '1'
  const showRowNRaw = searchParams.get('showRowN') ?? '1'
  const showChartNRaw = searchParams.get('showChartN') ?? ''
  const groupByRaw = searchParams.get('groupBy') ?? ''
  const groupColRaw = searchParams.get('groupCol') ?? ''
  const contentModeRaw = searchParams.get('contentMode') || 'by-code'
  const contentCodeRaw = searchParams.get('contentCode') ?? ''
  const contentSrcRaw = searchParams.get('contentSrc') ?? ''
  const sGroupByRaw = searchParams.get('sGroupBy') || 'code'
  const sSortRaw = searchParams.get('sSort') || 'source'
  const sDensityRaw = searchParams.get('sDensity') || 'quote'
  const sLayoutRaw = searchParams.get('sLayout') || 'auto'
  const customOrderRaw = searchParams.get('customOrder') ?? ''
  // Backward-compat: accept legacy ?element= bookmarks for one release (#343).
  const elementRaw = (searchParams.get('material') ?? searchParams.get('element')) ?? ''
  const qbHideCodesRaw = searchParams.get('qbHideCodes') ?? ''
  const qbHideUncodedRaw = searchParams.get('qbHideUncoded') ?? ''
  const qbHideConvsRaw = searchParams.get('qbHideConvs') ?? ''
  const qbHideCcolsRaw = searchParams.get('qbHideCcols') ?? ''
  const qbHideDocsRaw = searchParams.get('qbHideDocs') ?? ''
  const qbHideObsRaw = searchParams.get('qbHideObs') ?? ''

  // ── Derived state ────────────────────────────────────────────────────

  const tab = tabRaw as QualTab
  // Backward compat: treat old 'comments' URL param as 'text'
  const source = (sourceRaw === 'comments' ? 'text' : sourceRaw) as 'all' | 'conversations' | 'text'
  const codeMode = codeModeRaw as QualCodeMode
  const selectedCodeIds = useMemo(() => parseIds(codesRaw), [codesRaw])
  const selectedConversationIds = useMemo(() => parseIds(convsRaw), [convsRaw])
  const selectedTextColumnIds = useMemo(() => parseIds(ccolsRaw), [ccolsRaw])
  const selectedDocumentIds = useMemo(() => parseIds(docsRaw), [docsRaw])
  const selectedObservationIds = useMemo(() => parseIds(obsRaw), [obsRaw])
  const excludeFacilitator = exclRaw !== '0'
  const participantIds = useMemo(() => {
    if (!pidsRaw) return [] as number[]
    return pidsRaw.split(',').map(Number).filter(n => !isNaN(n))
  }, [pidsRaw])

  // #1542 (D123) — a location this hook did not write can carry another list: a link to this
  // page while it is open (TopRail's *Analysis › Qualitative*, a code hit in Search — neither
  // carries `pids`), or Back/Forward after one. The chosen values then no longer describe what
  // is applied, so they are dropped and the panel says the list it was given, or none. Asked
  // ONLY when a new location commits (its `key` — every navigation, `replace` included, makes
  // one), never on an ordinary render: a URL write renders one transition AFTER the choice set
  // beside it (`url-state.md` §2), so until its location arrives a new choice sits beside the
  // old list. Every write of this hook's that keeps a choice writes exactly that choice's list
  // (`chooseFilterValues`; the other setters leave `pids` alone), so only another writer's
  // location can disagree. Adjusted while rendering, the previous key held in STATE, so no
  // render commits the stale claim.
  const location = useLocation()
  const [choiceCheckedAt, setChoiceCheckedAt] = useState(location.key)
  if (location.key !== choiceCheckedAt) {
    setChoiceCheckedAt(location.key)
    if (filterChoice && !choiceProducedList(filterChoice, participantIds)) setFilterChoice(null)
  }
  const coderIds = useMemo(() => {
    if (!codersRaw) return [] as number[]
    return codersRaw.split(',').map(Number).filter(n => !isNaN(n))
  }, [codersRaw])
  // #989 — narrowed through the single source, so a saved `machine` scope in a
  // bookmarked URL survives and an unknown one still falls back to `human`.
  const layerScope = asLayerScope(layerRaw)
  const chartType = chartRaw as QualChartType
  const valueMode = valRaw as QualValueMode
  const denominatorMode = denomRaw as QualDenominatorMode
  const sortOrder = sortRaw as QualSortOrder
  const orientation = orientationFromToken(orientRaw)
  const relView = relViewRaw as QualRelView
  const cooccurrenceLevel = coLevelRaw as QualCooccurrenceLevel
  const showProportion = showPropRaw === '1'
  const cooccurrencePreset = coPresetRaw
  const comparisonChartMode = compModeRaw as QualComparisonChartMode
  const timelineTableMode = timedModeRaw as QualTimelineTableMode
  const comparisonPalette = compPaletteRaw
  const showEffectSize = showEffectRaw !== '0'
  const showSummaryRow = showSumRaw !== '0'
  const showRowN = showRowNRaw !== '0'
  const showChartN = showChartNRaw === '1'
  const grouping = useMemo(() => qualGroupingFrom(groupByRaw, groupColRaw), [groupByRaw, groupColRaw])
  const contentMode = contentModeRaw as QualContentMode
  const contentCodeId = useMemo(() => parseIntParam(contentCodeRaw || null), [contentCodeRaw])
  const contentSource = contentSrcRaw || null
  const quoteGroupBy = sGroupByRaw as QuoteGroupBy
  const quoteSort = sSortRaw as QuoteSort
  const quoteDensity = sDensityRaw as QuoteDensity
  const quoteLayout = sLayoutRaw as QuoteLayout
  const qbHiddenCodeIds = useMemo(() => parseIds(qbHideCodesRaw), [qbHideCodesRaw])
  const qbHideUncoded = qbHideUncodedRaw === '1'
  const qbHiddenConversationIds = useMemo(() => parseIds(qbHideConvsRaw), [qbHideConvsRaw])
  const qbHiddenTextColumnIds = useMemo(() => parseIds(qbHideCcolsRaw), [qbHideCcolsRaw])
  const qbHiddenDocumentIds = useMemo(() => parseIds(qbHideDocsRaw), [qbHideDocsRaw])
  const qbHiddenObservationIds = useMemo(() => parseIds(qbHideObsRaw), [qbHideObsRaw])
  const customOrder = useMemo(() => {
    if (!customOrderRaw) return [] as number[]
    return customOrderRaw.split(',').map(Number).filter(n => !isNaN(n) && n > 0)
  }, [customOrderRaw])
  const activeMaterialId = useMemo(() => parseIntParam(elementRaw || null), [elementRaw])
  const addressHoldsSettings = [...searchParams.keys()].some(key => key !== 'material' && key !== 'element')

  // ── URL param helper ─────────────────────────────────────────────────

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

  // ── Individual setters ───────────────────────────────────────────────

  const setTab = useCallback((v: QualTab) => setUrlParam('tab', v), [setUrlParam])

  const setSource = useCallback((v: 'all' | 'conversations' | 'text') => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      if (v === 'all') next.delete('source')
      else next.set('source', v)
      return next
    }, { replace: true })
  }, [setSearchParams])

  const setCodeMode = useCallback((v: QualCodeMode) => setUrlParam('codeMode', v), [setUrlParam])

  const setSelectedCodeIds = useCallback((ids: Set<number>) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      const str = serializeIds(ids)
      if (!str) next.delete('codes')
      else next.set('codes', str)
      return next
    }, { replace: true })
  }, [setSearchParams])

  const setSelectedConversationIds = useCallback((ids: Set<number>) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      const str = serializeIds(ids)
      if (!str) next.delete('convs')
      else next.set('convs', str)
      return next
    }, { replace: true })
  }, [setSearchParams])

  const setSelectedTextColumnIds = useCallback((ids: Set<number>) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      const str = serializeIds(ids)
      if (!str) next.delete('ccols')
      else next.set('ccols', str)
      return next
    }, { replace: true })
  }, [setSearchParams])

  const setSelectedDocumentIds = useCallback((ids: Set<number>) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      const str = serializeIds(ids)
      if (!str) next.delete('docs')
      else next.set('docs', str)
      return next
    }, { replace: true })
  }, [setSearchParams])

  const setSelectedObservationIds = useCallback((ids: Set<number>) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      const str = serializeIds(ids)
      if (!str) next.delete('obs')
      else next.set('obs', str)
      return next
    }, { replace: true })
  }, [setSearchParams])

  const setAllSourceIds = useCallback((convIds: Set<number>, ccolIds: Set<number>, docIds: Set<number>, obsIds: Set<number>) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      const cs = serializeIds(convIds)
      const cc = serializeIds(ccolIds)
      const ds = serializeIds(docIds)
      const os = serializeIds(obsIds)
      if (!cs) next.delete('convs'); else next.set('convs', cs)
      if (!cc) next.delete('ccols'); else next.set('ccols', cc)
      if (!ds) next.delete('docs'); else next.set('docs', ds)
      if (!os) next.delete('obs'); else next.set('obs', os)
      return next
    }, { replace: true })
  }, [setSearchParams])

  const setExcludeFacilitator = useCallback((exclude: boolean) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      if (exclude) next.delete('excl')
      else next.set('excl', '0')
      return next
    }, { replace: true })
  }, [setSearchParams])

  const writeParticipantIds = useCallback((ids: readonly number[]) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      if (ids.length === 0) next.delete('pids')
      else next.set('pids', ids.join(','))
      return next
    }, { replace: true })
  }, [setSearchParams])

  // #1537 (D123) — every writer of `pids` but the panel's clears the chosen values, because they
  // no longer describe what is applied: `loadMaterial` below. (`setParticipantIds`, the panel's
  // old raw write, is gone — it had no other caller.)
  const chooseFilterValues = useCallback((
    values: FilterValues, options: readonly DemographicFilter[], projectId: number,
  ) => {
    const resolved = resolveFilterValues(values, options)
    if (resolved.kind === 'none') {
      setFilterChoice(null)
      writeParticipantIds([])
      return
    }
    const ids = resolved.kind === 'ids' ? resolved.ids : []
    setFilterChoice({ projectId, values, producedIds: ids })
    writeParticipantIds(ids)
  }, [writeParticipantIds])

  const clearParticipantFilter = useCallback(() => {
    setFilterChoice(null)
    writeParticipantIds([])
  }, [writeParticipantIds])

  const setCoderIds = useCallback((ids: number[]) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      if (ids.length === 0) next.delete('coders')
      else next.set('coders', ids.join(','))
      return next
    }, { replace: true })
  }, [setSearchParams])

  const setLayerScope = useCallback((v: LayerScope) => setUrlParam('layer', v), [setUrlParam])

  const setChartType = useCallback((v: QualChartType) => setUrlParam('chart', v), [setUrlParam])
  const setValueMode = useCallback((v: QualValueMode) => setUrlParam('val', v), [setUrlParam])
  const setDenominatorMode = useCallback((v: QualDenominatorMode) => setUrlParam('denom', v), [setUrlParam])
  const setSortOrder = useCallback((v: QualSortOrder) => setUrlParam('sort', v), [setUrlParam])

  const setOrientation = useCallback((v: QualOrientation) => {
    setUrlParam('orient', v === 'codes-rows' ? 'cr' : 'sr')
  }, [setUrlParam])

  const setRelView = useCallback((v: QualRelView) => setUrlParam('relView', v), [setUrlParam])
  const setCooccurrenceLevel = useCallback((v: QualCooccurrenceLevel) => setUrlParam('coLevel', v), [setUrlParam])
  const setShowProportion = useCallback((v: boolean) => setUrlParam('showProp', v ? '1' : '0'), [setUrlParam])
  const setCooccurrencePreset = useCallback((v: string) => setUrlParam('coPreset', v), [setUrlParam])
  const setComparisonChartMode = useCallback((v: QualComparisonChartMode) => setUrlParam('compMode', v), [setUrlParam])
  const setTimelineTableMode = useCallback((v: QualTimelineTableMode) => setUrlParam('timedMode', v), [setUrlParam])
  const setComparisonPalette = useCallback((v: string) => setUrlParam('compPalette', v), [setUrlParam])
  const setComparisonPatterns = useCallback((v: PatternMode) => setUrlParam('compPatterns', v), [setUrlParam])
  const setShowEffectSize = useCallback((v: boolean) => setUrlParam('showEffect', v ? '1' : '0'), [setUrlParam])
  const setShowSummaryRow = useCallback((v: boolean) => setUrlParam('showSum', v ? '1' : '0'), [setUrlParam])
  const setShowRowN = useCallback((v: boolean) => setUrlParam('showRowN', v ? '1' : '0'), [setUrlParam])
  const setShowChartN = useCallback((v: boolean) => setUrlParam('showChartN', v ? '1' : ''), [setUrlParam])

  // #1357 LIVE-07: both params in ONE write, so choosing a column clears an attribute and back.
  const setGrouping = useCallback((g: QualGrouping | null) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      if (g?.kind === 'attribute') next.set('groupBy', g.subtype)
      else next.delete('groupBy')
      if (g?.kind === 'column') next.set('groupCol', String(g.columnId))
      else next.delete('groupCol')
      return next
    }, { replace: true })
  }, [setSearchParams])
  const setContentMode = useCallback((v: QualContentMode) => setUrlParam('contentMode', v), [setUrlParam])

  const setContentCodeId = useCallback((v: number | null) => {
    setUrlParam('contentCode', v !== null ? String(v) : '')
  }, [setUrlParam])

  const setContentSource = useCallback((v: string | null) => {
    setUrlParam('contentSrc', v ?? '')
  }, [setUrlParam])

  const setQuoteGroupBy = useCallback((v: QuoteGroupBy) => setUrlParam('sGroupBy', v), [setUrlParam])
  const setQuoteSort = useCallback((v: QuoteSort) => setUrlParam('sSort', v), [setUrlParam])
  const setQuoteDensity = useCallback((v: QuoteDensity) => setUrlParam('sDensity', v), [setUrlParam])
  const setQuoteLayout = useCallback((v: QuoteLayout) => setUrlParam('sLayout', v), [setUrlParam])

  const setQbHiddenCodeIds = useCallback((ids: Set<number>) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      const str = serializeIds(ids)
      if (!str) next.delete('qbHideCodes')
      else next.set('qbHideCodes', str)
      return next
    }, { replace: true })
  }, [setSearchParams])

  const setQbHideUncoded = useCallback((v: boolean) => setUrlParam('qbHideUncoded', v ? '1' : ''), [setUrlParam])

  const setQbHiddenConversationIds = useCallback((ids: Set<number>) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      const str = serializeIds(ids)
      if (!str) next.delete('qbHideConvs')
      else next.set('qbHideConvs', str)
      return next
    }, { replace: true })
  }, [setSearchParams])

  const setQbHiddenTextColumnIds = useCallback((ids: Set<number>) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      const str = serializeIds(ids)
      if (!str) next.delete('qbHideCcols')
      else next.set('qbHideCcols', str)
      return next
    }, { replace: true })
  }, [setSearchParams])

  const setQbHiddenDocumentIds = useCallback((ids: Set<number>) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      const str = serializeIds(ids)
      if (!str) next.delete('qbHideDocs')
      else next.set('qbHideDocs', str)
      return next
    }, { replace: true })
  }, [setSearchParams])

  const setQbHiddenObservationIds = useCallback((ids: Set<number>) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      const str = serializeIds(ids)
      if (!str) next.delete('qbHideObs')
      else next.set('qbHideObs', str)
      return next
    }, { replace: true })
  }, [setSearchParams])

  const clearQbFilters = useCallback(() => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      next.delete('qbHideCodes')
      next.delete('qbHideUncoded')
      next.delete('qbHideConvs')
      next.delete('qbHideCcols')
      next.delete('qbHideDocs')
      next.delete('qbHideObs')
      return next
    }, { replace: true })
  }, [setSearchParams])

  const onFormattingChange = useCallback((patch: Partial<ChartFormatting>) => {
    setFormatting(prev => ({ ...prev, ...patch }))
  }, [])

  const setCustomOrder = useCallback((ids: number[]) => {
    setUrlParam('customOrder', ids.length > 0 ? ids.join(',') : '')
  }, [setUrlParam])

  // ── Compound actions ─────────────────────────────────────────────────

  const viewCodeInContent = useCallback((codeId: number) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      next.set('tab', 'content')
      next.set('contentMode', 'by-code')
      next.set('contentCode', String(codeId))
      return next
    }, { replace: true })
  }, [setSearchParams])

  // ── Palette config ───────────────────────────────────────────────────

  /**
   * #683 — `effectiveCoderIds` is a REQUIRED parameter, not an optional
   * override, and that is the whole point: the hook does not know about blind
   * mode (it lives in `QualitativeAnalysisView`), so a caller that forgot to
   * pass the blind-forced scope would silently persist `[]` = "no filter" and
   * the canvas embed would replay MORE than the researcher saw. Making it
   * required means a new caller cannot forget — the same shape as the ownership
   * helpers taking a required `user_id`.
   *
   * ⚠️ The sibling that already did this is `handleDescriptivesExport` (#499),
   * ~20 lines below the materials handler: it threads `effectiveCoderIncludeCsv`
   * so the CSV matches the on-screen numbers. This is that flow, ported.
   *
   * ⚠️ `layer_scope` deliberately takes NO equivalent: there is no
   * `effectiveLayerScope` — blind never forces it, and the one effect that
   * touches it corrects the state itself — so the raw value is already the
   * effective one. One arm, not two.
   */
  const buildCurrentConfig = useCallback((effectiveCoderIds: number[]): Record<string, unknown> => {
    const config: Record<string, unknown> = {
      tab,
      source,
      code_mode: codeMode,
      code_ids: Array.from(selectedCodeIds),
      conversation_ids: Array.from(selectedConversationIds),
      text_column_ids: Array.from(selectedTextColumnIds),
      document_ids: Array.from(selectedDocumentIds),
      observation_ids: Array.from(selectedObservationIds),
      exclude_facilitator: excludeFacilitator,
      participant_ids: participantIds,
      coder_ids: effectiveCoderIds,
      layer_scope: layerScope,
      chart_type: chartType,
      value_mode: valueMode,
      denominator_mode: denominatorMode,
      sort_order: sortOrder,
      orientation: orientRaw,
      rel_view: relView,
      cooccurrence_level: cooccurrenceLevel,
      show_proportion: showProportion,
      cooccurrence_preset: cooccurrencePreset,
      // #1758 (AL-4): this build's co-occurrence counts the ticked codes; an embed saved
      // without the key drew every code and keeps doing so (`inline-chart-params.ts`).
      cooccurrence_follows_codes: true,
      comparison_chart_mode: comparisonChartMode,
      timeline_table_mode: timelineTableMode,
      comparison_palette: comparisonPalette,
      // Stored only when on, so a chart saved with Off is byte-for-byte what it was.
      comparison_patterns: comparisonPatterns !== 'off' ? comparisonPatterns : undefined,
      show_effect_size: showEffectSize,
      group_by: grouping?.kind === 'attribute' ? grouping.subtype : null,
      // #1357 LIVE-07: stored only for a column, so a chart grouped by an attribute (or not at all)
      // is byte-for-byte what it was; an id key, remapped by a `.mmproject` import (`ID_KEYS`).
      group_by_column_id: grouping?.kind === 'column' ? grouping.columnId : undefined,
      content_mode: contentMode,
      content_code_id: contentCodeId,
      content_source: contentSource,
    }
    // Title/subtitle/footnote per-tab
    if (tab === 'relationships') {
      if (relTitle) config.title = relTitle
      if (relSubtitle) config.subtitle = relSubtitle
      if (relFootnote) config.footnote = relFootnote
    } else {
      if (descTitle) config.title = descTitle
      if (descSubtitle) config.subtitle = descSubtitle
      if (descFootnote) config.footnote = descFootnote
    }
    if (!showSummaryRow) config.show_summary_row = false
    if (!showRowN) config.show_row_n = false
    if (showChartN) config.show_chart_n = true
    // Only persist formatting fields that differ from defaults
    const fmtPatch: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(formatting)) {
      if (JSON.stringify(v) !== JSON.stringify(DEFAULT_FORMATTING[k as keyof ChartFormatting])) {
        fmtPatch[k] = v
      }
    }
    if (Object.keys(fmtPatch).length > 0) config.formatting = fmtPatch
    if (customOrder.length > 0) config.custom_order = customOrder
    return config
  }, [
    tab, source, codeMode, selectedCodeIds, selectedConversationIds,
    selectedTextColumnIds, selectedDocumentIds, selectedObservationIds, excludeFacilitator, participantIds, layerScope,
    chartType, valueMode, denominatorMode, sortOrder, orientRaw,
    relView, cooccurrenceLevel, showProportion, cooccurrencePreset, comparisonChartMode, timelineTableMode, comparisonPalette, comparisonPatterns, showEffectSize, showSummaryRow, showRowN, showChartN, grouping, contentMode, contentCodeId, contentSource,
    descTitle, descSubtitle, descFootnote, relTitle, relSubtitle, relFootnote,
    formatting, customOrder,
  ])

  /**
   * What a saved analysis holds and no address does. 🔴 A new setting kept in this hook's own state is
   * restored HERE, never in `loadMaterial`, or it is lost when the page is loaded again (#2227).
   */
  const restoreUnaddressed = useCallback((element: MaterialResponse) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const config = (element.config || {}) as Record<string, any>
    setFormatting({ ...DEFAULT_FORMATTING, ...(config.formatting || {}) })

    // The words are kept per tab: both are cleared, then the saved tab's are set.
    setDescTitle('')
    setDescSubtitle('')
    setDescFootnote('')
    setRelTitle('')
    setRelSubtitle('')
    setRelFootnote('')
    if (config.tab === 'relationships') {
      setRelTitle(config.title || '')
      setRelSubtitle(config.subtitle || '')
      setRelFootnote(config.footnote || '')
    } else {
      setDescTitle(config.title || '')
      setDescSubtitle(config.subtitle || '')
      setDescFootnote(config.footnote || '')
    }
  }, [])

  const loadMaterial = useCallback((element: MaterialResponse) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const config = (element.config || {}) as Record<string, any>
    // #1537 (D123) — the saved analysis's list replaces whatever the panel chose; a saved
    // analysis stores ids only, so the panel then says the list has no values behind it (D124).
    setFilterChoice(null)
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      next.delete('element')  // remove any legacy alias before writing canonical key
      next.set('material', String(element.id))

      // Tab
      if (config.tab && config.tab !== 'descriptives') next.set('tab', config.tab)
      else next.delete('tab')

      // Source
      if (config.source && config.source !== 'all') next.set('source', config.source)
      else next.delete('source')

      // Code selections. #1758: not for a co-occurrence saved before it — that matrix drew every
      // code whatever was ticked, and the page's now follows the ticks (`savedCooccurrenceDrawsEveryCode`).
      if (config.code_ids?.length > 0 && !savedCooccurrenceDrawsEveryCode(config)) next.set('codes', config.code_ids.join(','))
      else next.delete('codes')

      if (config.code_mode && config.code_mode !== 'codes') next.set('codeMode', config.code_mode)
      else next.delete('codeMode')

      // Source selections
      if (config.conversation_ids?.length > 0) next.set('convs', config.conversation_ids.join(','))
      else next.delete('convs')

      if (config.text_column_ids?.length > 0) next.set('ccols', config.text_column_ids.join(','))
      else next.delete('ccols')

      if (config.document_ids?.length > 0) next.set('docs', config.document_ids.join(','))
      else next.delete('docs')

      if (config.observation_ids?.length > 0) next.set('obs', config.observation_ids.join(','))
      else next.delete('obs')

      // Filters
      if (config.exclude_facilitator === false) next.set('excl', '0')
      else next.delete('excl')

      if (config.participant_ids?.length > 0) next.set('pids', config.participant_ids.join(','))
      else next.delete('pids')

      if (config.coder_ids?.length > 0) next.set('coders', config.coder_ids.join(','))
      else next.delete('coders')

      // #1098 — every layer the saver writes, not only consensus: a material
      // saved on the Machine layer reopened on the Coders layer, a different
      // chart under the same name. `asLayerScope` is the one narrowing (#989).
      const savedLayer = asLayerScope(config.layer_scope)
      if (savedLayer !== 'human') next.set('layer', savedLayer)
      else next.delete('layer')

      // Descriptives
      if (config.chart_type && config.chart_type !== 'heatmap') next.set('chart', config.chart_type)
      else next.delete('chart')

      if (config.value_mode && config.value_mode !== 'count') next.set('val', config.value_mode)
      else next.delete('val')

      if (config.denominator_mode && config.denominator_mode !== 'total') next.set('denom', config.denominator_mode)
      else next.delete('denom')

      if (config.sort_order && config.sort_order !== 'import') next.set('sort', config.sort_order)
      else next.delete('sort')

      if (config.orientation && config.orientation !== 'sr') next.set('orient', config.orientation)
      else next.delete('orient')

      // Relationships
      if (config.rel_view && config.rel_view !== 'cooccurrence') next.set('relView', config.rel_view)
      else next.delete('relView')

      if (config.cooccurrence_level && config.cooccurrence_level !== 'segment') next.set('coLevel', config.cooccurrence_level)
      else next.delete('coLevel')

      // Show proportion
      if (config.show_proportion) next.set('showProp', '1')
      else next.delete('showProp')

      // Co-occurrence preset
      if (config.cooccurrence_preset && config.cooccurrence_preset !== 'green') next.set('coPreset', config.cooccurrence_preset)
      else next.delete('coPreset')

      // Comparison chart mode
      if (config.comparison_chart_mode && config.comparison_chart_mode !== 'table') next.set('compMode', config.comparison_chart_mode)
      else next.delete('compMode')
      if (config.timeline_table_mode === 'coder') next.set('timedMode', 'coder')
      else next.delete('timedMode')

      // Comparison palette
      if (config.comparison_palette && config.comparison_palette !== 'default') next.set('compPalette', config.comparison_palette)
      else next.delete('compPalette')
      if (toPatternMode(config.comparison_patterns) !== 'off') next.set('compPatterns', toPatternMode(config.comparison_patterns))
      else next.delete('compPatterns')

      // Show effect size
      if (config.show_effect_size === false) next.set('showEffect', '0')
      else next.delete('showEffect')

      // #1357 LIVE-07: through the one reader, so a saved column wins over a saved attribute.
      const savedGrouping = qualGroupingFrom(config.group_by, config.group_by_column_id)
      if (savedGrouping?.kind === 'attribute') next.set('groupBy', savedGrouping.subtype)
      else next.delete('groupBy')
      if (savedGrouping?.kind === 'column') next.set('groupCol', String(savedGrouping.columnId))
      else next.delete('groupCol')

      // Content
      if (config.content_mode && config.content_mode !== 'by-code') next.set('contentMode', config.content_mode)
      else next.delete('contentMode')

      if (config.content_code_id) next.set('contentCode', String(config.content_code_id))
      else next.delete('contentCode')

      if (config.content_source) next.set('contentSrc', config.content_source)
      else next.delete('contentSrc')

      // Custom order
      if (config.custom_order?.length > 0) next.set('customOrder', config.custom_order.join(','))
      else next.delete('customOrder')

      // Summary row / Row N
      if (config.show_summary_row === false) next.set('showSum', '0')
      else next.delete('showSum')

      if (config.show_row_n === false) next.set('showRowN', '0')
      else next.delete('showRowN')

      // Chart N
      if (config.show_chart_n) next.set('showChartN', '1')
      else next.delete('showChartN')

      return next
    }, { replace: true })

    restoreUnaddressed(element)
  }, [setSearchParams, restoreUnaddressed])

  return {
    // State
    tab,
    source,
    codeMode,
    selectedCodeIds,
    selectedConversationIds,
    selectedTextColumnIds,
    selectedDocumentIds,
    selectedObservationIds,
    excludeFacilitator,
    participantIds,
    filterChoice,
    coderIds,
    layerScope,
    chartType,
    valueMode,
    denominatorMode,
    sortOrder,
    orientation,
    relView,
    cooccurrenceLevel,
    showProportion,
    cooccurrencePreset,
    comparisonChartMode,
    timelineTableMode,
    comparisonPalette,
    comparisonPatterns,
    showEffectSize,
    showSummaryRow,
    showRowN,
    showChartN,
    descTitle,
    descSubtitle,
    descFootnote,
    relTitle,
    relSubtitle,
    relFootnote,
    grouping,
    contentMode,
    contentCodeId,
    contentSource,
    quoteGroupBy,
    quoteSort,
    quoteDensity,
    quoteLayout,
    qbHiddenCodeIds,
    qbHideUncoded,
    qbHiddenConversationIds,
    qbHiddenTextColumnIds,
    qbHiddenDocumentIds,
    qbHiddenObservationIds,
    formatting,
    customOrder,
    activeMaterialId,
    addressHoldsSettings,
    // Actions
    setTab,
    setSource,
    setCodeMode,
    setSelectedCodeIds,
    setSelectedConversationIds,
    setSelectedTextColumnIds,
    setSelectedDocumentIds,
    setSelectedObservationIds,
    setAllSourceIds,
    setExcludeFacilitator,
    chooseFilterValues,
    clearParticipantFilter,
    setCoderIds,
    setLayerScope,
    setChartType,
    setValueMode,
    setDenominatorMode,
    setSortOrder,
    setOrientation,
    setRelView,
    setCooccurrenceLevel,
    setShowProportion,
    setCooccurrencePreset,
    setComparisonChartMode,
    setTimelineTableMode,
    setComparisonPalette,
    setComparisonPatterns,
    setShowEffectSize,
    setShowSummaryRow,
    setShowRowN,
    setShowChartN,
    setDescTitle,
    setDescSubtitle,
    setDescFootnote,
    setRelTitle,
    setRelSubtitle,
    setRelFootnote,
    setGrouping,
    setContentMode,
    setContentCodeId,
    setContentSource,
    setQuoteGroupBy,
    setQuoteSort,
    setQuoteDensity,
    setQuoteLayout,
    setQbHiddenCodeIds,
    setQbHideUncoded,
    setQbHiddenConversationIds,
    setQbHiddenTextColumnIds,
    setQbHiddenDocumentIds,
    setQbHiddenObservationIds,
    clearQbFilters,
    setFormatting,
    onFormattingChange,
    setCustomOrder,
    viewCodeInContent,
    buildCurrentConfig,
    loadMaterial,
    restoreUnaddressed,
    setUrlParam,
  }
}
