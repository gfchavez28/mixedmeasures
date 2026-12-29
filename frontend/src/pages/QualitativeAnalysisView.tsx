import { useState, useMemo, useCallback, useEffect, useId, useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useParams, useNavigate } from 'react-router'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Panel, Group as PanelGroup, Separator as PanelResizeHandle, useDefaultLayout } from 'react-resizable-panels'
import { ANALYSIS_DEFAULT_LAYOUT, ANALYSIS_SIDEBAR_PANEL } from '@/lib/analysis-sidebar'
import {
  Download,
  ChevronDown,
  SwatchBook,
  BookOpen,
  Trash2,
  Pencil,
  Filter,
  Focus,
  Clock,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  codesApi,
  categoriesApi,
  codeAnalysisApi,
  conversationsApi,
  documentsApi,
  observationsApi,
  materialsApi,
  exportApi,
  excerptsApi,
  canvasApi,
  retryUnanswered,
  type CodeAnalysisFilterParams,
  type CooccurrenceMatrixResponse,
  type TextColumnInfo,
  type DocumentListItem,
  type SourceFrequenciesRequest,
  type DemographicComparisonRequest,
  type MaterialResponse,
  type QuotedExcerptsParams,
} from '@/lib/api'
import type { DataLabelPosition } from '@/lib/chart-data'
import { invalidateDerivedCounts } from '@/lib/coding-cache'
import {
  codeFrequenciesFileRequest, codedSegmentsFileRequest, comparisonSourceParams, comparisonSources,
  COMPARISON_NEEDS_COMPARE_BY, COOCCURRENCE_ONE_CODE_TICKED, activeTickedCount, cooccurrenceCodeIds, cooccurrenceFilterParams,
  cooccurrenceNeedsAnotherCode, saturationParams, SEGMENTS_FILE_ANSWERS_NOTE, SEGMENTS_FILE_NO_PASSAGE_REASON,
  sourceDataCsvParams, sourcesTheModeOffers, type QualComparisonCsvParams,
} from '@/lib/qual-comparison'
import { MODE_DISABLED_CLASS } from '@/lib/mode-disabled'
import {
  NO_PARTICIPANT_MATCHES_HINT, describeFilterValues, filterNotAppliedNote, noParticipantMatchesNotice,
  participantFilterFileScope, participantFilterState, resolveFilterValues,
} from '@/lib/participant-filter'
import { exportCodeFrequenciesCsv } from '@/lib/code-frequencies-export'
import { quotedExcerptsQueryKey } from '@/lib/quoted-excerpts-key'
import { isCoderVisible, onlyCoders, type CoderLens } from '@/lib/coder-color'
import { frequencyFileScope } from '@/components/qualitative-analysis/qual-summary-columns'
import { codedShareAxis } from '@/components/qualitative-analysis/qual-chart-data'
import type { QualTab, QualContentMode } from '@/lib/qual-analysis-types'
import { useQualitativeAnalysis } from '@/hooks/useQualitativeAnalysis'
import { useSavedChartInAddress } from '@/hooks/useSavedChartInAddress'
import { useGroupingVariables } from '@/hooks/useGroupingVariables'
import { qualGroupingName } from '@/components/qualitative-analysis/grouping-options'
import { byLabel } from '@/lib/material-auto-name'
import { noGroupsLine, qualBarGroupsSaid } from '@/lib/qual-chart-groups'
import { useTriedStorageKey } from '@/hooks/useGroupingsTried'
import { qualTriedFileParam, withQualGroupingsTried } from '@/lib/groupings-tried'
import { groupingCsvParams, groupingRequestFields, groupingToken } from '@/lib/qual-grouping'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import CodePicker from '@/components/qualitative-analysis/CodePicker'
import SourceSelector from '@/components/qualitative-analysis/SourceSelector'
import QualFilterBar from '@/components/qualitative-analysis/QualFilterBar'
import { RelationshipsSidebar, RelationshipsContent } from '@/components/qualitative-analysis/RelationshipsPanel'
import { QuoteBoardSidebar } from '@/components/qualitative-analysis/QuoteBoardPanel'
import { codesOnTheBoard } from '@/components/qualitative-analysis/quote-board-filters'
import { DescriptivesSidebar, DescriptivesContent } from '@/components/qualitative-analysis/DescriptivesPanel'
import BlindScopeNotice from '@/components/qualitative-analysis/BlindScopeNotice'
import ContentByCode from '@/components/qualitative-analysis/ContentByCode'
import ContentBySource from '@/components/qualitative-analysis/ContentBySource'
import QuoteBoardView from '@/components/qualitative-analysis/QuoteBoardView'
import FocusPill from '@/components/qualitative-analysis/FocusPill'
import SendToCanvasMenu from '@/components/canvas/SendToCanvasMenu'
import RenameMaterialDialog from '@/components/analysis/RenameMaterialDialog'
import { getCodeColor } from '@/lib/utils'
import { useProjectLayout } from '@/layouts/ProjectLayout'
import { useCoders, useMachineCoderIds } from '@/hooks/useCoders'
import { timedLayerFor, type TimedLens } from '@/lib/timed-analytics'
import { useAuth } from '@/lib/auth-context'
import CoderFilterPopover from '@/components/CoderFilterPopover'
import SegmentedControl from '@/components/ui/segmented-control'
import { useConsensusStatus } from '@/hooks/useConsensusStatus'
import { useEnsureMaterialCollection } from '@/hooks/useEnsureMaterialCollection'
import ReconciliationGrid from '@/components/qualitative-analysis/ReconciliationGrid'
import ReliabilityTab from '@/components/qualitative-analysis/ReliabilityTab'
import ModelComparisonTab from '@/components/qualitative-analysis/ModelComparisonTab'
import { useProjectCoderKinds } from '@/hooks/useCoderCoverage'
import { isReconciliationTabVisible, isIrrTabVisible, isModelComparisonTabVisible } from '@/lib/qual-analysis-types'
import {
  blindNoticeApplies, layerKnownUnavailable, layerNameSuffix, layerScopeLabel, offeredLayerScopes, rosterHasMachineCoders,
  withheldCoderScope, type LayerAnswers,
} from '@/lib/coding-layers'
import { SELECTED_SEGMENT, SELECTED_ROW } from '@/lib/selection'
import BlindModeToggle from '@/components/BlindModeToggle'
import { qualChartHasEnoughToFetch, extractQualComputeParams } from '@/components/canvas/inline-chart-params'
import { useBlindMode } from '@/hooks/useBlindMode'
import { useListLoad } from '@/hooks/useListLoad'
import { listStatus } from '@/lib/list-status'
import { LoadState } from '@/components/LoadStatus'


// ── Constants (hoisted out of component to avoid re-creation per render) ────

const QUAL_TABS: { id: QualTab; label: string }[] = [
  { id: 'content', label: 'Content' },
  { id: 'descriptives', label: 'Descriptives' },
  { id: 'relationships', label: 'Relationships' },
  { id: 'reconciliation', label: 'Reconciliation' },
  { id: 'irr', label: 'Reliability' },
  { id: 'models', label: 'Model comparison' },
  { id: 'quoteboard', label: 'Quote Board' },
]

const SOURCE_MODES = ['all', 'conversations', 'text'] as const

const CONTENT_MODES: QualContentMode[] = ['by-code', 'by-source']
const CONTENT_MODE_LABELS: Record<QualContentMode, string> = {
  'by-code': 'By Code', 'by-source': 'By Source',
}

const CHART_TYPE_LABELS: Record<string, string> = {
  heatmap: 'Heatmap', bar: 'Horizontal Bar', stacked_bar: 'Stacked Bar',
  summary: 'Summary Table', saturation: 'Saturation', timeline: 'Timeline',
}

// ── Main View ──────────────────────────────────────────────────────────────

export default function QualitativeAnalysisView() {
  const { projectId } = useParams<{ projectId: string }>()
  const navigate = useNavigate()
  const pid = Number(projectId)
  const queryClient = useQueryClient()

  const qa = useQualitativeAnalysis()
  // #1537/#1538 (D122–D125, 1.6.0) — what the participant filter IS, decided once for every
  // surface on this page: no filter · chosen values and the list they select · a list with no
  // values behind it (a link, a saved analysis) · values that match no one.
  const participantFilter = useMemo(
    () => participantFilterState(qa.filterChoice, pid, qa.participantIds),
    // Memoised on purpose: computed inline, the React Compiler skipped this component
    // (`preserve-manual-memoization` at `handleFocusCode`, measured 2026-11-06b).
    [qa.filterChoice, pid, qa.participantIds],
  )
  // D125 — values no participant holds together: no request carries the filter (the wire has
  // no form for "no one" — every reader takes a missing list as no filter), one notice says why.
  const nobodyMatches = participantFilter.kind === 'nobody'
  const { openCodebook, project } = useProjectLayout()
  // #961 — where focus lands when a Retry on the coding counts succeeds.
  const activeTabRef = useRef<HTMLButtonElement>(null)
  const { coders, coderMap, multiCoder, multiHumanCoder, selectableCoders, query: codersQuery } = useCoders()
  const { user } = useAuth()
  // #964: scopes key on `withholding` (fail-closed); the notices key on `blind`.
  // The page gate below also waits for the roster, and the page's own
  // coder-scoped queries wait for `blindSettled`, so nothing is fetched under a
  // scope that is about to change. ⚠️ Behind those two gates `blind` and
  // `withholding` agree wherever a scope is read (a mutant swapping them
  // survives); the scope reads `withholding` anyway so that no coder scope in the
  // app reads the claim, and removing a gate cannot turn this one fail-open.
  const { blind, withholding, settled: blindSettled, toggleReveal } = useBlindMode(pid)
  const self = user?.id ?? null
  // #1038 g — this project's coder kinds (coverage), read here because #1814's scope needs the
  // project's MODEL ids as well as the layer availability below.
  const projectKinds = useProjectCoderKinds(pid)
  // #1814 — whose coding a withholding page asks for, per LAYER: the viewer under people's
  // coding, this project's models under Machine (a model is not a colleague; the viewer's id
  // made the server narrow the machine layer to nothing). One rule for the server reads below
  // and the By Source lens; `lib/coding-layers.ts` says why for each layer. `null` only for an
  // unknown viewer.
  const withheldScope = useMemo(
    () => withheldCoderScope(qa.layerScope, self, projectKinds.machineIds),
    [qa.layerScope, self, projectKinds.machineIds],
  )
  // The blind notices ("only your own coding") are true on the people's layer alone (#1814).
  const blindNotice = blindNoticeApplies(blind, qa.layerScope)
  // …and a layer-scoped read waits until its scope is KNOWN: under Machine while withholding that
  // is once this project's coverage answers, or it would ask under the viewer's id (an empty
  // layer, drawn as "nothing coded") and then again under the models'. A FAILED coverage read
  // stops the wait (the review's find): the scope stays the viewer's — fail closed, an empty layer
  // — rather than the page reading "Counting…" forever with no Retry.
  const scopeSettled = blindSettled
    && (!withholding || qa.layerScope !== 'machine' || projectKinds.known || projectKinds.failed)
  // #1541 — the *By Source* chips while withholding: the viewer's OWN, an allow-list, as every
  // other surface on this page (DEC-G's self-only scope; *By Code* asks the server for
  // `coder_ids=[self]`). Not `useBlindMode().blindLens`: once the roster answers that is a hide
  // set of the ACTIVE roster's colleagues, and `useCoders` leaves archived coders out (#451/#503
  // keep their coding in the workbench GAUGES), so an archived colleague's chips showed here.
  // A missing self id fails closed: the allow-list is empty and hides every attributed coding.
  // #1758 (AL-17): otherwise the page's coder FILTER, as an allow-list — the chips are the only
  // thing the filter can act on here (no passage is chosen by it, unlike *By Code*, D102). Not
  // under Consensus, where the filter is hidden (a stale `coders` in the URL must not narrow).
  // #1814: while withholding, the LAYER's withheld scope — the project's models under Machine (the
  // payload carries the model's codings beside people's), the viewer's own otherwise. Consensus
  // too: this view reads the workbench payload, which has no consensus rows, so an unnarrowed
  // lens there would show colleagues' chips.
  const bySourceLens = useMemo<CoderLens | null>(
    () => (withholding
      ? onlyCoders(withheldScope != null ? [...withheldScope] : [])
      : (qa.layerScope !== 'consensus' && qa.coderIds.length > 0 ? onlyCoders(qa.coderIds) : null)),
    [withholding, withheldScope, qa.layerScope, qa.coderIds],
  )
  const [srAnnouncement, setSrAnnouncement] = useState('')

  // Track J · J1 item 4 — hook stores the INCLUDE list (empty = all); the popover
  // works in HIDE-set terms. Convert at this boundary.
  const coderInclude = qa.coderIds
  const coderIncludeCsv = coderInclude.length ? coderInclude.join(',') : undefined
  // Blind mode (DEC-G): analysis surfaces show self-only while blind (the coder filter
  // is forced to just-me + hidden, and the comparison tabs are gated off below).
  // Memoized so the [self] array keeps a stable ref (else downstream useMemo deps churn).
  // #1814: under the Machine layer the withheld scope is the project's models, not the viewer.
  const effectiveCoderInclude = useMemo<number[]>(
    () => (withholding && withheldScope != null ? [...withheldScope] : coderInclude),
    [withholding, withheldScope, coderInclude],
  )
  const effectiveCoderIncludeCsv = withholding && withheldScope != null
    ? withheldScope.join(',')
    : coderIncludeCsv
  // The demographic filters are about PARTICIPANTS, not a layer: while withholding they keep the
  // viewer's own scope (#1615 C2) whichever layer the page shows, so a layer switch refetches
  // nothing there.
  const viewerCoderIncludeCsv = withholding && self != null ? String(self) : coderIncludeCsv
  // Set form for the client-computed timeline chart (§8q DEC-6c-2) — the SAME
  // effective scope the backend-computed charts receive, null = no filter.
  const effectiveCoderIncludeSet = useMemo(
    () => (effectiveCoderInclude.length ? new Set(effectiveCoderInclude) : null),
    [effectiveCoderInclude],
  )
  // #1077 (b) — the timeline's whole lens: the LAYER and the machine coders it
  // keys on, beside that include set. With the include set alone the timeline
  // drew a model's marks under the Coders layer, where the backend charts beside
  // it leave them out. Under Consensus the chart is gated off (`consensusScope`),
  // so the human arm stands in there and is never drawn.
  const machineCoderIds = useMachineCoderIds()
  const timedLens = useMemo<TimedLens>(
    () => ({
      include: effectiveCoderIncludeSet,
      machineCoderIds,
      layer: timedLayerFor(qa.layerScope) ?? 'human',
    }),
    [effectiveCoderIncludeSet, machineCoderIds, qa.layerScope],
  )
  const hiddenCoders = useMemo(
    () => coderInclude.length
      ? new Set(coders.filter(c => !coderInclude.includes(c.id)).map(c => c.id))
      : new Set<number>(),
    [coders, coderInclude],
  )
  const handleCoderFilterChange = useCallback((hidden: Set<number>) => {
    qa.setCoderIds(hidden.size === 0 ? [] : coders.filter(c => !hidden.has(c.id)).map(c => c.id))
  }, [coders, qa])

  // Track J · J2-5 — consensus-layer status drives the layer selector.
  const consensusQuery = useConsensusStatus(pid)
  const consensusStatus = consensusQuery.data
  const consensusAvailable = !!consensusStatus?.exists
  // #989 — which layers this project can offer. `machine` appears only once a
  // machine coder is on the roster; the picker itself renders only when there is
  // more than one layer to choose between (`offeredLayers` below, which also keeps a saved
  // layer whose own list has not answered).
  // #1038 g — "a machine coder EXISTS" is asked of THIS project's coverage, not the
  // install-wide roster, which offered the Machine layer (and would have offered the
  // Model comparison tab) in every project once any project imported a model. Until
  // coverage answers, the roster's answer stands, so a saved `machine` layer is not
  // reset on the first frame by the effect below.
  const layerAvailability = useMemo(
    () => ({
      consensusAvailable,
      hasMachineCoders: projectKinds.known ? projectKinds.hasMachine : rosterHasMachineCoders(coders),
    }),
    [consensusAvailable, coders, projectKinds.known, projectKinds.hasMachine],
  )
  // If consensus stops existing (e.g. a coder was removed), fall back to the human
  // layer so the analysis never silently renders an empty consensus view.
  // ⚠️ Covers EVERY non-default layer, not just consensus (#989): a machine
  // coder can be archived out of the roster exactly as a consensus layer can
  // stop existing, and a saved `machine` scope would then render an empty view
  // with no control on screen to leave it — the picker hides itself once only
  // one layer is available.
  // 🔴 #1791 — decided only once the layer's own list has ANSWERED. Before, the
  // first frame read every non-default layer as unavailable, so a link or reload
  // onto Consensus opened on Coders and rewrote the URL. Machine waits for THIS
  // project's coverage, never the roster fallback above: that fallback is for
  // OFFERING the layer early, and the active roster leaves out an archived model
  // whose codings the project still holds.
  const layerAnswers = useMemo<LayerAnswers>(
    () => ({ consensus: consensusStatus !== undefined, machine: projectKinds.known }),
    [consensusStatus, projectKinds.known],
  )
  useEffect(() => {
    if (layerKnownUnavailable(qa.layerScope, layerAvailability, layerAnswers)) qa.setLayerScope('human')
  }, [layerAvailability, layerAnswers, qa.layerScope, qa.setLayerScope]) // eslint-disable-line react-hooks/exhaustive-deps
  // …and while it waits, the picker names the layer in force (#1791's review).
  const offeredLayers = useMemo(
    () => offeredLayerScopes(qa.layerScope, layerAvailability, layerAnswers),
    [qa.layerScope, layerAvailability, layerAnswers],
  )

  // Track J · J2-5 M-1 — the Reconciliation tab is gated on multi-coder + an existing
  // consensus layer. QUAL_TABS is a module const, so the visible set is derived here.
  const reconciliationVisible = isReconciliationTabVisible(multiHumanCoder, consensusAvailable, blind)
  const irrVisible = isIrrTabVisible(multiHumanCoder, blind)
  // #1030 — a model coded THIS project, and there is a person to compare it with.
  // Not gated on two people and not hidden while blind (the tab narrows to the viewer).
  const modelsVisible = isModelComparisonTabVisible(projectKinds.hasActiveMachine, selectableCoders.length > 0)
  const visibleTabs = useMemo(
    () => QUAL_TABS.filter(t =>
      (t.id !== 'reconciliation' || reconciliationVisible) &&
      (t.id !== 'irr' || irrVisible) &&
      (t.id !== 'models' || modelsVisible),
    ),
    [reconciliationVisible, irrVisible, modelsVisible],
  )
  // A deep link to the Model comparison on a project no model has coded bounces to
  // Content — but only once coverage has ANSWERED, or a legitimate link would be
  // kicked on the first frame (the irr/reconciliation bounce's settled rule).
  useEffect(() => {
    if (qa.tab === 'models' && projectKinds.known && coders.length > 0 && !modelsVisible) {
      qa.setTab('content')
    }
  }, [qa.tab, projectKinds.known, coders.length, modelsVisible]) // eslint-disable-line react-hooks/exhaustive-deps
  /**
   * The tabs that show no analysis SELECTION — the comparison tabs, which read
   * every coder and source on their own terms. The layer picker, the coder filter,
   * the CSV export and "Add to Materials" do not apply there, and the body takes
   * the full width (#442). ONE predicate, because it was five hand-written
   * `!== 'reconciliation' && !== 'irr'` tests and a third such tab (#1030) would
   * otherwise have to be remembered at each.
   */
  const selectionFreeTab = qa.tab === 'reconciliation' || qa.tab === 'irr' || qa.tab === 'models'
  // Reveal-requiring tabs (Reconciliation/IRR) bounce to Content when they go invisible,
  // gated so a legitimate deep link isn't kicked on the first unsettled frame
  // (reconciliation: consensus-status SETTLED; irr: coders roster loaded — coders.length>0,
  // always ≥1 once settled).
  //
  // #476 — EXCEPT when the tab went invisible because the active coder just SWITCHED while
  // you were revealed. A coder switch is about whose layer you edit, not a request to
  // re-blind, so carry the reveal to the new coder (logged as a session carry-over per
  // DEC-G) instead of bouncing. The per-coder blind default is preserved for every OTHER
  // entry into these tabs.
  const prevSelfRef = useRef(self)
  const wasRevealedRef = useRef(!blind)
  useEffect(() => {
    const switched = prevSelfRef.current !== self
    prevSelfRef.current = self
    const onReconcile = qa.tab === 'reconciliation' && consensusStatus !== undefined && !reconciliationVisible
    const onIrr = qa.tab === 'irr' && coders.length > 0 && !irrVisible
    if (onReconcile || onIrr) {
      // Carry only when the invisibility is a blind re-entry FROM the switch (for
      // reconciliation, consensus must still exist — revealing can't resurrect a missing
      // consensus layer, so bounce in that case).
      const carry = switched && wasRevealedRef.current && blind && multiCoder &&
        (qa.tab === 'irr' || consensusAvailable)
      if (carry) toggleReveal('coder-switch')
      else qa.setTab('content')
    }
    // Track reveal state for the NEXT switch — skip the switch frame so the carry check
    // above reads the PRE-switch value.
    if (!switched) wasRevealedRef.current = !blind
  }, [self, qa.tab, consensusStatus, coders.length, reconciliationVisible, irrVisible, blind, multiCoder, consensusAvailable, toggleReveal, qa.setTab]) // eslint-disable-line react-hooks/exhaustive-deps

  // Sidebar section independent collapse
  const [materialsOpen, setMaterialsOpen] = useState(false)
  const [renamingMaterial, setRenamingMaterial] = useState<MaterialResponse | null>(null)
  const [codesOpen, setCodesOpen] = useState(true)
  const [sourcesOpen, setSourcesOpen] = useState(false)
  // #1767: the Descriptives empty state's *Select all sources* lands here — its own
  // button unmounts once the selection renders, and the panel it opens is where the
  // selection now shows.
  const sourcesToggleRef = useRef<HTMLButtonElement>(null)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [exportsOpen, setExportsOpen] = useState(false)
  const [showBoardNotes, setShowBoardNotes] = useState(true)
  const [showBoardCodes, setShowBoardCodes] = useState(true)
  const [showBoardSpeaker, setShowBoardSpeaker] = useState(true)
  const [showBoardSource, setShowBoardSource] = useState(true)
  const [focusedCodeId, setFocusedCodeId] = useState<number | null>(null)

  // Resizable panel layout persistence
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: 'qual-analysis-panels',
    storage: localStorage,
  })

  // Track last-used analysis type for hub page
  useEffect(() => {
    localStorage.setItem(`mm-last-analysis-${pid}`, 'qualitative')
  }, [pid])

  // Backward compat: redirect ?contentMode=starred → ?tab=quoteboard
  useEffect(() => {
    if ((qa.contentMode as string) === 'starred') {
      qa.setTab('quoteboard')
      qa.setContentMode('by-code')
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-switch away from stacked bar when entering category mode (overlap breaks stacking)
  useEffect(() => {
    if (qa.codeMode === 'categories' && qa.chartType === 'stacked_bar') {
      qa.setChartType('heatmap')
    }
  }, [qa.codeMode]) // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * A custom order belongs to ONE axis identity, so switching codes↔categories
   * discards it (#675).
   *
   * ⚠️ Only on a CHANGE — clearing on mount would wipe the order a shared URL or
   * a saved material had just loaded, which is the one case this state exists
   * for. Filtering at read time cannot substitute: the two id spaces are
   * independent, so a stale code id is indistinguishable from a valid category
   * id and would silently reorder the axis rather than being ignored.
   */
  const prevCodeModeRef = useRef(qa.codeMode)
  useEffect(() => {
    if (prevCodeModeRef.current !== qa.codeMode) {
      prevCodeModeRef.current = qa.codeMode
      if (qa.customOrder.length > 0) qa.setCustomOrder([])
    }
  }, [qa.codeMode]) // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-coerce dataLabels when switching to stacked_bar (which only supports inside/none)
  useEffect(() => {
    if (qa.chartType === 'stacked_bar' && qa.formatting.dataLabels === 'outside') {
      qa.onFormattingChange({ dataLabels: 'none' as DataLabelPosition })
    }
  }, [qa.chartType]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Data queries ──────────────────────────────────────────────────────

  const codesQuery = useQuery({
    queryKey: ['codes', pid],
    queryFn: () => codesApi.list(pid),
    enabled: !!pid,
  })
  const codesData = codesQuery.data

  const { data: categoriesData } = useQuery({
    queryKey: ['categories', pid],
    queryFn: () => categoriesApi.list(pid, true),
    enabled: !!pid,
  })

  const conversationsQuery = useQuery({
    queryKey: ['conversations', pid],
    queryFn: () => conversationsApi.list(pid),
    enabled: !!pid,
  })
  const conversationsData = conversationsQuery.data

  /** #961 — the page's two empty states ("No conversations or coded text
   * yet" · "No codes created yet") are claims about these two lists, so they
   * wait for both to ANSWER — and a failure says the load failed instead of
   * offering to import conversations the project already has.
   * #964 — and for the coder roster: every tab below is coder-scoped, and
   * until the roster answers nobody knows whether blind mode is on. */
  const pageLoad = useListLoad(codesQuery, conversationsQuery, codersQuery)
  /** Rendered below the page gate, so `ready` whenever it is read; computed
   * rather than asserted, because the components that take it are not told. */
  const codesStatus = listStatus(codesQuery)

  const textColumnsQuery = useQuery({
    queryKey: ['qual-text-columns', pid],
    queryFn: () => codeAnalysisApi.textColumnsWithCoding(pid),
    enabled: !!pid,
  })
  const textColumnsData = textColumnsQuery.data

  const documentsQuery = useQuery({
    queryKey: ['documents', pid],
    queryFn: () => documentsApi.list(pid),
    enabled: !!pid,
  })
  const documentsData = documentsQuery.data

  const observationsQuery = useQuery({
    queryKey: ['observations', pid],
    queryFn: () => observationsApi.list(pid),
    enabled: !!pid,
  })
  const observationsData = observationsQuery.data
  /**
   * #961 — the Sources header counts four lists; before this it summed
   * whichever had arrived and read low until the last one did.
   *
   * #963 Tier 2 — and the same four decide whether *"No sources available"* is
   * true. The page gate above waits for codes, conversations and the coder
   * roster ONLY, so `textColumns`, `documents` and `observations` are still in
   * flight when the sidebar and the Content tab first render. A `ListLoad`
   * rather than a bare status, because both surfaces are large enough that a
   * failed load needs a way back that is not a page reload — and `sourcesStatus`
   * is DERIVED from it so the header count and the empty states cannot come to
   * disagree about what is known.
   */
  const sourcesLoad = useListLoad(conversationsQuery, textColumnsQuery, documentsQuery, observationsQuery)
  const sourcesStatus = sourcesLoad.status
  /**
   * #963 Tier 2 — the Timeline chart rests on the observations list ALONE, and
   * its empty copy is an INSTRUCTION ("pick one under Sources"), so reading an
   * unanswered list as "none selected" sends the researcher to redo a selection
   * they may already have made.
   */
  const observationsLoad = useListLoad(observationsQuery)

  // Palette queries
  const { data: collectionsData } = useQuery({
    queryKey: ['material-collections', pid],
    queryFn: () => materialsApi.list(pid),
    enabled: !!pid,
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
  })

  const materials = collectionDetail?.materials ?? []

  // A saved analysis the address names, arriving from a Canvas or loaded again (#2227).
  const chartIsHere = useSavedChartInAddress(
    qa.activeMaterialId, materials, qa.addressHoldsSettings ? qa.restoreUnaddressed : qa.loadMaterial)

  // Build filter params for existing endpoints
  const filterParams: CodeAnalysisFilterParams = useMemo(() => ({
    exclude_facilitator: qa.excludeFacilitator,
    conversation_ids: qa.selectedConversationIds.size > 0 ? Array.from(qa.selectedConversationIds).join(',') : undefined,
    participant_ids: qa.participantIds.length > 0 ? qa.participantIds.join(',') : undefined,
    text_column_ids: qa.selectedTextColumnIds.size > 0 ? Array.from(qa.selectedTextColumnIds).join(',') : undefined,
    document_ids: qa.selectedDocumentIds.size > 0 ? Array.from(qa.selectedDocumentIds).join(',') : undefined,
    observation_ids: qa.selectedObservationIds.size > 0 ? Array.from(qa.selectedObservationIds).join(',') : undefined,
    source: qa.source,
    level: qa.tab === 'relationships' ? qa.cooccurrenceLevel : undefined,
    coder_ids: effectiveCoderIncludeCsv,
    layer_scope: qa.layerScope,
  }), [qa.excludeFacilitator, qa.selectedConversationIds, qa.participantIds, qa.selectedTextColumnIds, qa.selectedDocumentIds, qa.selectedObservationIds, qa.source, qa.tab, qa.cooccurrenceLevel, effectiveCoderIncludeCsv, qa.layerScope])

  // #1527 D84 — the co-occurrence figure (and its CSV) counts EXACTLY the selection, by the
  // comparison's rule; `filterParams` above keep "absent = all" for `/frequencies` (#749).
  // #1758 (AL-4): and the codes ticked in the Lens (none ticked = every code).
  const cooccurrenceParams: CodeAnalysisFilterParams = useMemo(() => cooccurrenceFilterParams(
    { ...filterParams, code_ids: cooccurrenceCodeIds(qa.selectedCodeIds) },
    {
      conversations: qa.selectedConversationIds, textColumns: qa.selectedTextColumnIds,
      documents: qa.selectedDocumentIds, observations: qa.selectedObservationIds,
    },
  ), [filterParams, qa.selectedCodeIds, qa.selectedConversationIds, qa.selectedTextColumnIds, qa.selectedDocumentIds, qa.selectedObservationIds])

  // #1758 (AL-1, AL-2): the board reads the page's LAYER and its EFFECTIVE coder scope — a
  // quote's codes are the chosen layer's and coders' (#1531 D99's rule, which until #1758 applied
  // while blind only: the coder filter and the layer picker never reached the board). Every
  // quote stays (an excerpt has no author), so a quote nobody in scope coded sits under
  // *Uncoded excerpts*. Under Consensus a coder scope is moot (one synthetic coder), so none is
  // sent — the server drops one there too.
  // #1758 (review): a view offers coding — add, remove, create — only where the viewer's OWN coding
  // is in it. Under Consensus or Machine, or a coder filter that leaves the viewer out, an added
  // code would not show, and the board's add list could not see the viewer's own applications
  // (it offered a code they already hold; the server's no-op then toasted "Code applied").
  const boardShowsViewersCoding = qa.layerScope === 'human'
    && (effectiveCoderInclude.length === 0 || (self != null && effectiveCoderInclude.includes(self)))
  const quoteFilterParams = useMemo<QuotedExcerptsParams>(() => ({
    participant_ids: qa.participantIds.length > 0 ? qa.participantIds.join(',') : undefined,
    coder_ids: qa.layerScope === 'consensus' ? undefined : effectiveCoderIncludeCsv,
    layer_scope: qa.layerScope,
  }), [qa.participantIds, qa.layerScope, effectiveCoderIncludeCsv])

  // Lift quote query so sidebar can filter sources to only those with quotes. Server-scoped
  // by the blind state, so it waits for `settled` (#964); the key names the scope (#454).
  const { data: quoteData } = useQuery({
    queryKey: quotedExcerptsQueryKey(pid, quoteFilterParams),
    queryFn: () => excerptsApi.listQuoted(pid, quoteFilterParams),
    enabled: !!pid && qa.tab === 'quoteboard' && scopeSettled && !nobodyMatches,
  })

  const freqQuery = useQuery({
    queryKey: ['code-frequencies', pid, qa.excludeFacilitator, Array.from(qa.selectedConversationIds).join(','), qa.participantIds.join(','), qa.source, Array.from(qa.selectedTextColumnIds).join(','), Array.from(qa.selectedDocumentIds).join(','), Array.from(qa.selectedObservationIds).join(','), effectiveCoderIncludeCsv ?? '', qa.layerScope],
    queryFn: () => codeAnalysisApi.frequencies(pid, filterParams),
    enabled: !!pid && scopeSettled && !nobodyMatches,
    // #961 — a failed count now says so and offers Retry, so the client
    // default's silent second ask only doubles a wait the server already
    // answered (8.4 s filtered on a large survey; #956/#957's rule).
    retry: retryUnanswered,
  })
  // #1538 D125 — not the cached answer while no one matches (the sidebar's code counts read it):
  // the key is the unfiltered one, so the cache holds the whole project's counts.
  const freqData = nobodyMatches ? undefined : freqQuery.data
  /** #961 — `hasCoding` below is read off this count. Undefined used to mean
   * "no coding", so every tab said "No segments or text has been coded yet."
   * for as long as the count took (~5.7 s measured) — and again on every
   * filter, source or blind-mode change, because each one is a new key. */
  const freqLoad = useListLoad(freqQuery)

  // Source frequencies for Descriptives charts (heatmap, bar, stacked bar, summary)
  const sourceFreqRequest: SourceFrequenciesRequest = useMemo(() => ({
    code_ids: qa.selectedCodeIds.size > 0 ? Array.from(qa.selectedCodeIds) : [],
    conversation_ids: qa.selectedConversationIds.size > 0 ? Array.from(qa.selectedConversationIds) : [],
    text_column_ids: qa.selectedTextColumnIds.size > 0 ? Array.from(qa.selectedTextColumnIds) : [],
    document_ids: qa.selectedDocumentIds.size > 0 ? Array.from(qa.selectedDocumentIds) : [],
    observation_ids: qa.selectedObservationIds.size > 0 ? Array.from(qa.selectedObservationIds) : [],
    exclude_facilitator: qa.excludeFacilitator,
    participant_ids: qa.participantIds.length > 0 ? qa.participantIds : undefined,
    // The bar chart only; an attribute or a column (#1357 LIVE-07).
    ...(qa.chartType === 'bar' ? groupingRequestFields(qa.grouping) : {}),
    aggregation: qa.codeMode === 'categories' ? 'category' : undefined,
    coder_ids: effectiveCoderInclude.length ? effectiveCoderInclude : null,
    layer_scope: qa.layerScope,
    // #1615: while withholding, a grouping worked out from participant scores is refused.
    ...(withholding ? { ratings_follow_coder_ids: true } : {}),
  }), [qa.selectedCodeIds, qa.selectedConversationIds, qa.selectedTextColumnIds, qa.selectedDocumentIds, qa.selectedObservationIds, qa.excludeFacilitator, qa.participantIds, qa.chartType, qa.grouping, qa.codeMode, effectiveCoderInclude, qa.layerScope, withholding])

  const { data: sourceFreqData, isLoading: sourceFreqLoading } = useQuery({
    queryKey: ['qual-source-frequencies', pid,
      Array.from(qa.selectedCodeIds).sort().join(','),
      Array.from(qa.selectedConversationIds).sort().join(','),
      Array.from(qa.selectedTextColumnIds).sort().join(','),
      Array.from(qa.selectedDocumentIds).sort().join(','),
      Array.from(qa.selectedObservationIds).sort().join(','),
      qa.excludeFacilitator,
      qa.participantIds.join(','),
      qa.chartType === 'bar' ? groupingToken(qa.grouping) : null,
      qa.codeMode,
      effectiveCoderIncludeCsv ?? '',
      qa.layerScope,
      withholding,  // #1615: the same coder list asks a different question while blind
    ],
    queryFn: () => codeAnalysisApi.sourceFrequencies(pid, sourceFreqRequest),
    enabled: !!pid && scopeSettled && !nobodyMatches && qa.tab === 'descriptives' && qa.chartType !== 'saturation'
      && qa.selectedCodeIds.size > 0
      && (qa.selectedConversationIds.size > 0 || qa.selectedTextColumnIds.size > 0 || qa.selectedDocumentIds.size > 0 || qa.selectedObservationIds.size > 0),
  })

  // Saturation query. #1544: the request reads the selection through the one builder the
  // Canvas also uses, and IS the key — so the key moves with everything sent, the question
  // selection included (it decides whether an empty kind reads as none or as every source),
  // and the effective coder scope (#454) rides inside it.
  const saturationRequest = useMemo(() => saturationParams({
    exclude_facilitator: qa.excludeFacilitator,
    category_level: qa.codeMode === 'categories',
    coder_ids: effectiveCoderIncludeCsv,
    layer_scope: qa.layerScope,
  }, {
    conversations: qa.selectedConversationIds, textColumns: qa.selectedTextColumnIds,
    documents: qa.selectedDocumentIds, observations: qa.selectedObservationIds,
  }), [qa.excludeFacilitator, qa.codeMode, effectiveCoderIncludeCsv, qa.layerScope, qa.selectedConversationIds, qa.selectedTextColumnIds, qa.selectedDocumentIds, qa.selectedObservationIds])
  const { data: saturationData, isLoading: saturationLoading } = useQuery({
    queryKey: ['qual-saturation', pid, saturationRequest],
    queryFn: () => codeAnalysisApi.saturation(pid, saturationRequest),
    enabled: !!pid && scopeSettled && qa.tab === 'descriptives' && qa.chartType === 'saturation',
  })

  // Demographic filters for comparison group-by dropdown
  const demoFiltersQuery = useQuery({
    // #1615 (C2): the viewer's id ONLY while withholding — a subtype worked out from
    // participant scores is left out (and counted); the scope rides the key.
    queryKey: ['demographic-filters', pid, withholding ? (viewerCoderIncludeCsv ?? '') : 'every-coder'],
    queryFn: () => codeAnalysisApi.demographicFilters(pid, withholding ? viewerCoderIncludeCsv : undefined),
    enabled: !!pid && blindSettled,
  })
  const demoFiltersData = demoFiltersQuery.data

  const demoFilters = demoFiltersData?.filters ?? []
  // #1357 LIVE-07 — the columns *Compare By* and *Group by* offer beside the attributes above.
  const groupingVariables = useGroupingVariables(pid)
  // #1545 — what every file written under the filter says it is: the panel's own description of
  // the chosen values (none for a list from a link or a saved analysis, D124) and the count. The
  // client's files put it on their scope line (`frequencyFileScope`); the server's take the label
  // as `participant_filter_label` and count the ids themselves.
  const filterFileScope = useMemo(
    () => participantFilterFileScope(participantFilter, demoFiltersData?.filters ?? [], qa.participantIds),
    [participantFilter, demoFiltersData, qa.participantIds],
  )
  const participantFilterLabel = filterFileScope?.label ?? undefined

  // #1537 D123 — chosen values still define the filter when the people they select change (a
  // participant linked, the options refetched), so they are re-applied. An effect that writes
  // writes only when something is invalid (url-state.md §1): here, when the list the values select
  // now differs from the list they produced — compared with the CHOICE, never the URL, which
  // renders a transition later. No values held, no write.
  const { filterChoice, chooseFilterValues } = qa
  useEffect(() => {
    if (!filterChoice || filterChoice.projectId !== pid || !demoFiltersData) return
    const resolved = resolveFilterValues(filterChoice.values, demoFiltersData.filters)
    const ids = resolved.kind === 'ids' ? resolved.ids : []
    const produced = filterChoice.producedIds
    if (ids.length === produced.length && ids.every((id, i) => id === produced[i])) return
    chooseFilterValues(filterChoice.values, demoFiltersData.filters, pid)
  }, [demoFiltersData, filterChoice, chooseFilterValues, pid])

  // #1538 D125 — the notice's words, and every door the state blocks. A blocked door is
  // `aria-disabled`, described by the notice, and refuses its click (#754: the guard is the
  // load-bearing half). Its handler is never reached, so none of them guards again (#941).
  const nobodyNoticeId = useId()
  const nobodyNotice = participantFilter.kind === 'nobody'
    ? noParticipantMatchesNotice(describeFilterValues(participantFilter.values, demoFilters))
    : null
  const nobodyBlocked = nobodyNotice === null ? null : {
    'aria-disabled': true as const,
    'aria-describedby': nobodyNoticeId,
    title: nobodyNotice,
    onClick: (event: { preventDefault: () => void; stopPropagation: () => void }) => {
      event.preventDefault()
      event.stopPropagation()
    },
  }

  // Demographic comparison query
  const comparisonRequest: DemographicComparisonRequest | null = useMemo(() => {
    if (!qa.grouping) return null
    return {
      ...groupingRequestFields(qa.grouping),  // #1357 LIVE-07: an attribute or a column
      code_ids: qa.selectedCodeIds.size > 0 ? Array.from(qa.selectedCodeIds) : undefined,
      // #1297/#1298: the selection decides, through the one builder the CSV and the
      // Canvas also use.
      ...comparisonSources({
        conversations: qa.selectedConversationIds, textColumns: qa.selectedTextColumnIds,
        documents: qa.selectedDocumentIds, observations: qa.selectedObservationIds,
      }),
      exclude_facilitator: qa.excludeFacilitator,
      participant_ids: qa.participantIds.length > 0 ? qa.participantIds : undefined,
      coder_ids: effectiveCoderInclude.length ? effectiveCoderInclude : null,
      layer_scope: qa.layerScope,
      ...(withholding ? { ratings_follow_coder_ids: true } : {}),  // #1615
    }
  }, [qa.grouping, qa.selectedCodeIds, qa.selectedConversationIds, qa.selectedTextColumnIds, qa.selectedDocumentIds, qa.selectedObservationIds, qa.excludeFacilitator, qa.participantIds, effectiveCoderInclude, qa.layerScope, withholding])

  const { data: comparisonData, isLoading: comparisonLoading } = useQuery({
    queryKey: [
      'qual-demographic-comparison', pid,
      groupingToken(qa.grouping),
      Array.from(qa.selectedCodeIds).sort().join(','),
      Array.from(qa.selectedConversationIds).sort().join(','),
      Array.from(qa.selectedTextColumnIds).sort().join(','),
      Array.from(qa.selectedDocumentIds).sort().join(','),
      Array.from(qa.selectedObservationIds).sort().join(','),
      qa.excludeFacilitator,
      qa.participantIds.join(','),
      effectiveCoderIncludeCsv ?? '',
      qa.layerScope,
      withholding,  // #1615
    ],
    queryFn: () => codeAnalysisApi.demographicComparison(pid, comparisonRequest!),
    enabled: !!pid && scopeSettled && !nobodyMatches && qa.tab === 'relationships' && qa.relView === 'comparisons' && !!comparisonRequest,
  })

  // Co-occurrence N (reported by QualCooccurrence via onDataLoad callback)
  const [cooccurrenceN, setCooccurrenceN] = useState<number | null>(null)

  const codes = useMemo(() => codesData?.codes ?? [], [codesData?.codes])
  // Memoized like `codes` above: it feeds `axisEntities`, whose identity decides
  // whether the Chart Options list re-derives on every render.
  const categories = useMemo(() => categoriesData?.categories ?? [], [categoriesData?.categories])

  /**
   * What sits on the chart's CODE AXIS — #675.
   *
   * `aggregation: 'category'` makes the source-frequencies response return
   * CATEGORIES in its `codes` array, so the axis identity follows `codeMode`.
   * The Chart Options custom-order list is authored against this, because code
   * ids and category ids are independent sequences: ordering one by the other's
   * ids moves whichever rows happen to share a number.
   */
  const axisEntities = useMemo(
    () => (qa.codeMode === 'categories'
      ? categories.map(c => ({ id: c.id, name: c.name }))
      : codes.filter(c => c.is_active).map(c => ({ id: c.id, name: c.name }))),
    [qa.codeMode, codes, categories],
  )
  const conversations = useMemo(() => conversationsData?.conversations ?? [], [conversationsData?.conversations])
  const textColumns: TextColumnInfo[] = useMemo(() => textColumnsData ?? [], [textColumnsData])
  const documents: DocumentListItem[] = useMemo(() => documentsData ?? [], [documentsData])
  const observations = useMemo(() => observationsData ?? [], [observationsData])

  // #1767 (F-5): what the Sources panel lists under the mode, decided once — the panel
  // renders it and the Descriptives empty state's button selects exactly it.
  const offeredSources = useMemo(
    () => sourcesTheModeOffers(qa.source, { conversations, textColumns, documents, observations }),
    [qa.source, conversations, textColumns, documents, observations],
  )
  const offeredSourceCount = offeredSources.conversations.length + offeredSources.textColumns.length
    + offeredSources.documents.length + offeredSources.observations.length
  const { setAllSourceIds } = qa
  const selectAllOfferedSources = useCallback(() => {
    setAllSourceIds(
      new Set(offeredSources.conversations.map(c => c.id)),
      new Set(offeredSources.textColumns.map(c => c.column_id)),
      new Set(offeredSources.documents.map(d => d.id)),
      new Set(offeredSources.observations.map(o => o.id)),
    )
    setSourcesOpen(true)
    // Moved at the press, not after: the button goes when the URL write renders
    // (a transition, url-state.md §2), and the panel's toggle is always mounted.
    sourcesToggleRef.current?.focus()
  }, [setAllSourceIds, offeredSources])
  const selectAllSources = useMemo(
    () => (sourcesStatus === 'ready' && offeredSourceCount > 0
      ? { count: offeredSourceCount, select: selectAllOfferedSources }
      : null),
    [sourcesStatus, offeredSourceCount, selectAllOfferedSources],
  )

  // QB: filter sources to only those with quoted excerpts
  const qbConversations = useMemo(() => {
    if (!quoteData) return conversations
    const ids = new Set(quoteData.excerpts.filter(e => e.conversation_id).map(e => e.conversation_id!))
    return conversations.filter(c => ids.has(c.id))
  }, [conversations, quoteData])

  const qbTextColumns = useMemo(() => {
    if (!quoteData) return textColumns
    const ids = new Set(quoteData.excerpts.filter(e => e.column_id).map(e => e.column_id!))
    return textColumns.filter(c => ids.has(c.column_id))
  }, [textColumns, quoteData])

  const qbDocuments = useMemo(() => {
    if (!quoteData) return documents
    const ids = new Set(quoteData.excerpts.filter(e => e.document_id).map(e => e.document_id!))
    return documents.filter(d => ids.has(d.id))
  }, [documents, quoteData])

  const qbObservations = useMemo(() => {
    if (!quoteData) return observations
    const ids = new Set(quoteData.excerpts.filter(e => e.observation_id).map(e => e.observation_id!))
    return observations.filter(o => ids.has(o.id))
  }, [observations, quoteData])

  // #1758 (AL-26): the codes some quote on the board carries, by the Sources lists' rule above.
  const qbCodes = useMemo(
    () => codesOnTheBoard(codes, quoteData?.excerpts, qa.qbHiddenCodeIds),
    [codes, quoteData, qa.qbHiddenCodeIds],
  )

  // Content tab: filter codes and sources by Lens/Sources sidebar selections
  // On Content tab, empty selection = nothing shown (user must check items).
  // On other tabs, empty selection = show all (legacy behavior).
  const isContentTab = qa.tab === 'content'

  const contentCodes = useMemo(() => {
    if (qa.selectedCodeIds.size === 0) return isContentTab ? [] : codes
    return codes.filter(c => qa.selectedCodeIds.has(c.id))
  }, [codes, qa.selectedCodeIds, isContentTab])

  const contentConversations = useMemo(() => {
    if (qa.selectedConversationIds.size === 0) return isContentTab ? [] : conversations
    return conversations.filter(c => qa.selectedConversationIds.has(c.id))
  }, [conversations, qa.selectedConversationIds, isContentTab])

  const contentTextColumns = useMemo(() => {
    if (qa.selectedTextColumnIds.size === 0) return isContentTab ? [] : textColumns
    return textColumns.filter(c => qa.selectedTextColumnIds.has(c.column_id))
  }, [textColumns, qa.selectedTextColumnIds, isContentTab])

  const contentDocuments = useMemo(() => {
    if (qa.selectedDocumentIds.size === 0) return isContentTab ? [] : documents
    return documents.filter(d => qa.selectedDocumentIds.has(d.id))
  }, [documents, qa.selectedDocumentIds, isContentTab])

  const contentObservations = useMemo(() => {
    if (qa.selectedObservationIds.size === 0) return isContentTab ? [] : observations
    return observations.filter(o => qa.selectedObservationIds.has(o.id))
  }, [observations, qa.selectedObservationIds, isContentTab])

  // Timeline chart type (slab 6c): selected codes in sidebar order, empty
  // selection = all active — the toolbar's own count semantics.
  const timedCodes = useMemo(() => {
    const active = codes.filter(c => c.is_active)
    return qa.selectedCodeIds.size > 0 ? active.filter(c => qa.selectedCodeIds.has(c.id)) : active
  }, [codes, qa.selectedCodeIds])

  // eslint-disable-next-line react-hooks/preserve-manual-memoization -- freqData?.frequencies is intentionally more specific than freqData
  const contentFrequencies = useMemo(() => {
    if (!freqData?.frequencies) return undefined
    if (qa.selectedCodeIds.size === 0) return isContentTab ? [] : freqData.frequencies
    return freqData.frequencies.filter(f => qa.selectedCodeIds.has(f.code_id))
  }, [freqData?.frequencies, qa.selectedCodeIds, isContentTab])

  // Auto-clear drilled Content state when sidebar selection removes the active item
  useEffect(() => {
    if (qa.contentCodeId != null && qa.selectedCodeIds.size > 0 && !qa.selectedCodeIds.has(qa.contentCodeId)) {
      qa.setContentCodeId(null)
    }
  }, [qa.contentCodeId, qa.selectedCodeIds]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!qa.contentSource) return
    if (qa.contentSource.startsWith('c:')) {
      const id = Number(qa.contentSource.slice(2))
      if (qa.selectedConversationIds.size > 0 && !qa.selectedConversationIds.has(id)) {
        qa.setContentSource(null)
      }
    } else if (qa.contentSource.startsWith('cc:')) {
      const id = Number(qa.contentSource.slice(3))
      if (qa.selectedTextColumnIds.size > 0 && !qa.selectedTextColumnIds.has(id)) {
        qa.setContentSource(null)
      }
    } else if (qa.contentSource.startsWith('d:')) {
      const id = Number(qa.contentSource.slice(2))
      if (qa.selectedDocumentIds.size > 0 && !qa.selectedDocumentIds.has(id)) {
        qa.setContentSource(null)
      }
    } else if (qa.contentSource.startsWith('o:')) {
      const id = Number(qa.contentSource.slice(2))
      if (qa.selectedObservationIds.size > 0 && !qa.selectedObservationIds.has(id)) {
        qa.setContentSource(null)
      }
    }
  }, [qa.contentSource, qa.selectedConversationIds, qa.selectedTextColumnIds, qa.selectedDocumentIds, qa.selectedObservationIds]) // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-select all codes and sources when entering Content tab with empty selections.
  // Includes data arrays so auto-select fires when data arrives after tab switch.
  useEffect(() => {
    if (qa.tab !== 'content') return
    if (qa.selectedCodeIds.size === 0 && codes.length > 0) {
      qa.setSelectedCodeIds(new Set(codes.filter(c => c.is_active).map(c => c.id)))
    }
    if (qa.selectedConversationIds.size === 0 && conversations.length > 0) {
      qa.setSelectedConversationIds(new Set(conversations.map(c => c.id)))
    }
    if (qa.selectedTextColumnIds.size === 0 && textColumns.length > 0) {
      qa.setSelectedTextColumnIds(new Set(textColumns.map(c => c.column_id)))
    }
    if (qa.selectedDocumentIds.size === 0 && documents.length > 0) {
      qa.setSelectedDocumentIds(new Set(documents.map(d => d.id)))
    }
    if (qa.selectedObservationIds.size === 0 && observations.length > 0) {
      qa.setSelectedObservationIds(new Set(observations.map(o => o.id)))
    }
  }, [qa.tab, codes.length, conversations.length, textColumns.length, documents.length, observations.length]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Focus mode (Quote Board + Content tab) ─────────────────────────
  const focusedCode = useMemo(
    () => focusedCodeId != null ? codes.find(c => c.id === focusedCodeId) : undefined,
    [focusedCodeId, codes],
  )
  const focusedCodeColor = focusedCode ? getCodeColor(focusedCode) : '#6b7280'

  const handleFocusCode = useCallback((codeId: number) => {
    setFocusedCodeId(prev => {
      const next = prev === codeId ? null : codeId
      const codeName = codes.find(c => c.id === codeId)?.name
      if (next != null && codeName) {
        setSrAnnouncement(`Highlighting items with code: ${codeName}`)
      } else {
        setSrAnnouncement('Focus cleared, showing all items')
      }
      return next
    })
  }, [codes, setSrAnnouncement])

  // Auto-clear focus when leaving custom sort (Quote Board only)
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset local focus state when sort/tab changes
    if (qa.quoteSort !== 'custom' && qa.tab === 'quoteboard') setFocusedCodeId(null)
  }, [qa.quoteSort, qa.tab])

  // Auto-clear focus when switching tabs
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset local focus state on tab switch
    setFocusedCodeId(null)
  }, [qa.tab])

  // Escape key clears focus
  useEffect(() => {
    if (focusedCodeId == null) return
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setFocusedCodeId(null)
        setSrAnnouncement('Focus cleared, showing all items')
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [focusedCodeId, setSrAnnouncement])

  // ── Material mutations ────────────────────────────────────────────────

  const addToMaterialsMutation = useMutation({
    mutationFn: ({ collectionId, ...data }: { collectionId: number; material_type: string; config: Record<string, unknown>; auto_name: string; source_tab?: string }) =>
      materialsApi.createMaterial(pid, collectionId, data),
    onSuccess: (created) => {
      // Scope to the project (not a specific collectionId) so this still invalidates
      // the right detail query when the collection was lazily created this save (#469b).
      queryClient.invalidateQueries({ queryKey: ['material-collection-detail', pid] })
      queryClient.invalidateQueries({ queryKey: ['material-collections', pid] })
      chartIsHere(created.id)
      qa.setUrlParam('element', '')  // clear any legacy alias
      qa.setUrlParam('material', String(created.id))
      toast.success('Added to Materials')
    },
    onError: () => toast.error('Failed to save material'),
  })

  const deleteMaterialMutation = useMutation({
    mutationFn: (materialId: number) =>
      materialsApi.deleteMaterial(pid, defaultCollectionId!, materialId),
    onSuccess: (_, deletedId) => {
      queryClient.invalidateQueries({ queryKey: ['material-collection-detail', pid, defaultCollectionId] })
      queryClient.invalidateQueries({ queryKey: ['material-collections', pid] })
      if (qa.activeMaterialId === deletedId) {
        qa.setUrlParam('material', '')
        qa.setUrlParam('element', '')  // legacy alias
      }
    },
    onError: () => toast.error('Failed to delete material'),
  })

  const sendToCanvasMut = useMutation({
    mutationFn: ({ canvasId, el }: { canvasId: number; el: MaterialResponse }) =>
      canvasApi.addPendingItem(pid, canvasId, {
        item_type: 'material',
        source_id: el.id,
      }),
    onSuccess: (_data, vars) => {
      toast.success('Added to canvas')
      queryClient.invalidateQueries({ queryKey: ['canvas', pid, vars.canvasId] })
    },
  })

  const handleSendMaterialToCanvas = useCallback((el: MaterialResponse, canvasId: number) => {
    sendToCanvasMut.mutate({ canvasId, el })
  }, [sendToCanvasMut])

  const handleSendMaterialToNewCanvas = useCallback(async (el: MaterialResponse, canvasName: string) => {
    const canvas = await canvasApi.create(pid, canvasName)
    queryClient.invalidateQueries({ queryKey: ['canvases', pid] })
    sendToCanvasMut.mutate({ canvasId: canvas.id, el })
  }, [pid, queryClient, sendToCanvasMut])

  const sendExcerptToCanvasMut = useMutation({
    mutationFn: ({ canvasId, excerptId }: { canvasId: number; excerptId: number }) =>
      canvasApi.addPendingItem(pid, canvasId, {
        item_type: 'excerpt',
        source_id: excerptId,
      }),
    onSuccess: (_data, vars) => {
      toast.success('Excerpt added to canvas')
      queryClient.invalidateQueries({ queryKey: ['canvas', pid, vars.canvasId] })
    },
  })

  const handleSendExcerptToCanvas = useCallback((excerptId: number, canvasId: number) => {
    sendExcerptToCanvasMut.mutate({ canvasId, excerptId })
  }, [sendExcerptToCanvasMut])

  const handleSendExcerptToNewCanvas = useCallback(async (excerptId: number, canvasName: string) => {
    const canvas = await canvasApi.create(pid, canvasName)
    queryClient.invalidateQueries({ queryKey: ['canvases', pid] })
    sendExcerptToCanvasMut.mutate({ canvasId: canvas.id, excerptId })
  }, [pid, queryClient, sendExcerptToCanvasMut])

  // ── Derived values ────────────────────────────────────────────────────

  const groupingName = qualGroupingName(demoFilters, groupingVariables, qa.grouping)
  const generateAutoName = useCallback(() => {
    // #1990 — the layer rides the name (` · Machine layer`), or a figure of the model's coding
    // and its people's twin were both "5 codes" in the Materials drawer and on the Canvas.
    const layer = layerNameSuffix(qa.layerScope)
    // #1758 (review): the saturation curve counts every code, whatever is ticked (AL-3) — a
    // saved curve named after the ticked codes said otherwise.
    if (qa.tab === 'descriptives' && qa.chartType === 'saturation') return `All codes${layer}`
    // #2169 — what draws groups is named for them (`by Role`), or two groupings of the same codes
    // were saved under one name. The other charts keep the choice without drawing it.
    const drawsGroups = qa.tab === 'descriptives' ? qa.chartType === 'bar'
      : qa.tab === 'relationships' && qa.relView !== 'cooccurrence'
    const by = byLabel(drawsGroups ? groupingName : null)
    const selectedCount = qa.selectedCodeIds.size
    if (selectedCount === 0) return `All codes${by}${layer}`
    if (selectedCount === 1) {
      const codeId = Array.from(qa.selectedCodeIds)[0]
      const code = codes.find(c => c.id === codeId)
      return `${code?.name ?? 'Analysis'}${by}${layer}`
    }
    return `${selectedCount} codes${by}${layer}`
  }, [qa.tab, qa.chartType, qa.relView, groupingName, qa.selectedCodeIds, qa.layerScope, codes])

  const getMaterialType = useCallback(() => {
    if (qa.tab === 'descriptives') {
      const typeMap: Record<string, string> = { bar: 'qual_bar_chart' }
      return typeMap[qa.chartType] ?? `qual_${qa.chartType}`
    }
    if (qa.tab === 'relationships') {
      if (qa.relView === 'cooccurrence') return 'qual_cooccurrence'
      return qa.comparisonChartMode === 'bar' ? 'qual_comparison_bar' : 'qual_comparison_table'
    }
    return 'qual_content'
  }, [qa.tab, qa.chartType, qa.relView, qa.comparisonChartMode])

  const getSourceTab = useCallback(() => {
    if (qa.tab === 'relationships') return qa.relView === 'cooccurrence' ? 'qualitative_relationships' : 'qualitative_comparisons'
    return `qualitative_${qa.tab}`
  }, [qa.tab, qa.relView])

  /**
   * The config this save WOULD persist, built on every render so the button can
   * be gated on it.
   *
   * #683 — the EFFECTIVE (blind-forced) coder scope, not the raw filter: a
   * material saved while blind used to store `[]` = "no filter", so the canvas
   * embed replayed more than the researcher saw. This is exactly what
   * `handleDescriptivesExport` already does for the CSV (#499), ported.
   *
   * The concrete coder id is stored deliberately, NOT a "whoever is viewing"
   * role: a material is a FIGURE, and a figure that renders different numbers
   * per reader is not one. The blind-viewer case belongs to the render layer,
   * where `resolveTimelineCoderLens` already handles it for the one embed that
   * prints identity; every other kind renders aggregates.
   */
  const pendingMaterialConfig = useMemo(
    () => qa.buildCurrentConfig(effectiveCoderInclude),
    [qa.buildCurrentConfig, effectiveCoderInclude], // eslint-disable-line react-hooks/exhaustive-deps -- buildCurrentConfig is the stable identity that closes over the rest
  )

  /**
   * #684 — can this be saved at all?
   *
   * Runs the EMBED'S OWN predicate on the EXACT config about to be persisted,
   * rather than reconstructing "is there enough to draw" view-side. The two
   * cannot disagree because there is only one, and its per-kind branches are
   * already reasoned (saturation and co-occurrence need nothing; comparisons
   * need a grouping variable; the rest need codes AND a source) — a blanket
   * `hasQualSelection` would wrongly block co-occurrence.
   *
   * The canvas's own empty state for an under-specified figure ALREADY EXISTS
   * (`InlineChartRenderer` renders a per-kind notice), so this gate is the whole
   * of #684 — the entry's second arm was already built.
   */
  const canAddToMaterials = useMemo(
    () => qualChartHasEnoughToFetch(extractQualComputeParams(pendingMaterialConfig)),
    [pendingMaterialConfig],
  )

  const qualTriedKey = useTriedStorageKey(pid, 'qualitative-comparison')
  // qa.buildCurrentConfig is stable but compiler infers full qa object
  const handleAddToMaterials = useCallback(async () => {
    const collectionId = await ensureCollectionId()
    // #1607 session E (D416): a saved comparison keeps the groupings this visit tried, as of NOW.
    const config = withQualGroupingsTried(pendingMaterialConfig, qualTriedKey)
    addToMaterialsMutation.mutate({
      collectionId,
      material_type: getMaterialType(),
      config,
      auto_name: generateAutoName(),
      source_tab: getSourceTab(),
    })
    // The directive that sat here is gone with its reason: the callback no
    // longer reaches into `qa` at all — it consumes the memoized config above.
  }, [ensureCollectionId, pendingMaterialConfig, qualTriedKey, addToMaterialsMutation, getMaterialType, generateAutoName, getSourceTab])

  // #1528 D88: the Source Data CSV counts the selection exactly and honours *include
  // interviewer turns* — #1297's two rules, through `sourceDataCsvParams`.
  const handleDescriptivesExport = useCallback(() => {
    exportApi.sourceFrequenciesCsv(pid, sourceDataCsvParams(qa.selectedCodeIds, {
      conversations: qa.selectedConversationIds, textColumns: qa.selectedTextColumnIds,
      documents: qa.selectedDocumentIds, observations: qa.selectedObservationIds,
    }, {
      excludeFacilitator: qa.excludeFacilitator,
      participantIds: qa.participantIds,
      participantFilterLabel,
      // #499: the EFFECTIVE (blind-forced) coder/layer scope, so the CSV matches the screen.
      coderIdsCsv: effectiveCoderIncludeCsv,
      ratingsFollowCoderIds: withholding,  // #1615
      layerScope: qa.layerScope,
    }))
  }, [pid, qa.selectedCodeIds, qa.selectedConversationIds, qa.selectedTextColumnIds, qa.selectedDocumentIds, qa.selectedObservationIds, qa.excludeFacilitator, qa.participantIds, participantFilterLabel, effectiveCoderIncludeCsv, qa.layerScope, withholding])

  // #1535 (D111–D114): the Segments CSV holds exactly the passages the page selected — its
  // request and its door's state decided together by `codedSegmentsFileRequest`. It used to
  // take `filterParams` (shaped for `/frequencies`, #749), so one selected document exported
  // every coded passage in the project.
  const segmentsFile = useMemo(() => codedSegmentsFileRequest(qa.selectedCodeIds, {
    conversations: qa.selectedConversationIds, textColumns: qa.selectedTextColumnIds,
    documents: qa.selectedDocumentIds, observations: qa.selectedObservationIds,
  }, qa.source, {
    excludeFacilitator: qa.excludeFacilitator,
    participantIds: qa.participantIds,
    // #499 / #1530 D98: the EFFECTIVE (blind-forced) coder scope, as the page counts it.
    coderIdsCsv: effectiveCoderIncludeCsv,
  }), [qa.selectedCodeIds, qa.selectedConversationIds, qa.selectedTextColumnIds, qa.selectedDocumentIds, qa.selectedObservationIds, qa.source, qa.excludeFacilitator, qa.participantIds, effectiveCoderIncludeCsv])
  const segmentsNoteId = useId()
  // #1758 (review): one ticked code is no matrix — the figure waits for a second, and so do its
  // two doors (the Co-occurrence CSV, a 1×1 file; Add to Materials), each saying why.
  const cooccurrenceOneCode = cooccurrenceNeedsAnotherCode(activeTickedCount(qa.selectedCodeIds, codes))
  const cooccurrenceNoteId = useId()
  const comparisonNoteId = useId()
  const handleSegmentsExport = useCallback(() => {
    // D114: `aria-disabled` says it; this refusal is what it does (#754 — the guard is the
    // load-bearing half of an aria-disabled control).
    if (!segmentsFile.passages) return
    void exportApi.codedSegments(pid, segmentsFile.params)
  }, [pid, segmentsFile])

  // #1528 D87: the Frequencies CSV is the Descriptives summary table's rows — written in the
  // browser from the table's own read, under the selection (nothing selected → every code and
  // every source the sidebar's mode offers), in the table's Per Code / Per Category mode, with
  // the EFFECTIVE coder scope (#499, blind-forced) and a line saying so.
  const handleFrequenciesExport = useCallback(() => {
    const categoryMode = qa.codeMode === 'categories'
    const request = codeFrequenciesFileRequest(qa.selectedCodeIds, {
      conversations: qa.selectedConversationIds, textColumns: qa.selectedTextColumnIds,
      documents: qa.selectedDocumentIds, observations: qa.selectedObservationIds,
    }, qa.source, {
      exclude_facilitator: qa.excludeFacilitator,
      participant_ids: qa.participantIds.length > 0 ? qa.participantIds : undefined,
      aggregation: categoryMode ? 'category' : undefined,
      coder_ids: effectiveCoderInclude.length ? effectiveCoderInclude : null,
      layer_scope: qa.layerScope,
    })
    const coderNames = effectiveCoderInclude.map(id =>
      coderMap.get(id)?.username ?? (id === user?.id ? user.username : `coder ${id}`))
    void exportCodeFrequenciesCsv(pid, {
      request, categoryMode, projectName: project?.name,
      scope: frequencyFileScope(qa.layerScope, coderNames, filterFileScope),
    })
  }, [pid, project?.name, qa.codeMode, qa.selectedCodeIds, qa.selectedConversationIds, qa.selectedTextColumnIds, qa.selectedDocumentIds, qa.selectedObservationIds, qa.source, qa.excludeFacilitator, qa.participantIds, effectiveCoderInclude, qa.layerScope, coderMap, user, filterFileScope])

  const conversationSourceCount = useMemo(
    () => conversations.filter(c => qa.selectedConversationIds.size === 0 || qa.selectedConversationIds.has(c.id)).length,
    [conversations, qa.selectedConversationIds],
  )

  // N values for Chart N display
  const descriptivesN = sourceFreqData?.totals?.coded_segments ?? null
  // #1323: N in the result's unit (participants by default), never the passages.
  const comparisonN = useMemo(() => {
    if (!comparisonData?.group_totals) return null
    return Object.values(comparisonData.group_totals)
      .reduce((sum, g) => sum + g.n, 0)
  }, [comparisonData])

  // #1527 D83: the N is the count the matrix was taken over. It was the conversation total
  // plus the text total, which left every document passage and clip out.
  const handleCooccurrenceDataLoad = useCallback((data: CooccurrenceMatrixResponse) => {
    setCooccurrenceN(data.n_units)
  }, [])

  // #1337 — this page's readers (frequencies, the Content lists, the read-only source
  // panes) are in the helper's list now: the hand-list here named the conversation and
  // text panes and not the document or observation ones. The clip list stays here: it
  // is also the observation workbench's own (active) list, which the helper must not
  // refetch on every chord there.
  const handleCodeChange = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['codes', pid] })
    queryClient.invalidateQueries({ queryKey: ['observation-segments', pid] })
    invalidateDerivedCounts(queryClient, pid, { metrics: true })  // #450: cross-surface counts (Content tab codes text + segments)
  }, [queryClient, pid])

  const hasActiveQbFilters = qa.qbHiddenCodeIds.size > 0 || qa.qbHideUncoded || qa.qbHiddenConversationIds.size > 0 || qa.qbHiddenTextColumnIds.size > 0 || qa.qbHiddenDocumentIds.size > 0 || qa.qbHiddenObservationIds.size > 0
  const qbFilterCount = qa.qbHiddenCodeIds.size + qa.qbHiddenConversationIds.size + qa.qbHiddenTextColumnIds.size + qa.qbHiddenDocumentIds.size + qa.qbHiddenObservationIds.size + (qa.qbHideUncoded ? 1 : 0)

  // ── Tab navigation ────────────────────────────────────────────────────

  // qa.tab/qa.setTab are stable but compiler infers full qa object
  const handleTabKeyDown = useCallback((e: ReactKeyboardEvent<HTMLDivElement>) => {
    const idx = visibleTabs.findIndex(t => t.id === qa.tab)
    let next: typeof visibleTabs[number] | undefined
    switch (e.key) {
      case 'ArrowRight':
        next = visibleTabs[(idx + 1) % visibleTabs.length]
        break
      case 'ArrowLeft':
        next = visibleTabs[(idx - 1 + visibleTabs.length) % visibleTabs.length]
        break
      case 'Home':
        next = visibleTabs[0]
        break
      case 'End':
        next = visibleTabs[visibleTabs.length - 1]
        break
      default:
        return
    }
    e.preventDefault()
    qa.setTab(next.id)
    setSrAnnouncement(`${next.label} tab selected`)
    const target = (e.currentTarget as HTMLDivElement).querySelector(`[data-tab="${next.id}"]`) as HTMLButtonElement | null
    target?.focus()
    // #1030 — the bar scrolls sideways once seven tabs meet 640px, and Chrome's
    // focus scroll does NOT move a tab that is already partly in view (measured:
    // End focused "Quote Board" at 614–715px of a 640px bar, scrollLeft 0). Ask for
    // it; optional-called because jsdom implements no `scrollIntoView`.
    target?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [qa.tab, qa.setTab, visibleTabs]) // eslint-disable-line react-hooks/exhaustive-deps -- qa destructured access; individual properties listed
  // …and a tab chosen any other way (a deep link, a bounce) is brought into view too.
  // ⚠️ Keyed on the page gate as well: the bar is not rendered until the page's
  // lists answer, so on a deep link the ref is still null when `qa.tab` is first set
  // (measured: `?tab=quoteboard` at 640px left the tab at 614–715px, off the bar).
  useEffect(() => {
    activeTabRef.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [qa.tab, pageLoad.status, visibleTabs])
  // #2272 (b) — a code opened from a table is shown on another tab, and the pressed button goes with its
  // table (#955 b): the keyboard goes on to that tab. Only after a press that held it, so a tab chosen by a
  // link or a bounce takes no focus on arrival, and only while it is lost: a mouse on a row leaves it alone.
  const pressHeldFocusRef = useRef(false)
  useEffect(() => {
    if (pressHeldFocusRef.current && document.activeElement === document.body) activeTabRef.current?.focus()
    pressHeldFocusRef.current = false
  }, [qa.tab])

  // Source mode keyboard nav (for sidebar segmented control)
  // qa.source/qa.setSource are stable but compiler infers full qa object
  const handleSourceKeyDown = useCallback((e: ReactKeyboardEvent<HTMLDivElement>) => {
    const idx = SOURCE_MODES.indexOf(qa.source)
    let next: typeof SOURCE_MODES[number] | undefined
    switch (e.key) {
      case 'ArrowRight':
        next = SOURCE_MODES[(idx + 1) % SOURCE_MODES.length]
        break
      case 'ArrowLeft':
        next = SOURCE_MODES[(idx - 1 + SOURCE_MODES.length) % SOURCE_MODES.length]
        break
      case 'Home':
        next = SOURCE_MODES[0]
        break
      case 'End':
        next = SOURCE_MODES[SOURCE_MODES.length - 1]
        break
      default:
        return
    }
    e.preventDefault()
    qa.setSource(next)
    setSrAnnouncement(`Showing ${next === 'all' ? 'all sources' : next}`)
    const target = (e.currentTarget as HTMLDivElement).querySelector(`[data-source="${next}"]`) as HTMLButtonElement | null
    target?.focus()
  }, [qa.source, qa.setSource]) // eslint-disable-line react-hooks/exhaustive-deps -- qa destructured access; individual properties listed


  const handleComparisonExport = useCallback(() => {
    if (!qa.grouping) return
    const params: QualComparisonCsvParams = groupingCsvParams(qa.grouping)  // #1357 LIVE-07
    if (qa.selectedCodeIds.size > 0) params.code_ids = Array.from(qa.selectedCodeIds).join(',')
    Object.assign(params, comparisonSourceParams(comparisonSources({
      conversations: qa.selectedConversationIds, textColumns: qa.selectedTextColumnIds,
      documents: qa.selectedDocumentIds, observations: qa.selectedObservationIds,
    })))
    // Always sent: the endpoint's default is `true`, so omitting it when the
    // researcher INCLUDED facilitator turns exported different numbers (#1323's review).
    params.exclude_facilitator = String(qa.excludeFacilitator)
    if (qa.participantIds.length > 0) {
      params.participant_ids = qa.participantIds.join(',')
      // #1545: the file names the chosen values on its scope line.
      if (participantFilterLabel) params.participant_filter_label = participantFilterLabel
    }
    // #499: carry the EFFECTIVE (blind-forced) coder/layer scope so the CSV
    // matches the on-screen numbers.
    if (effectiveCoderIncludeCsv) params.coder_ids = effectiveCoderIncludeCsv
    if (qa.layerScope) params.layer_scope = qa.layerScope
    if (withholding) params.ratings_follow_coder_ids = 'true'  // #1615
    // #1607 E-2: the visit's groupings as they stand now, read at the click (as its saver does).
    const tried = qualTriedFileParam(qualTriedKey, qa.grouping)
    if (tried) params.groupings_tried = tried
    exportApi.demographicComparisonCsv(pid, params)
  }, [pid, qa.grouping, qa.selectedCodeIds, qa.selectedConversationIds, qa.selectedTextColumnIds, qa.selectedDocumentIds, qa.selectedObservationIds, qa.excludeFacilitator, qa.participantIds, effectiveCoderIncludeCsv, qa.layerScope, participantFilterLabel, withholding, qualTriedKey])

  // Content mode keyboard nav
  // qa.contentMode/qa.setContentMode are stable but compiler infers full qa object
  const handleContentModeKeyDown = useCallback((e: ReactKeyboardEvent<HTMLDivElement>) => {
    const idx = CONTENT_MODES.indexOf(qa.contentMode)
    let next: QualContentMode | undefined
    switch (e.key) {
      case 'ArrowRight':
        next = CONTENT_MODES[(idx + 1) % CONTENT_MODES.length]
        break
      case 'ArrowLeft':
        next = CONTENT_MODES[(idx - 1 + CONTENT_MODES.length) % CONTENT_MODES.length]
        break
      case 'Home':
        next = CONTENT_MODES[0]
        break
      case 'End':
        next = CONTENT_MODES[CONTENT_MODES.length - 1]
        break
      default:
        return
    }
    e.preventDefault()
    qa.setContentMode(next)
    setSrAnnouncement(`${CONTENT_MODE_LABELS[next]} selected`)
    const target = (e.currentTarget as HTMLDivElement).querySelector(`[data-contentmode="${next}"]`) as HTMLElement | null
    target?.focus()
  }, [qa.contentMode, qa.setContentMode]) // eslint-disable-line react-hooks/exhaustive-deps -- qa destructured access; individual properties listed

  // #2169 — grouped bars with nothing in a group: the page's mounted region says why there is no chart.
  const noBars = qualBarGroupsSaid(
    sourceFreqData, qa.tab === 'descriptives' && qa.chartType === 'bar' && qa.grouping != null).unavailable
  // Screen reader announcements for chart type / value mode / orientation changes
  // qa.setChartType is stable but compiler infers full qa object
  const handleChartTypeChange = useCallback((type: typeof qa.chartType) => {
    qa.setChartType(type)
    setSrAnnouncement(`Chart type changed to ${CHART_TYPE_LABELS[type] || type}`)
  }, [qa.setChartType]) // eslint-disable-line react-hooks/exhaustive-deps -- qa destructured access
  // qa.setValueMode is stable but compiler infers full qa object
  const handleValueModeChange = useCallback((mode: typeof qa.valueMode) => {
    qa.setValueMode(mode)
    const labels: Record<string, string> = { count: 'Count', segment_proportion: 'Proportion', text_coverage: 'Word Coverage' }
    setSrAnnouncement(`Value mode changed to ${labels[mode] || mode}`)
  }, [qa.setValueMode]) // eslint-disable-line react-hooks/exhaustive-deps -- qa destructured access
  // qa.setOrientation is stable but compiler infers full qa object
  const handleOrientationChange = useCallback((orient: typeof qa.orientation) => {
    qa.setOrientation(orient)
    setSrAnnouncement(`Orientation changed to ${orient === 'sources-rows' ? 'sources as rows' : 'codes as rows'}`)
  }, [qa.setOrientation]) // eslint-disable-line react-hooks/exhaustive-deps -- qa destructured access

  // qa.setContentCodeId is stable but compiler infers full qa object
  const handleContentCodeSelect = useCallback((codeId: number) => {
    if (codeId === 0) {
      qa.setContentCodeId(null)
    } else {
      qa.setContentCodeId(codeId)
    }
  }, [qa.setContentCodeId]) // eslint-disable-line react-hooks/exhaustive-deps -- qa destructured access

  // ── Loading state ─────────────────────────────────────────────────────
  // #961 — `isLoading` alone let a FAILED codes or conversations request fall
  // through to the empty states below, which then told the researcher to
  // import conversations the project already has.

  if (pageLoad.status !== 'ready') {
    return (
      <div className="h-full p-4">
        <LoadState
          load={pageLoad}
          loadingLabel="Loading codes, sources and coders…"
          failedTitle="This project’s codes, sources or coders could not be loaded."
        />
      </div>
    )
  }

  // ── Empty states ──────────────────────────────────────────────────────

  const hasActiveCode = codes.some(c => c.is_active)
  if (conversations.length === 0 && !hasActiveCode) {
    return (
      <div className="h-full">
        <div className="max-w-md mx-auto mt-24 text-center">
          <p className="text-mm-text-muted">No conversations or coded text yet.</p>
          <Button className="mt-4" onClick={() => navigate(`/projects/${pid}/conversations/import`)}>
            Import Conversations
          </Button>
        </div>
      </div>
    )
  }

  if (!hasActiveCode) {
    return (
      <div className="h-full">
        <div className="max-w-md mx-auto mt-24 text-center">
          <p className="text-mm-text-muted">No codes created yet. Start coding conversations or text to see analysis.</p>
        </div>
      </div>
    )
  }

  const hasCoding = freqData && (freqData.total_coded_segments > 0 || freqData.total_coded_texts > 0)
  const hasCodeSelection = qa.selectedCodeIds.size > 0
  // #626: observations are the FOURTH source kind (slab 4c) — omitting them here
  // made an observation-only project read "No sources selected" on every
  // Descriptives chart while the backend had data to give.
  const hasSourceSelection = qa.selectedConversationIds.size > 0 || qa.selectedTextColumnIds.size > 0 || qa.selectedDocumentIds.size > 0 || qa.selectedObservationIds.size > 0
  const hasQualSelection = hasCodeSelection && hasSourceSelection
  // #1615 D287: the subtypes the server left out while blind (each holds a variable worked out
  // from participant scores). A project whose every subtype is withheld still shows *Filters*,
  // so its line can say so.
  const withheldRatingFilters = demoFiltersData?.withheld_rating_filters ?? 0
  const hasDemographicFilters = demoFilters.length > 0 || withheldRatingFilters > 0

  // Determine content code ID (from hook or from palette)

  // ── Render ────────────────────────────────────────────────────────────

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Toolbar */}
      <div className="bg-mm-surface border-b px-4 py-3 flex items-center gap-3 flex-shrink-0">
        <h1 className="text-lg font-semibold">
          {qa.activeMaterialId
            ? (materials.find(e => e.id === qa.activeMaterialId)?.custom_name
              || materials.find(e => e.id === qa.activeMaterialId)?.auto_name
              || 'Qualitative Analysis')
            : 'Qualitative Analysis'
          }
        </h1>
        <div className="flex-1" />
        {/* Coding-layer selector (Track J · J2-5) — offered only when a consensus
            layer exists for this project (DEC-A); it also surfaces which layer is active. */}
        {offeredLayers.length > 1 && !selectionFreeTab && (
          <div className="flex items-center gap-2">
            <SegmentedControl
              options={offeredLayers.map(value => ({
                value,
                label: layerScopeLabel(value),
              }))}
              value={qa.layerScope}
              onChange={qa.setLayerScope}
              ariaLabel="Coding layer"
              idPrefix="layer"
            />
            {/* #1791's review — a saved Consensus layer is kept while its status cannot be
                read; say so, or the page reads as if the layer were confirmed. */}
            {qa.layerScope === 'consensus' && consensusQuery.isError && consensusStatus === undefined && (
              <span className="text-xs text-mm-text-muted" data-testid="consensus-status-failed">
                Could not check the consensus layer
              </span>
            )}
            {qa.layerScope === 'consensus' && (consensusStatus?.stale_count ?? 0) > 0 && (
              <span
                className="inline-flex items-center gap-1 text-xs text-mm-text-muted"
                title="Recent coding changed; the consensus layer is recomputing in the background."
              >
                <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                Consensus may be out of date
              </span>
            )}
          </div>
        )}
        {/* Per-coder visibility filter (Track J · J1) — moot on the single consensus layer (UX-2)
            and on Reconciliation (which shows every coder + consensus side-by-side). */}
        {multiCoder && !blind && qa.layerScope !== 'consensus' && !selectionFreeTab && (
          <CoderFilterPopover
            coders={coders}
            activeCoderId={user?.id ?? null}
            hidden={hiddenCoders}
            onChange={handleCoderFilterChange}
          />
        )}
        {/* Blind-mode toggle (DEC-G): while blind, analysis shows self-only + the
            comparison tabs are hidden; revealing here un-blinds everywhere + logs. */}
        {multiHumanCoder && <BlindModeToggle blind={blind} onToggle={toggleReveal} surface="analysis" />}
        <Button variant="ghost" size="sm" className="text-mm-text-muted" onClick={openCodebook}>
          <BookOpen className="w-4 h-4 mr-1" />
          Codebook
        </Button>
        {/* #1758 (AL-16): named for the file it writes — the Frequencies CSV on every tab, as
            *Exports › Frequencies CSV* — not *Export CSV*, which read as the figure on screen
            (a co-occurrence matrix, a comparison beside its own button). */}
        {qa.tab !== 'quoteboard' && !selectionFreeTab && (
          <Button
            variant="outline" size="sm" onClick={handleFrequenciesExport} title="Export code frequencies as CSV"
            className={nobodyBlocked ? MODE_DISABLED_CLASS : undefined}
            {...nobodyBlocked}
          >
            <Download className="w-3 h-3 mr-1" /> Frequencies CSV
          </Button>
        )}
        {qa.tab !== 'content' && qa.tab !== 'quoteboard' && !selectionFreeTab && (
          <Button
            size="sm"
            onClick={handleAddToMaterials}
            // #1538 D125: blocked by the filter — a saved analysis cannot carry "no one" (it
            // would store no list, the value every unfiltered analysis stores).
            disabled={!nobodyBlocked && (addToMaterialsMutation.isPending || !canAddToMaterials)}
            title={canAddToMaterials ? undefined
              : qa.tab === 'relationships' && qa.relView === 'cooccurrence' && cooccurrenceOneCode
                ? COOCCURRENCE_ONE_CODE_TICKED  // #1758 (review): not "select codes" — one is selected
                : 'Select codes and a source first — there is nothing to draw yet'}
            className={nobodyBlocked ? MODE_DISABLED_CLASS : undefined}
            {...nobodyBlocked}
          >
            <SwatchBook className="w-3 h-3 mr-1" />
            Add to Materials
          </Button>
        )}
      </div>

      {/* Tab bar. ⚠️ #1030 — a SIXTH and seventh tab (Model comparison beside
          Reconciliation and Reliability) no longer fit 640px: measured, the labels
          wrapped onto two lines and the bar grew 38 → 58px out of a 360px height
          budget, and seven tabs would overflow the page. So a label never wraps and
          the BAR scrolls sideways within itself — never the page (#717/#718). A tab
          reached by the arrow keys is focused, and focus scrolls it into view.
          Below `md` the gutters tighten (bar px-6 → px-4, tab px-4 → px-2.5), which
          is what lets SIX tabs fit 640px with no scrolling at all (measured: 710 →
          ~622px against 625 available); only the seventh needs the scroll, and its
          scrollbar is thin. `overflow-y-hidden` because `overflow-x-auto` alone makes
          the y axis `auto`, and the active tab's `-mb-px` underline would then earn a
          1px scrollbar. ⚠️ `md`, not `sm`: `sm` is 640px, so it applies AT the
          minimum window and tightens nothing there. */}
      <div
        className="bg-mm-surface border-b px-4 md:px-6 flex items-end gap-0 flex-shrink-0 overflow-x-auto overflow-y-hidden [scrollbar-width:thin]"
        role="tablist"
        aria-label="Analysis view"
        onKeyDown={handleTabKeyDown}
      >
        {visibleTabs.map(t => {
          const isActive = qa.tab === t.id
          return (
            <button
              key={t.id}
              ref={isActive ? activeTabRef : undefined}
              id={`tab-${t.id}`}
              role="tab"
              data-tab={t.id}
              aria-selected={isActive}
              aria-controls="qual-tabpanel"
              tabIndex={isActive ? 0 : -1}
              className={`px-2.5 md:px-4 py-2 text-sm font-medium border-b-2 transition-colors -mb-px whitespace-nowrap flex-none ${
                isActive
                  ? 'border-mm-blue text-mm-text'
                  : 'border-transparent text-mm-text-muted hover:text-mm-text-secondary hover:border-mm-border-subtle'
              }`}
              onClick={() => { qa.setTab(t.id); setSrAnnouncement(`${t.label} tab selected`) }}
            >
              {t.label}
            </button>
          )
        })}
      </div>

      {/* Screen reader announcements */}
      <div aria-live="polite" className="sr-only">{noBars ? noGroupsLine(noBars) : srAnnouncement}</div>

      {/* Body — Reconciliation/Reliability hide every sidebar section, so bypass the
          PanelGroup entirely on those tabs and use the full width instead of reserving
          an empty ~22% gutter (#442). Bypassing (vs conditionally dropping the sidebar
          Panel) keeps react-resizable-panels' persisted layout intact for the other tabs. */}
      {selectionFreeTab ? (
        <div className="flex-1 flex flex-col min-h-0">
          {/* #1995: each of this page's three scrollers is `relative`, so an absolutely positioned
              `sr-only` caption or status inside stays in its pane instead of lengthening the
              DOCUMENT (+38 px at 640×360 on the Content tab, measured by the 12-13 audit). */}
          <div className="relative flex-1 overflow-y-auto p-4" role="tabpanel" id="qual-tabpanel" aria-labelledby={`tab-${qa.tab}`}>
            {qa.tab === 'reconciliation' ? (
              <ReconciliationGrid
                projectId={pid}
                codes={codes}
                codesStatus={codesStatus}
                currentUserId={user?.id ?? null}
                staleCount={consensusStatus?.stale_count ?? 0}
                setSrAnnouncement={setSrAnnouncement}
                landingRef={activeTabRef}
              />
            ) : qa.tab === 'irr' ? (
              <ReliabilityTab projectId={pid} codes={codes} />
            ) : (
              <ModelComparisonTab
                projectId={pid}
                selfId={self}
                withholding={withholding}
                blind={blind}
                onReveal={toggleReveal}
              />
            )}
          </div>
        </div>
      ) : (
      <PanelGroup
        orientation="horizontal"
        defaultLayout={defaultLayout ?? ANALYSIS_DEFAULT_LAYOUT}
        onLayoutChanged={onLayoutChanged}
        className="flex-1"
      >
        {/* Sidebar */}
        <Panel id="sidebar" {...ANALYSIS_SIDEBAR_PANEL}>
          <div className="relative h-full bg-mm-surface border-r flex flex-col overflow-y-auto">
            {/* Section 1: Palette (hidden on Quote Board) */}
            {qa.tab !== 'quoteboard' && <div className={`border-b shrink-0 ${materialsOpen ? 'max-h-[200px]' : ''}`}>
              <button
                className={`w-full flex items-center gap-1.5 px-3 py-2 bg-mm-bg hover:bg-mm-surface-hover border-b text-sm font-medium transition-colors shrink-0 ${materialsOpen ? 'text-mm-blue-text' : 'text-mm-text'}`}
                onClick={() => setMaterialsOpen(prev => !prev)}
                aria-expanded={materialsOpen}
              >
                <ChevronDown className={`w-4 h-4 text-mm-text-muted transition-transform ${!materialsOpen ? '-rotate-90' : ''}`} aria-hidden="true" />
                <SwatchBook className="w-4 h-4 text-mm-text-muted" />
                Materials
                <span className="text-xs text-mm-text-faint ml-auto">{materials.length}</span>
              </button>
              {materialsOpen && (
                <div className="p-2">
                  {materials.length === 0 ? (
                    <div className="text-xs text-mm-text-faint py-1 px-1">
                      Use &ldquo;Add to Materials&rdquo; to save configurations
                    </div>
                  ) : (
                    <div className="space-y-0.5 max-h-[140px] overflow-y-auto">
                      {materials.map(el => (
                        <ContextMenu key={el.id}>
                          <ContextMenuTrigger asChild>
                            <button
                              className={`w-full text-left px-2 py-1.5 text-sm rounded flex items-center gap-1.5 ${
                                el.id === qa.activeMaterialId
                                  ? `${SELECTED_ROW} font-medium`
                                  : 'hover:bg-mm-surface-hover text-mm-text'
                              }`}
                              onClick={() => { chartIsHere(el.id); qa.loadMaterial(el) }}
                            >
                              <SwatchBook className="w-3 h-3 flex-shrink-0" />
                              <span className="flex-1 truncate">
                                {el.custom_name || el.auto_name}
                              </span>
                              {el.source_tab !== 'descriptives' && (
                                <span className="text-[10px] text-mm-text-faint uppercase">
                                  {el.source_tab}
                                </span>
                              )}
                            </button>
                          </ContextMenuTrigger>
                          <ContextMenuContent>
                            <SendToCanvasMenu
                              projectId={pid}
                              onSend={(canvasId) => handleSendMaterialToCanvas(el, canvasId)}
                              onSendNew={(name) => handleSendMaterialToNewCanvas(el, name)}
                            />
                            <ContextMenuSeparator />
                            <ContextMenuItem onClick={() => setRenamingMaterial(el)}>
                              <Pencil className="w-3 h-3 mr-2" /> Rename
                            </ContextMenuItem>
                            <ContextMenuItem
                              className="text-red-600"
                              onClick={() => deleteMaterialMutation.mutate(el.id)}
                            >
                              <Trash2 className="w-3 h-3 mr-2" /> Remove
                            </ContextMenuItem>
                          </ContextMenuContent>
                        </ContextMenu>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {renamingMaterial && (
                <RenameMaterialDialog projectId={pid} material={renamingMaterial} onClose={() => setRenamingMaterial(null)} />
              )}
            </div>}

            {/* Section 2: Codes (hidden on Quote Board) */}
            {qa.tab !== 'quoteboard' && <div className={`flex flex-col ${!codesOpen ? 'shrink-0' : 'flex-1 min-h-0'}`}>
              <button
                className={`w-full flex items-center gap-1.5 px-3 py-2 bg-mm-bg hover:bg-mm-surface-hover border-b text-sm font-medium transition-colors shrink-0 ${codesOpen ? 'text-mm-blue-text' : 'text-mm-text'}`}
                onClick={() => setCodesOpen(prev => !prev)}
                aria-expanded={codesOpen}
              >
                <ChevronDown className={`w-4 h-4 text-mm-text-muted transition-transform ${!codesOpen ? '-rotate-90' : ''}`} aria-hidden="true" />
                <Focus className="w-4 h-4 text-mm-text-muted" />
                Lens
                <span className="text-xs text-mm-text-faint ml-auto">{codes.filter(c => c.is_active).length}</span>
              </button>
              {codesOpen && (
                <div className="flex-1 min-h-0 pt-2">
                  <CodePicker
                    mode={qa.codeMode}
                    onModeChange={qa.setCodeMode}
                    selectedCodeIds={qa.selectedCodeIds}
                    onSelectionChange={qa.setSelectedCodeIds}
                    onViewCode={qa.viewCodeInContent}
                    codes={codes}
                    categories={categories}
                    frequencies={freqData?.frequencies}
                    source={qa.source}
                    activeTab={qa.tab}
                    projectId={pid}
                  />
                </div>
              )}
            </div>}

            {/* Section 3: Sources (hidden on Quote Board) */}
            {qa.tab !== 'quoteboard' && <div className={`border-t ${!sourcesOpen ? 'shrink-0' : 'flex-1 min-h-0 flex flex-col'}`}>
              <button
                ref={sourcesToggleRef}
                className={`w-full flex items-center gap-1.5 px-3 py-2 bg-mm-bg hover:bg-mm-surface-hover border-b text-sm font-medium transition-colors shrink-0 ${sourcesOpen ? 'text-mm-blue-text' : 'text-mm-text'}`}
                onClick={() => setSourcesOpen(prev => !prev)}
                aria-expanded={sourcesOpen}
              >
                <ChevronDown className={`w-4 h-4 text-mm-text-muted transition-transform ${!sourcesOpen ? '-rotate-90' : ''}`} aria-hidden="true" />
                Sources
                {sourcesStatus === 'ready' && (
                  <span className="text-xs text-mm-text-faint ml-auto">
                    {conversations.length + textColumns.length + documents.length + observations.length}
                  </span>
                )}
              </button>
              {sourcesOpen && (
                <div className="flex-1 min-h-0 overflow-y-auto pt-2">
                  {/* Source mode segmented control */}
                  <div className="px-3 pb-2 space-y-2">
                    <div
                      className="inline-flex rounded-md border bg-mm-bg p-0.5 w-full"
                      role="tablist"
                      aria-label="Source mode"
                      onKeyDown={handleSourceKeyDown}
                    >
                      {SOURCE_MODES.map(s => {
                        const isActive = qa.source === s
                        // #521/#520: 'conversations' mode has ALWAYS included document
                        // segments (backend source semantics) — the old "Conv." label hid
                        // documents entirely, and "Comments" was Comment→Text residue.
                        const label = s === 'all' ? 'All' : s === 'conversations' ? 'Conv. + Docs' : 'Texts'
                        const description = s === 'all'
                          ? 'All sources'
                          : s === 'conversations'
                            ? 'Conversation and document segments'
                            : 'Open-text dataset responses'
                        return (
                          <button
                            key={s}
                            role="tab"
                            data-source={s}
                            aria-selected={isActive}
                            tabIndex={isActive ? 0 : -1}
                            title={description}
                            className={`flex-1 px-2 py-1.5 text-xs rounded-sm transition-colors ${
                              isActive
                                ? 'bg-mm-surface shadow-xs text-mm-text font-medium'
                                : 'text-mm-text-muted hover:text-mm-text-secondary'
                            }`}
                            onClick={() => { qa.setSource(s); setSrAnnouncement(`Showing ${description.toLowerCase()}`) }}
                          >
                            {label}
                          </button>
                        )
                      })}
                    </div>
                    <label className={`flex items-center gap-2 text-xs ${qa.source === 'text' ? 'text-mm-text-faint' : 'text-mm-text-secondary'} cursor-pointer`}>
                      <Checkbox
                        checked={qa.excludeFacilitator}
                        onCheckedChange={v => qa.setExcludeFacilitator(v === true)}
                        disabled={qa.source === 'text'}
                      />
                      Exclude facilitator
                    </label>
                  </div>
                  <SourceSelector
                    conversations={offeredSources.conversations}
                    textColumns={offeredSources.textColumns}
                    documents={offeredSources.documents}
                    observations={offeredSources.observations}
                    selectedConversationIds={qa.selectedConversationIds}
                    selectedTextColumnIds={qa.selectedTextColumnIds}
                    selectedDocumentIds={qa.selectedDocumentIds}
                    selectedObservationIds={qa.selectedObservationIds}
                    onConversationChange={qa.setSelectedConversationIds}
                    onTextColumnChange={qa.setSelectedTextColumnIds}
                    onDocumentChange={qa.setSelectedDocumentIds}
                    onObservationChange={qa.setSelectedObservationIds}
                    onAllSourcesChange={qa.setAllSourceIds}
                    sourcesLoad={sourcesLoad}
                  />
                </div>
              )}
            </div>}

            {/* Section 4: Filters (only shown when demographic filters exist) */}
            {hasDemographicFilters && (
            <div className="border-t shrink-0">
              <button
                className={`w-full flex items-center gap-1.5 px-3 py-2 bg-mm-bg hover:bg-mm-surface-hover border-b text-sm font-medium transition-colors shrink-0 ${filtersOpen ? 'text-mm-blue-text' : 'text-mm-text'}`}
                onClick={() => setFiltersOpen(prev => !prev)}
                aria-expanded={filtersOpen}
              >
                <ChevronDown className={`w-4 h-4 text-mm-text-muted transition-transform ${!filtersOpen ? '-rotate-90' : ''}`} aria-hidden="true" />
                <Filter className="w-4 h-4 text-mm-text-muted" />
                Filters
                {qa.participantIds.length > 0 && (
                  <span className="text-xs bg-mm-blue/20 text-mm-blue-text rounded-full px-1.5 py-0.5 leading-none ml-auto">
                    {qa.participantIds.length}
                  </span>
                )}
              </button>
              {filtersOpen && (
                <div className="p-2 overflow-visible">
                  {/* #1537 D122 — controlled: the values live in the page, so collapsing
                      this section (which unmounts the panel) keeps them. */}
                  <QualFilterBar
                    options={demoFilters}
                    state={participantFilter}
                    onChooseValues={values => chooseFilterValues(values, demoFilters, pid)}
                    onClear={qa.clearParticipantFilter}
                    withheldCount={withheldRatingFilters}
                  />
                </div>
              )}
            </div>
            )}

            {/* Quote Board: Hide from Board + Board Options */}
            {qa.tab === 'quoteboard' && (
              <QuoteBoardSidebar
                qa={qa}
                codes={qbCodes}
                categories={categories}
                qbConversations={qbConversations}
                qbTextColumns={qbTextColumns}
                qbDocuments={qbDocuments}
                qbObservations={qbObservations}
                hasActiveQbFilters={hasActiveQbFilters}
                qbFilterCount={qbFilterCount}
                showBoardNotes={showBoardNotes}
                showBoardCodes={showBoardCodes}
                showBoardSpeaker={showBoardSpeaker}
                showBoardSource={showBoardSource}
                setShowBoardNotes={setShowBoardNotes}
                setShowBoardCodes={setShowBoardCodes}
                setShowBoardSpeaker={setShowBoardSpeaker}
                setShowBoardSource={setShowBoardSource}
              />
            )}

            {/* Section 5: Chart Options (Descriptives only) */}
            {qa.tab === 'descriptives' && (
              <DescriptivesSidebar
                qa={qa}
                axisEntities={axisEntities}
                pid={pid}
                demoFilters={demoFilters}
                groupingVariables={groupingVariables}
                onValueModeChange={handleValueModeChange}
                onOrientationChange={handleOrientationChange}
                // #1757 AL-6: what the figure draws, from its own answer — the codes the
                // chart's mode DRAWS (a coded share leaves universal codes off, #1529).
                drawnAxis={sourceFreqData
                  ? {
                      codes: codedShareAxis(sourceFreqData.codes, qa.valueMode, qa.denominatorMode).drawn.length,
                      sources: sourceFreqData.sources.length,
                    }
                  : undefined}
              />
            )}

            {/* Section 5b: Relationships sub-view toggle + Chart Options */}
            {qa.tab === 'relationships' && (
              <RelationshipsSidebar
                pid={pid}
                qa={qa}
                demoFilters={demoFilters}
                groupingVariables={groupingVariables}
                setSrAnnouncement={setSrAnnouncement}
              />
            )}

            {/* Section 6: Exports (hidden on Quote Board) */}
            {qa.tab !== 'quoteboard' && <div className="border-t shrink-0">
              <button
                className={`w-full flex items-center gap-1.5 px-3 py-2 bg-mm-bg hover:bg-mm-surface-hover border-b text-sm font-medium transition-colors shrink-0 ${exportsOpen ? 'text-mm-blue-text' : 'text-mm-text'}`}
                onClick={() => setExportsOpen(prev => !prev)}
                aria-expanded={exportsOpen}
              >
                <ChevronDown className={`w-4 h-4 text-mm-text-muted transition-transform ${!exportsOpen ? '-rotate-90' : ''}`} aria-hidden="true" />
                <Download className="w-4 h-4 text-mm-text-muted" />
                Exports
              </button>
              {exportsOpen && (
                <div className="p-2 space-y-0.5">
                  {/* #1538 D125 — while the filter matches no one every file here waits: a
                      file cannot say "no one" (it would hold the whole project). The spread
                      comes LAST, so its refusal replaces each button's own click. */}
                  <button
                    className={`w-full flex items-center gap-2 px-2 py-1.5 text-xs text-mm-text-secondary hover:bg-mm-surface-hover rounded transition-colors ${nobodyBlocked ? MODE_DISABLED_CLASS : ''}`}
                    onClick={handleFrequenciesExport}
                    {...nobodyBlocked}
                  >
                    <Download className="w-3 h-3 text-mm-text-faint" /> Frequencies CSV
                  </button>
                  {/* #1535 D114: no passage in the selection → aria-disabled with its reason
                      (D103's shape); questions beside passages → one line saying they are left out. */}
                  <button
                    className={`w-full flex items-center gap-2 px-2 py-1.5 text-xs text-mm-text-secondary hover:bg-mm-surface-hover rounded transition-colors ${segmentsFile.passages && !nobodyBlocked ? '' : MODE_DISABLED_CLASS}`}
                    aria-disabled={segmentsFile.passages ? undefined : true}
                    aria-describedby={!segmentsFile.passages || segmentsFile.answersLeftOut ? segmentsNoteId : undefined}
                    onClick={handleSegmentsExport}
                    {...nobodyBlocked}
                  >
                    <Download className="w-3 h-3 text-mm-text-faint" /> Segments CSV
                  </button>
                  {(!segmentsFile.passages || segmentsFile.answersLeftOut) && (
                    <p id={segmentsNoteId} className="px-2 pb-1 text-xs text-mm-text-muted min-w-0">
                      {segmentsFile.passages ? SEGMENTS_FILE_ANSWERS_NOTE : SEGMENTS_FILE_NO_PASSAGE_REASON}
                    </p>
                  )}
                  <button
                    className={`w-full flex items-center gap-2 px-2 py-1.5 text-xs text-mm-text-secondary hover:bg-mm-surface-hover rounded transition-colors ${nobodyBlocked || cooccurrenceOneCode ? MODE_DISABLED_CLASS : ''}`}
                    aria-disabled={cooccurrenceOneCode ? true : undefined}
                    aria-describedby={cooccurrenceOneCode ? cooccurrenceNoteId : undefined}
                    onClick={() => {
                      if (cooccurrenceOneCode) return
                      exportApi.codeCooccurrence(pid, { ...cooccurrenceParams, level: qa.cooccurrenceLevel }, participantFilterLabel)
                    }}
                    {...nobodyBlocked}
                  >
                    <Download className="w-3 h-3 text-mm-text-faint" /> Co-occurrence CSV
                  </button>
                  {cooccurrenceOneCode && (
                    <p id={cooccurrenceNoteId} className="px-2 pb-1 text-xs text-mm-text-muted min-w-0">
                      {COOCCURRENCE_ONE_CODE_TICKED}
                    </p>
                  )}
                  <button
                    className={`w-full flex items-center gap-2 px-2 py-1.5 text-xs text-mm-text-secondary hover:bg-mm-surface-hover rounded transition-colors ${nobodyBlocked ? MODE_DISABLED_CLASS : ''}`}
                    onClick={handleDescriptivesExport}
                    {...nobodyBlocked}
                  >
                    <Download className="w-3 h-3 text-mm-text-faint" /> Source Data CSV
                  </button>
                  {/* #1842 (a): with no Compare By it was natively `disabled` — out of the tab
                      order, with no reason — beside Co-occurrence CSV, which says why. Now the
                      same shape (#754): focusable, `aria-disabled`, described by a line, and
                      `handleComparisonExport`'s own `!qa.grouping` return is the guard. */}
                  <button
                    className={`w-full flex items-center gap-2 px-2 py-1.5 text-xs text-mm-text-secondary hover:bg-mm-surface-hover rounded transition-colors ${nobodyBlocked || !qa.grouping ? MODE_DISABLED_CLASS : ''}`}
                    aria-disabled={qa.grouping ? undefined : true}
                    aria-describedby={qa.grouping ? undefined : comparisonNoteId}
                    onClick={handleComparisonExport}
                    {...nobodyBlocked}
                  >
                    <Download className="w-3 h-3 text-mm-text-faint" /> Comparison CSV
                  </button>
                  {!qa.grouping && (
                    <p id={comparisonNoteId} className="px-2 pb-1 text-xs text-mm-text-muted min-w-0">
                      {COMPARISON_NEEDS_COMPARE_BY}
                    </p>
                  )}
                </div>
              )}
            </div>}
          </div>
        </Panel>

        {/* Resize handle */}
        {/* A focusable separator with no name announces as bare "separator"
            (#559) — the library supplies the role and the tab stop, not a label. */}
        <PanelResizeHandle
          aria-label="Resize the sidebar"
          className="w-1.5 bg-mm-bg hover:bg-mm-blue/20 active:bg-mm-blue/30 transition-colors cursor-col-resize flex items-center justify-center">
          <div className="w-0.5 h-8 rounded-full bg-mm-border-medium" />
        </PanelResizeHandle>

        {/* Main content */}
        <Panel id="main" defaultSize="78" minSize="50">
          <div className="h-full flex flex-col">
            {/* Tab content — `relative` (#1995, the note above the first tabpanel) */}
            <div className="relative flex-1 overflow-y-auto p-4" role="tabpanel" id="qual-tabpanel" aria-labelledby={`tab-${qa.tab}`}
              onClickCapture={e => { pressHeldFocusRef.current = e.currentTarget.contains(document.activeElement) }}>
              {/* Reconciliation/Reliability render full-width above (outside this
                  PanelGroup), so this switch only handles the sidebar-bearing tabs. */}
              {/* #961 — "has been coded yet" is a claim about the count, so it
                  waits for the count to ANSWER. The landing is the active tab:
                  a Retry that succeeds unmounts its own focused button. */}
              {/* #1538 D125 — FIRST: while no one matches, the coding counts are not asked
                  (their query is disabled, so its load would read "loading" forever —
                  list-load-state.md §1), and nothing below can be drawn. */}
              {nobodyNotice !== null ? (
                <div className="text-center py-16 max-w-xl mx-auto">
                  <p id={nobodyNoticeId} className="text-mm-text-muted">{nobodyNotice}</p>
                  <p className="text-sm text-mm-text-faint mt-1">{NO_PARTICIPANT_MATCHES_HINT}</p>
                </div>
              ) : freqLoad.status !== 'ready' ? (
                <LoadState
                  load={freqLoad}
                  loadingLabel="Counting coded segments and texts…"
                  failedTitle="The coding counts could not be loaded."
                  landingRef={activeTabRef}
                />
              ) : !hasCoding ? (
                <div className="text-center py-16">
                  {/* #517: while blind this emptiness only means YOUR coding is empty —
                      "nothing has been coded yet" would misread as lost colleague work.
                      #1814: on the people's layer only — Consensus and Machine are not narrowed
                      to the viewer, so the sentence would be false there. */}
                  <BlindScopeNotice blind={blindNotice} onReveal={toggleReveal} className="max-w-xl mx-auto mb-6 text-left">
                    Blind mode is on — these charts count only your own coding.
                    Colleagues' work is hidden and doesn't appear in these numbers.
                  </BlindScopeNotice>
                  <p className="text-mm-text-muted">
                    {blindNotice
                      ? 'No coding visible to you matches this selection yet.'
                      : qa.source === 'text'
                        ? 'No text has been coded yet.'
                        : qa.source === 'all'
                          ? 'No segments or text has been coded yet.'
                          : 'No segments have been coded yet.'}
                  </p>
                  <p className="text-sm text-mm-text-faint mt-1">
                    {qa.source === 'text'
                      ? 'Open the Text Coding tab to start coding open-ended responses.'
                      : qa.source === 'all'
                        ? 'Code conversations or open-ended responses to see analysis here.'
                        : 'Open a conversation and start applying codes to see analysis here.'}
                  </p>
                </div>
              ) : (
                <>
                  {/* Blind-scope notice (#517): while blind these charts count only
                      the viewer's own coding — without this the heatmap/co-occurrence
                      render as an unexplained near-empty grid while source lists show
                      all-coder coverage. Content-by-code carries its own notice. */}
                  {(qa.tab === 'descriptives' || qa.tab === 'relationships') && (
                    <BlindScopeNotice blind={blindNotice} onReveal={toggleReveal} className="mx-3 mt-3">
                      Blind mode is on — these charts count only your own coding.
                      Source lists and the codebook include every coder.
                    </BlindScopeNotice>
                  )}
                  {/* Descriptives tab */}
                  {qa.tab === 'descriptives' && (
                    <DescriptivesContent
                      qa={qa}
                      codes={codes}
                      hasQualSelection={hasQualSelection}
                      hasCodeSelection={hasCodeSelection}
                      hasSourceSelection={hasSourceSelection}
                      selectAllSources={selectAllSources}
                      conversationSourceCount={conversationSourceCount}
                      descriptivesN={descriptivesN}
                      sourceFreqData={sourceFreqData}
                      sourceFreqLoading={sourceFreqLoading}
                      saturationData={saturationData}
                      saturationLoading={saturationLoading}
                      onChartTypeChange={handleChartTypeChange}
                      projectId={pid}
                      timedObservations={contentObservations}
                      observationsLoad={observationsLoad}
                      timedCodes={timedCodes}
                      timedCategories={categories}
                      timedLens={timedLens}
                      multiCoder={multiCoder}
                      coderMap={coderMap}
                    />
                  )}

                  {/* Content tab */}
                  {qa.tab === 'content' && (
                    <div>
                      {/* Internal mode toggle */}
                      <div className="flex items-center gap-3 mb-4">
                        <div
                          className="inline-flex rounded-md border bg-mm-bg p-0.5"
                          role="tablist"
                          aria-label="Content browsing mode"
                          onKeyDown={handleContentModeKeyDown}
                        >
                          {CONTENT_MODES.map(mode => {
                            const isActive = qa.contentMode === mode
                            const label = CONTENT_MODE_LABELS[mode]
                            return (
                              <button
                                key={mode}
                                role="tab"
                                data-contentmode={mode}
                                aria-selected={isActive}
                                tabIndex={isActive ? 0 : -1}
                                className={`px-3 py-1.5 text-xs rounded-sm transition-colors ${
                                  isActive
                                    ? `${SELECTED_SEGMENT} shadow-xs`
                                    : 'text-mm-text-muted hover:text-mm-text-secondary'
                                }`}
                                onClick={() => {
                                  qa.setContentMode(mode)
                                  setSrAnnouncement(`${label} selected`)
                                }}
                              >
                                {label}
                              </button>
                            )
                          })}
                        </div>

                        {/* Focus mode indicator pill */}
                        {focusedCodeId != null && focusedCode && (
                          <FocusPill
                            codeName={focusedCode.name}
                            codeColor={focusedCodeColor}
                            onClear={() => handleFocusCode(focusedCodeId)}
                          />
                        )}
                      </div>

                      {qa.contentMode === 'by-code' ? (
                        <ContentByCode
                          projectId={pid}
                          codes={contentCodes}
                          allCodes={codes}
                          codesStatus={codesStatus}
                          frequencies={contentFrequencies}
                          selectedContentCodeId={qa.contentCodeId}
                          onCodeSelect={handleContentCodeSelect}
                          filterParams={filterParams}
                          source={qa.source}
                          hasConversations={contentConversations.length > 0}
                          hasCommentColumns={contentTextColumns.length > 0}
                          hasDocuments={contentDocuments.length > 0}
                          hasObservations={contentObservations.length > 0}
                          focusedCodeId={focusedCodeId}
                          onFocusCode={handleFocusCode}
                          onCodeChange={handleCodeChange}
                          blind={blindNotice && multiCoder}
                          onReveal={toggleReveal}
                          // #1531 D102: the ACT, not the claim — while withholding, each
                          // passage's chips follow the scope that chose the passages.
                          chipsFollowCoderIds={withholding}
                          // #1592: whose chips may offer a remove.
                          viewerId={user?.id ?? null}
                        />
                      ) : (
                        <>
                        {/* #1758 (AL-17): By Source shows a whole source — the filter's line, as
                            the two charts it does not reach have (D120). */}
                        {qa.participantIds.length > 0 && (
                          <p className="text-xs text-mm-text-muted mb-3" data-testid="filter-not-applied">
                            {filterNotAppliedNote('by-source', true)}
                          </p>
                        )}
                        <ContentBySource
                          projectId={pid}
                          codes={codes}
                          allCodes={codes}
                          codesStatus={codesStatus}
                          sourcesLoad={sourcesLoad}
                          conversations={contentConversations}
                          textColumns={contentTextColumns}
                          documents={contentDocuments}
                          observations={contentObservations}
                          selectedSourceId={qa.contentSource}
                          onSourceSelect={(src) => qa.setContentSource(src)}
                          onCodeClick={qa.viewCodeInContent}
                          source={qa.source}
                          excludeFacilitator={qa.excludeFacilitator}
                          focusedCodeId={focusedCodeId}
                          onFocusCode={handleFocusCode}
                          // #1758 (review): read-only chips when the coder filter leaves the viewer out
                          // (their own chips are hidden, so an add or remove here could not show).
                          onCodeChange={bySourceLens == null || (self != null && isCoderVisible(self, bySourceLens)) ? handleCodeChange : undefined}
                          // #1531 D102: the act, as the By Code lists — its payloads name each
                          // code's coder, so a client lens narrows the chips here. #1541: the
                          // viewer's own (`bySourceLens`), never the roster hide set. #1758: the
                          // coder filter otherwise.
                          coderLens={bySourceLens}
                          // #1758 (AL-17): the chips show the Lens's ticked codes, as By Code lists them.
                          lensCodeIds={qa.selectedCodeIds}
                          // #1592: whose chips may offer a remove.
                          viewerId={user?.id ?? null}
                          // #1814: "only your own codes" holds on every layer but Machine — this view
                          // reads no layer, and its lens shows the model's chips under Machine.
                          blind={blind && qa.layerScope !== 'machine'}
                          onReveal={toggleReveal}
                        />
                        </>
                      )}
                    </div>
                  )}

                  {/* Quote Board tab */}
                  {qa.tab === 'quoteboard' && (
                    <QuoteBoardView
                      projectId={pid}
                      codes={codes}
                      codesStatus={codesStatus}
                      filterParams={quoteFilterParams}
                      quoteData={quoteData}
                      groupBy={qa.quoteGroupBy}
                      sortMode={qa.quoteSort}
                      density={qa.quoteDensity}
                      layout={qa.quoteLayout}
                      showNotes={showBoardNotes}
                      showCodes={showBoardCodes}
                      showSpeaker={showBoardSpeaker}
                      showSource={showBoardSource}
                      setSrAnnouncement={setSrAnnouncement}
                      // #1758 review: under Consensus the board reads the consensus layer, not the
                      // viewer's own (no coder scope is sent), so the blind notice — "only your own
                      // codes" — would be false there; By Code's rule. #1814: and under Machine,
                      // where the board shows the model's codes.
                      blind={blindNotice}
                      hiddenCodeIds={qa.qbHiddenCodeIds}
                      hideUncoded={qa.qbHideUncoded}
                      hiddenConversationIds={qa.qbHiddenConversationIds}
                      hiddenTextColumnIds={qa.qbHiddenTextColumnIds}
                      hiddenDocumentIds={qa.qbHiddenDocumentIds}
                      hiddenObservationIds={qa.qbHiddenObservationIds}
                      hasActiveFilters={hasActiveQbFilters}
                      onClearFilters={qa.clearQbFilters}
                      // #1758 (review): read-only chips where the viewer's own coding is not on the board.
                      onCodeChange={boardShowsViewersCoding ? handleCodeChange : undefined}
                      onFocusCode={handleFocusCode}
                      focusedCodeId={focusedCodeId}
                      onSendToCanvas={handleSendExcerptToCanvas}
                      onSendToNewCanvas={handleSendExcerptToNewCanvas}
                      onReveal={toggleReveal}
                      // #1814: the board's scope is settled only once the layer's is.
                      blindSettled={scopeSettled}
                      // #1592: whose chips may offer a remove.
                      viewerId={user?.id ?? null}
                      // #1758: the board's read takes the layer and the coder scope it sends, so
                      // its file names both (#1545: and the participant filter).
                      fileScope={frequencyFileScope(
                        qa.layerScope,
                        quoteFilterParams.coder_ids ? effectiveCoderInclude.map(id =>
                          coderMap.get(id)?.username ?? (id === user?.id ? user.username : `coder ${id}`)) : [],
                        filterFileScope,
                      )}
                    />
                  )}

                  {/* Relationships tab */}
                  {qa.tab === 'relationships' && (
                    <RelationshipsContent
                      pid={pid}
                      qa={qa}
                      codes={codes}
                      filterParams={filterParams}
                      cooccurrenceParams={cooccurrenceParams}
                      demoFilters={demoFilters}
                      attributesStatus={listStatus(demoFiltersQuery)}
                      groupingVariables={groupingVariables}
                      participantFilterLabel={participantFilterLabel}
                      ratingsFollowCoderIds={withholding}
                      cooccurrenceN={cooccurrenceN}
                      comparisonData={comparisonData}
                      comparisonLoading={comparisonLoading}
                      comparisonN={comparisonN}
                      onCooccurrenceDataLoad={handleCooccurrenceDataLoad}
                    />
                  )}
                </>
              )}
            </div>
          </div>
        </Panel>
      </PanelGroup>
      )}
    </div>
  )
}
