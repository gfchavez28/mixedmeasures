import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { Link, useParams, useSearchParams } from 'react-router'
import { useQuery, useInfiniteQuery, useMutation, useQueryClient, type InfiniteData } from '@tanstack/react-query'
import {
  BookOpen, Shuffle, Eye, EyeOff, Quote, Search, Download, BarChart3, Undo2, Redo2,
  ChevronLeft, ChevronRight, Check, Pencil, SkipForward, ArrowLeft,
} from 'lucide-react'
import { dataViewPath } from '@/lib/dataset-routes'
import { toast } from 'sonner'
import { useProjectLayout } from '@/layouts/ProjectLayout'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from '@/components/ui/select'
import {
  textCodingApi, codesApi, categoriesApi, excerptsApi, datasetsApi, extractApiError, retryUnanswered,
  TEXT_PAGE_SIZE,
  type TextCodingViewConfig, type TextCodingColumn, type Code, type TextCodingListResponse,
} from '@/lib/api'
import { invalidateTextEmptinessReaders } from '@/lib/text-coding-cache'
import { textNoteDeleteEntry } from '@/lib/text-note-delete-entry'
import { useListLoad } from '@/hooks/useListLoad'
import { useDropHiddenSelection } from '@/hooks/useDropHiddenSelection'
import { LoadState, LoadingNotice } from '@/components/LoadStatus'
import { useScaleClosesOnChoice } from '@/hooks/useScaleClosesOnChoice'
import { liveRatingCode, ratableCodes, ratedPassageWords } from '@/lib/rating-targets'
import { scaleSignature } from '@/lib/magnitude'
import MagnitudeStrip from '@/components/MagnitudeStrip'
import { useHistory } from '@/hooks/useHistory'
import { CodeSetStrip } from '@/components/CodeSetStrip'
import TextCodingColumnPicker from '@/components/TextColumnPicker'
import ByTextTable, { type ByTextTableHandle } from '@/components/ByTextTable'
import TextPagingStatus from '@/components/TextPagingStatus'
import { useCodeChordShortcuts } from '@/hooks/useCodeChordShortcuts'
import { codeKeyHint } from '@/lib/codeShortcuts'
import ByRecordPanel from '@/components/ByRecordPanel'
import { useCoders, useMachineCoderIds } from '@/hooks/useCoders'
import { useCoderCoverage } from '@/hooks/useCoderCoverage'
import { isSegmentCodedVisible, isCodeAppliedByActiveCoder } from '@/lib/coding-progress'
import { invalidateAfterRating, invalidateDerivedCounts } from '@/lib/coding-cache'
import { collectBulkOutcome, describeBulkFailure } from '@/lib/bulk-code-result'
import {
  captureApply, planApplyUndo, replacedFromBulk, replacedFromSingle, runApplyUndo,
  textUndoApi, type Replaced,
} from '@/lib/apply-undo'
import { useAuth } from '@/lib/auth-context'
import CoderFilterPopover from '@/components/CoderFilterPopover'
import BlindModeToggle from '@/components/BlindModeToggle'
import CoderCountBadge from '@/components/CoderCountBadge'
import FullyCodedButton, { type FullyCodedSource } from '@/components/FullyCodedButton'
import type { CountScope } from '@/lib/fully-coded'
import { useBlindMode } from '@/hooks/useBlindMode'
import { MODE_DISABLED_CLASS, modeDisabledProps } from '@/lib/mode-disabled'
import TextCodePanel from '@/components/TextCodePanel'
import TextNotesPanel from '@/components/TextNotesPanel'
import CollapsiblePanel, { PANEL_EXPANDED, PANEL_RAIL_SCROLL } from '@/components/CollapsiblePanel'
import MemoPanel from '@/components/MemoPanel'
import CrossAnalysisPanel from '@/components/CrossAnalysisPanel'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import { PageErrorBoundary } from '@/components/PageErrorBoundary'
import FloatingCreateCode, { type FloatingCoords } from '@/components/FloatingCreateCode'
import FloatingCreateNote from '@/components/FloatingCreateNote'
import { coordsFromElement, selectionPrefill } from '@/lib/floating-utils'
import { nothingUncodedMessage } from '@/lib/jump-uncoded'
import { cn } from '@/lib/utils'
import SegmentedControl, { type SegmentedOption } from '@/components/ui/segmented-control'

/** #1760 CW-16 — why a context toggle cannot add its column here (the remedy is
 *  on another screen, so the reason names it). */
const NO_DEMOGRAPHICS_REASON = 'this dataset has no demographic variables — set one in its Variables view'
const NO_OTHER_TEXTS_REASON = 'this dataset has no other text question'

/** #1755 — By Record fetches the next page this many records before the end. */
const RECORD_LOAD_AHEAD = 3
/** #1755 — how many pages the *By Record* switch reads to find a selected
 * text's record before it settles for the first one (and says so). */
const RECORD_SEEK_PAGES = 5

type ViewMode = 'by_text' | 'by_record'
type ActiveTab = 'coding' | 'analysis'

/** #1892 — the two toolbar tablists, rendered by the house `SegmentedControl` so the
 *  arrow keys move the choice and focus together and each list is ONE Tab stop (the
 *  hand-built pair ignored the arrows and made every tab its own stop). The Main view's
 *  ids stay `cv-tab-coding` / `cv-tab-analysis`, which the two panels are labelled by. */
const MAIN_VIEW_OPTIONS: SegmentedOption<ActiveTab>[] = [
  { value: 'coding', label: 'Coding', panelId: 'cv-panel-coding' },
  {
    value: 'analysis',
    label: 'Cross-Analysis',
    icon: <BarChart3 className="w-3 h-3" aria-hidden="true" />,
    panelId: 'cv-panel-analysis',
  },
]
const VIEW_MODE_OPTIONS: SegmentedOption<ViewMode>[] = [
  { value: 'by_text', label: 'By Text' },
  { value: 'by_record', label: 'By Record' },
]

export default function TextCodingView() {
  const { projectId: pid } = useParams<{ projectId: string }>()
  const projectId = Number(pid)
  const queryClient = useQueryClient()

  // #678: the text bulk-code endpoint reports a PARTIAL failure as an ordinary
  // 200 body (ids whose dataset value is gone, or no longer an open-text column,
  // are skipped and counted). Every caller here already invalidates, so nothing
  // renders stale — this is purely so the coder is told the batch was trimmed.
  const reportBulkOutcome = (responses: Parameters<typeof collectBulkOutcome>[0]) => {
    const outcome = collectBulkOutcome(responses)
    if (outcome.hasFailures) toast.warning(describeBulkFailure(outcome, 'text', 'apply'))
  }
  const [searchParams] = useSearchParams()
  const { openCodebook } = useProjectLayout()

  // ── Persisted state (auto-saved to config) ────────────────────────────
  const [viewMode, setViewMode] = useState<ViewMode>('by_text')
  const [focalColumnIds, setFocalColumnIds] = useState<number[]>([])
  const [datasetFilterIds, setDatasetFilterIds] = useState<number[] | null>(null)
  const [randomSeed, setRandomSeed] = useState<number | null>(null)
  // Coder roster lens (Track J · J1) — visibility filter, multi-coder only.
  const { coders, multiCoder, multiHumanCoder } = useCoders()
  const { user } = useAuth()
  const [hiddenCoders, setHiddenCoders] = useState<Set<number>>(new Set())
  // #451: archived coders' chips hidden by default; "view all coders" reveals them.
  const [showArchivedCoders, setShowArchivedCoders] = useState(false)
  // Blind mode (Track J · J2-5, DEC-G): effectiveHidden = all-but-self while blind.
  // #964: the lens keys on `withholding` (fail-closed while the roster is
  // unanswered); the wording keys on `blind` (only once it is known).
  const { blind, withholding, settled: blindSettled, blindLens, toggleReveal } = useBlindMode(projectId)
  const effectiveHidden = withholding ? blindLens : hiddenCoders
  // #1029 — `j` skips only what a PERSON coded, as the server's gauge counts.
  const machineCoderIds = useMachineCoderIds()
  // #964: "View all — N archived" must not bring an archived colleague back after re-blinding.
  const chipShowArchived = showArchivedCoders && !withholding
  // Group A (#457): who coded THESE columns — drives the picklist "active here" markers.
  const coderCoverage = useCoderCoverage(
    projectId, { textColumnIds: focalColumnIds }, { enabled: multiCoder, rosterCoderIds: coders.map(c => c.id) },
  )
  const self = user?.id ?? null
  const [hideEmpty, setHideEmpty] = useState(true)
  const [contextVisible, setContextVisible] = useState({
    demographics: false,
    otherComments: false,
    nonComments: false,
  })

  // ── Transient state ───────────────────────────────────────────────────
  const [activeTab, setActiveTab] = useState<ActiveTab>('coding')
  const [searchInput, setSearchInput] = useState('')
  const [searchText, setSearchText] = useState('')
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [quotedOnly, setQuotedOnly] = useState(false)
  // Seed popover (#486): draft is a string so the input can be cleared while typing.
  const [seedPopoverOpen, setSeedPopoverOpen] = useState(false)
  const [seedDraft, setSeedDraft] = useState('')
  const [selectedValueIds, setSelectedValueIds] = useState<number[]>([])
  const [selectedRecordId, setSelectedRecordId] = useState<number | null>(null)
  const [focusedPanel, setFocusedPanel] = useState<'main' | 'codes' | 'notes'>('main')
  const [announcement, setAnnouncement] = useState('')
  const [panelStates, setPanelStates] = useState({
    codes: { collapsed: false },
    notes: { collapsed: true },
    memos: { collapsed: true },
  })
  const [activeColumnId, setActiveColumnId] = useState<number | null>(null)

  // #1042: the stack is this coder's — a coder switch clears it.
  const history = useHistory(self)
  // #825: the jump handler lives here; the scroller lives in ByTextTable.
  const byTextRef = useRef<ByTextTableHandle>(null)
  // #961 — where focus lands when a Retry succeeds and the failure notice, with
  // its focused button, unmounts (see `LoadFailedNotice`). A real control at the
  // top of the workspace, deliberately NOT a `tabIndex={-1}` container: a
  // focusable wrapper would take focus on every click on its whitespace.
  // #1892 — the Main view's SELECTED tab (its one Tab stop), held by the primitive.
  const mainViewTabRef = useRef<HTMLButtonElement>(null)
  const configLoadedRef = useRef(false)
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // ── Queries ───────────────────────────────────────────────────────────

  const columnsQuery = useQuery({
    queryKey: ['text-columns', projectId],
    queryFn: () => textCodingApi.columns(projectId),
    // #961 — a failed column list now says so and offers Retry, so the client
    // default's silent second ask only doubles the wait for a server that
    // answered (~3.4 s per attempt on a large survey).
    retry: retryUnanswered,
  })
  const columnsData = columnsQuery.data
  const textColumns = useMemo(() => columnsData?.columns ?? [], [columnsData?.columns])
  /** #961 — `textColumns` is `[]` both before the answer and when there are
   * none; this is the only thing that may tell them apart. */
  const columnsLoad = useListLoad(columnsQuery)

  const { data: configData, isError: configFailed } = useQuery({
    queryKey: ['text-config', projectId],
    queryFn: () => textCodingApi.getConfig(projectId),
    staleTime: Infinity,
  })
  /** #961 — the saved column selection arrives with the config, so until it has
   * answered an empty selection means "not restored yet", not "none chosen".
   * A FAILED config still reads as answered: nothing will be restored, and
   * "select a column" is then the true instruction. */
  const configAnswered = configData !== undefined || configFailed

  // Load config on first fetch
  useEffect(() => {
    if (configData && !configLoadedRef.current) {
      configLoadedRef.current = true
      setViewMode((configData.view_mode as ViewMode) || 'by_text')
      setHideEmpty(configData.hide_empty)
      setRandomSeed(configData.random_seed)
      if (configData.context_visibility && typeof configData.context_visibility === 'object') {
        setContextVisible(prev => ({ ...prev, ...configData.context_visibility }))
      }
      if (configData.dataset_filter_ids) {
        setDatasetFilterIds(configData.dataset_filter_ids)
      }

      // URL columns param overrides stored config
      const urlCols = searchParams.get('columns')
      if (urlCols) {
        const parsed = urlCols.split(',').map(Number).filter(n => !isNaN(n))
        if (parsed.length > 0) {
          setFocalColumnIds(parsed)
          return
        }
      }
      if (configData.focal_column_ids?.length) {
        setFocalColumnIds(configData.focal_column_ids)
      }
    }
  }, [configData, searchParams])

  // ── Comments query ────────────────────────────────────────────────────

  const columnIdsStr = focalColumnIds.join(',')
  /** #1755 — By Text pages ONE column: the one on screen. Paged across every
   * focal column (column-major), the loaded rows were the first column's, so
   * *Next column* landed on a column with nothing loaded and read "No texts
   * found. Try adjusting your filters." above "Showing 200 of 520". Resolved
   * here rather than read from `activeColumnId`, which the sync effect below
   * sets a render late — the first request would ask for every column. */
  const queryColumnId = viewMode === 'by_text'
    ? (activeColumnId !== null && focalColumnIds.includes(activeColumnId) ? activeColumnId : focalColumnIds[0] ?? null)
    : null
  const textsColumnIdsStr = queryColumnId !== null ? String(queryColumnId) : columnIdsStr
  /** #1755 — By Record pages whole RECORDS, so a card never shows half a record. */
  const groupByRecord = viewMode === 'by_record'
  /** #1747/#1755 — whether a search or filter narrows the texts, for the two
   * sentences that must not blame (or ignore) one. */
  const textsNarrowed = searchText !== '' || quotedOnly || (datasetFilterIds?.length ?? 0) > 0

  /** #844 — the texts arrive one PAGE at a time.
   *
   * Unpaginated this was 37.8 MB for a single open-text column on a
   * 75,699-record survey, on the screen the workspace OPENS on. It is an
   * infinite query rather than an offset-swapping one for a reason that is not
   * cosmetic: `comments` is read by the selection, the bulk-quote handlers and
   * the undo stack via `comments.find(...)`, so pages must ACCUMULATE. If a
   * page replaced its predecessor, a row the researcher selected and then
   * scrolled past would vanish from that lookup and `handleBulkQuoteToggle`
   * would silently take its "not quoted" branch and duplicate the excerpt.
   */
  const commentsQuery = useInfiniteQuery({
    queryKey: ['text-data', projectId, textsColumnIdsStr, groupByRecord, datasetFilterIds, hideEmpty, searchText, randomSeed, quotedOnly],
    queryFn: ({ pageParam }) => textCodingApi.list(projectId, {
      column_ids: textsColumnIdsStr,
      ...(groupByRecord ? { group_by_record: true } : {}),
      dataset_ids: datasetFilterIds?.join(','),
      hide_empty: hideEmpty,
      search: searchText || undefined,
      random_seed: randomSeed ?? undefined,
      quoted_only: quotedOnly,
      limit: TEXT_PAGE_SIZE,
      offset: pageParam,
    }),
    initialPageParam: 0,
    // The server states whether another page exists; the client never infers
    // it from `texts.length === limit`, which is wrong on an exact multiple.
    getNextPageParam: (last, all) =>
      last.has_more ? all.reduce((n, p) => n + p.texts.length, 0) : undefined,
    enabled: focalColumnIds.length > 0,
    // #1038 (i): the previous answer is held across a FILTER change only. A new
    // column or mode is a different list (#1755); its last rows shown under the
    // new one would be the "as if current" claim `list-load-state.md` §1 forbids.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[2] === textsColumnIdsStr && previousQuery?.queryKey[3] === groupByRecord
        ? previous
        : undefined,
  })
  const { data: commentsData, fetchNextPage, hasNextPage, isFetchingNextPage } = commentsQuery
  /** #961 — read ONLY once a column is selected (the query is disabled before,
   * and a disabled query reads `loading` forever); the page says "select a
   * column" first. `keepPreviousData` keeps a filter change `ready` on the
   * previous page while the next one loads; a filter change whose request FAILS
   * has no data and reads `failed`, which used to render "No texts found. Try
   * adjusting your filters." */
  const textsLoad = useListLoad(commentsQuery)
  /**
   * 🔴 #1038 (i) — the rows on screen are the PREVIOUS filter's while the new one
   * loads. `keepPreviousData` is kept, deliberately: removing it would flash the
   * full "Loading texts…" notice and lose the scroll position on every debounced
   * search keystroke. Its exemption in `list-load-state.md` §1 ("serves paging")
   * was wrong — `fetchNextPage` never changes the key — and what §1 forbids is
   * showing those rows AS IF CURRENT. So while they are held: the table is
   * `aria-busy` and dimmed, its row count is not stated, and the paging line
   * says it is updating instead of the old selection's "Showing N of M".
   */
  const updatingFilter = commentsQuery.isPlaceholderData

  const comments = useMemo(
    () => commentsData?.pages.flatMap(p => p.texts) ?? [],
    [commentsData?.pages],
  )
  /** Totals for the WHOLE selection — identical on every page, so page 0 is
   * as good as any. Never `comments.length`, which is what is LOADED. */
  const totalTexts = commentsData?.pages[0]?.total_texts ?? 0
  /** #1755 — the selection's RECORD count, for By Record's "N of M". */
  const totalRecords = commentsData?.pages[0]?.total_rows ?? 0

  /** #1755 — a selection names texts in the LOADED list, and a new column or
   * mode is a new list: carried across, it would name rows that the handlers'
   * `comments.find(...)` cannot see (a bulk quote then takes its "not quoted"
   * branch and duplicates the excerpt — the hazard #844 recorded). */
  // Adjusted while rendering (React's "state that resets when an input
  // changes"), so no render ever pairs the new list with the old selection.
  const textsListKey = `${textsColumnIdsStr}|${groupByRecord}`
  const [selectionListKey, setSelectionListKey] = useState(textsListKey)
  if (selectionListKey !== textsListKey) {
    setSelectionListKey(textsListKey)
    setSelectedValueIds([])
  }

  // ── Column banner state ─────────────────────────────────────────────

  // Sync active column when focal columns change
  useEffect(() => {
    if (focalColumnIds.length === 0) {
      setActiveColumnId(null)
      return
    }
    setActiveColumnId(prev => {
      if (prev === null || !focalColumnIds.includes(prev)) return focalColumnIds[0]
      return prev
    })
  }, [focalColumnIds])

  /** #830(e) — the codeable base for the CURRENT focal selection.
   *
   * Summed across the selected columns from the same payload the picker
   * renders, so the toolbar and the picker can never disagree; `non_empty_rows`
   * is #519's single-sourced numerator and `total_rows` the record count
   * #830(d) corrected. */
  const codeableBase = useMemo(() => {
    let nonEmpty = 0
    let total = 0
    for (const col of textColumns) {
      if (!focalColumnIds.includes(col.column_id)) continue
      nonEmpty += col.non_empty_rows
      total += col.total_rows
    }
    return { nonEmpty, total }
  }, [textColumns, focalColumnIds])

  const columnLookup = useMemo(() => {
    const map = new Map<number, TextCodingColumn>()
    for (const col of textColumns) map.set(col.column_id, col)
    return map
  }, [textColumns])

  const activeColumn = activeColumnId ? columnLookup.get(activeColumnId) ?? null : null
  const activeColumnIndex = activeColumnId ? focalColumnIds.indexOf(activeColumnId) : -1

  /** #1760 CW-16 — By Text's *Demographics* and *Other texts* add a column that
   * is empty on every row when the coded column's dataset has nothing of that
   * kind; they now say so and add nothing. `null` = not known yet (the toggle
   * acts as before). Other texts reads the project's text-column list, the same
   * TEXT_TYPES the record context uses; demographics needs the dataset's
   * columns (the Variables view's cache key). */
  const activeDatasetId = activeColumn?.dataset_id ?? null
  const datasetColumnsQuery = useQuery({
    queryKey: ['dataset-columns', projectId, activeDatasetId],
    queryFn: () => datasetsApi.listColumns(projectId, activeDatasetId!) as Promise<{ column_type: string }[]>,
    enabled: viewMode === 'by_text' && activeDatasetId !== null,
  })
  const hasDemographics: boolean | null = datasetColumnsQuery.data
    ? datasetColumnsQuery.data.some(c => c.column_type === 'demographic')
    : null
  const hasOtherTexts: boolean | null = activeColumn && columnsLoad.status === 'ready'
    ? textColumns.some(c => c.dataset_id === activeColumn.dataset_id && c.column_id !== activeColumn.column_id)
    : null
  /** What the grid shows: the researcher's saved choice, less a kind this dataset lacks. */
  const shownContext = useMemo(() => ({
    ...contextVisible,
    demographics: contextVisible.demographics && hasDemographics !== false,
    otherComments: contextVisible.otherComments && hasOtherTexts !== false,
  }), [contextVisible, hasDemographics, hasOtherTexts])

  const filteredComments = useMemo(() => {
    if (viewMode !== 'by_text' || !activeColumnId) return comments
    return comments.filter(c => c.column_id === activeColumnId)
  }, [comments, activeColumnId, viewMode])

  /** #1755 review — a column not yet loaded shows a loading line in the grid's
   * place, so a `[`/`]` pressed from the grid drops focus to `<body>`. Set when
   * the switch began in the grid; the effect below lands it back once the
   * column answers — only if focus is still lost, never stealing it. */
  const landGridAfterSwitch = useRef(false)
  const goToColumn = useCallback((delta: number) => {
    const newIdx = activeColumnIndex + delta
    if (newIdx >= 0 && newIdx < focalColumnIds.length) {
      landGridAfterSwitch.current = !!document.activeElement?.closest('[role="grid"]')
      setActiveColumnId(focalColumnIds[newIdx])
      setSelectedValueIds([])
    }
  }, [activeColumnIndex, focalColumnIds])
  useEffect(() => {
    if (!landGridAfterSwitch.current || viewMode !== 'by_text' || textsLoad.status !== 'ready') return
    landGridAfterSwitch.current = false
    const focused = document.activeElement
    if (focused === null || focused === document.body) byTextRef.current?.focusGrid()
  }, [textsLoad.status, queryColumnId, viewMode])

  // ── Record navigation (By Record mode) ─────────────────────

  /** #1755 — the records loaded WHOLE. By Record's pages are record-grouped
   * (`group_by_record`), so only the LAST record of what is loaded can be cut
   * by a page boundary; while more is to come it is left out, or its card would
   * show part of the record as all of it. */
  const hasMoreTexts = !!hasNextPage
  const records = useMemo(() => {
    const seen = new Map<number, (typeof comments)[0]>()
    for (const c of comments) {
      if (!seen.has(c.dataset_row_id)) seen.set(c.dataset_row_id, c)
    }
    const all = Array.from(seen.values())
    return viewMode === 'by_record' && hasMoreTexts ? all.slice(0, -1) : all
  }, [comments, viewMode, hasMoreTexts])
  /** The texts of those whole records — By Record's panel and its `j` walk. */
  const recordModeComments = useMemo(() => {
    if (viewMode !== 'by_record' || !hasMoreTexts) return comments
    const whole = new Set(records.map(r => r.dataset_row_id))
    return comments.filter(c => whole.has(c.dataset_row_id))
  }, [comments, records, viewMode, hasMoreTexts])

  /** #1755 — the list a chosen record belongs to: the focal columns and every
   * filter. A record chosen in one list is not a position in another. */
  const textsFiltersKey = JSON.stringify([columnIdsStr, datasetFilterIds, hideEmpty, searchText, randomSeed, quotedOnly])
  /** #1755 — the *By Record* switch from a selected text: find that text's
   * record, then select the text in it. Bounded (`RECORD_SEEK_PAGES`) and tied
   * to the list it was asked in, so a far-down record or a filter change never
   * pages through the whole selection. */
  const [seek, setSeek] = useState<{ rowId: number; valueId: number; key: string } | null>(null)
  /** #1755 — *Next record* pressed on the last loaded record: FROM which record,
   * so a later Previous, pick or jump is never overridden when the page lands. */
  const [advanceFrom, setAdvanceFrom] = useState<number | null>(null)

  // Adjusted while rendering, as above: a filter, search or shuffle change
  // starts the list at its first record — unless the switch just asked this
  // list to find one.
  const [recordListKey, setRecordListKey] = useState(textsFiltersKey)
  if (recordListKey !== textsFiltersKey) {
    setRecordListKey(textsFiltersKey)
    if (!(seek && seek.key === textsFiltersKey)) setSelectedRecordId(null)
    setAdvanceFrom(null)
  }

  const selectedRecordLoaded = selectedRecordId !== null && records.some(r => r.dataset_row_id === selectedRecordId)
  const currentRecordId = selectedRecordLoaded ? selectedRecordId : records[0]?.dataset_row_id ?? null
  const currentRecordIndex = records.findIndex(r => r.dataset_row_id === currentRecordId)

  /** #1766 — the texts a selection may hold: By Text's loaded column, or the
   * texts of the one record By Record shows. A filter, search or shuffle change
   * used to keep the selection, so a chord applied to texts the new list did not
   * show, and `captureApply` read their missing details as "not held" — its undo
   * stripped coding they already had. A text not in the list is dropped.
   * ⚠️ No "wait for the new list" gate: while a filter change loads, the list
   * is the HELD previous answer, which holds everything selected from it, so
   * nothing drops early — a gate on `updatingFilter` was mutation-tested and
   * changed nothing (#941). A FAILED load is an empty list, and the selection
   * goes with it: a chord must not act on texts no list shows. */
  const selectableTextIds = useMemo(() => {
    const shown = viewMode === 'by_record'
      ? recordModeComments.filter(c => c.dataset_row_id === currentRecordId)
      : filteredComments
    return new Set(shown.map(c => c.dataset_value_id))
  }, [viewMode, recordModeComments, filteredComments, currentRecordId])
  useDropHiddenSelection({
    shownIds: selectableTextIds,
    selectedIds: selectedValueIds,
    onSelectionChange: setSelectedValueIds,
    units: { one: 'text', many: 'texts' },
  })
  const loadedPages = commentsData?.pages.length ?? 0
  const seekActive = viewMode === 'by_record' && seek !== null && seek.key === textsFiltersKey
  const seekFound = seekActive && seek !== null && records.some(r => r.dataset_row_id === seek.rowId)
  const seekingRecord = seekActive && !seekFound && hasMoreTexts && loadedPages < RECORD_SEEK_PAGES
  const nextPageFailed = commentsQuery.isFetchNextPageError
  const fetchingTexts = commentsQuery.isFetching
  const seekGaveUp = seekActive && !seekFound && !seekingRecord && !fetchingTexts && textsLoad.status === 'ready'

  // The record arrived: open it and select the text the switch came from.
  if (seekFound && seek) {
    setSeek(null)
    setSelectedRecordId(seek.rowId)
    setSelectedValueIds([seek.valueId])
  }

  // The record a pending *Next* waited for arrived. (Every move a person makes
  // cancels it through `chooseRecord`, and a list change through the reset
  // above — so a comparison with the current record here would be redundant,
  // and a mutant removing it survived; #941.)
  if (advanceFrom !== null) {
    if (viewMode !== 'by_record' || !hasNextPage && currentRecordIndex + 1 >= records.length) {
      setAdvanceFrom(null)
    } else if (currentRecordIndex + 1 < records.length) {
      setAdvanceFrom(null)
      setSelectedRecordId(records[currentRecordIndex + 1].dataset_row_id)
      setSelectedValueIds([])
    }
  }

  /** Every record move a person makes ends a seek and a pending *Next*. */
  const chooseRecord = useCallback((rowId: number) => {
    setSeek(null)
    setAdvanceFrom(null)
    setSelectedRecordId(rowId)
    setSelectedValueIds([])
  }, [])

  const goToRecord = useCallback((delta: number) => {
    const newIdx = currentRecordIndex + delta
    if (newIdx >= 0 && newIdx < records.length) {
      chooseRecord(records[newIdx].dataset_row_id)
      return
    }
    // #1755: the next record is beyond what is loaded — load it, then move.
    // `cancelRefetch: false`: a re-read in flight (an apply's) is never
    // discarded for a next page; the effect below asks once it settles.
    if (delta > 0 && hasNextPage && currentRecordId !== null) {
      setSeek(null)
      setAdvanceFrom(currentRecordId)
      if (!fetchingTexts) void fetchNextPage({ cancelRefetch: false })
    }
  }, [currentRecordIndex, records, hasNextPage, currentRecordId, fetchingTexts, fetchNextPage, chooseRecord])

  // #1755 — By Record loads ahead: within a few records of the end, while
  // seeking, and for a pending *Next*. Never while the list is being read
  // (`fetchNextPage` would cancel an apply's re-read — the review's blocking
  // finding), and a FAILED page is retried only by a press, never here.
  useEffect(() => {
    if (viewMode !== 'by_record' || !hasNextPage || fetchingTexts || updatingFilter || nextPageFailed) return
    if (advanceFrom !== null || seekingRecord || currentRecordIndex >= records.length - RECORD_LOAD_AHEAD) {
      void fetchNextPage({ cancelRefetch: false })
    }
  }, [viewMode, hasNextPage, fetchingTexts, updatingFilter, nextPageFailed, advanceFrom,
      seekingRecord, currentRecordIndex, records.length, fetchNextPage])

  /** What the record navigator says about loading, when it says anything. */
  const recordNavStatus = nextPageFailed
    ? (currentRecordIndex === records.length - 1
        ? 'More records could not be loaded. Next tries again.'
        : 'More records could not be loaded.')
    : seekGaveUp
      ? 'The selected text’s record is not among those loaded; showing the first record.'
      : (advanceFrom !== null || seekingRecord) && fetchingTexts ? 'Loading more records…' : ''

  // ── Column name editing ─────────────────────────────────────────────

  const [isEditingColumnName, setIsEditingColumnName] = useState(false)
  const [columnNameDraft, setColumnNameDraft] = useState('')
  const columnNameInputRef = useRef<HTMLInputElement>(null)

  const updateColumnNameMutation = useMutation({
    mutationFn: (name: string) => {
      if (!activeColumn) throw new Error('No active column')
      return datasetsApi.updateColumnHeader(projectId, activeColumn.dataset_id, activeColumn.column_id, { column_name: name })
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['text-columns', projectId] })
      queryClient.invalidateQueries({ queryKey: ['text-data', projectId] })
      setIsEditingColumnName(false)
      toast.success('Column renamed across all views')
    },
    onError: () => toast.error('Failed to rename column'),
  })

  const startEditingColumnName = useCallback(() => {
    if (!activeColumn) return
    setColumnNameDraft(activeColumn.column_name || activeColumn.column_text)
    setIsEditingColumnName(true)
    setTimeout(() => columnNameInputRef.current?.select(), 0)
  }, [activeColumn])

  const saveColumnNameEdit = useCallback(() => {
    const trimmed = columnNameDraft.trim()
    const currentName = activeColumn?.column_name || activeColumn?.column_text || ''
    if (!trimmed || trimmed === currentName) {
      setIsEditingColumnName(false)
      return
    }
    updateColumnNameMutation.mutate(trimmed)
  }, [columnNameDraft, activeColumn, updateColumnNameMutation])

  // ── Progress query ────────────────────────────────────────────────────

  const { data: progressData, isError: progressFailed } = useQuery({
    // Blind mode (DEC-G): the gauge is SERVER all-coder coverage, so scope it to self
    // via coder_id (the client hidden-set can't touch it). Key on blind self-id so it
    // refetches self-only when blind and all-coder when revealed.
    // #964: scoped by `withholding`, and WAITS until the blind state is settled — a
    // guess would be self-only, and on a single-coder install the count would then
    // run twice (18 s each on a large selection, #956).
    queryKey: ['text-progress', projectId, columnIdsStr, withholding ? self : null],
    queryFn: () => textCodingApi.progress(projectId, {
      column_ids: columnIdsStr || undefined,
      coder_id: withholding && self != null ? self : undefined,
    }),
    enabled: focalColumnIds.length > 0 && blindSettled,
    // #956 — above SQLite's variable ceiling this count fails the same way every
    // time, and the endpoint holds the event loop ~5 s per attempt (#837): the
    // client default's automatic second ask freezes the whole server again for
    // the same 500. A coding act invalidates this key, which is the retry.
    retry: retryUnanswered,
  })

  // ── Codes query ───────────────────────────────────────────────────────

  const codesQuery = useQuery({
    queryKey: ['codes', projectId],
    queryFn: () => codesApi.list(projectId),
  })
  const codesData = codesQuery.data
  const codes = useMemo(() => codesData?.codes ?? [], [codesData?.codes])
  /** #961 — the code panel's "No codes yet" and its duplicate-name check both
   * read `codes`; neither may act before the list has answered. */
  const codesLoad = useListLoad(codesQuery)

  const categoriesQuery = useQuery({
    queryKey: ['categories', projectId],
    queryFn: () => categoriesApi.list(projectId),
    retry: retryUnanswered,
  })
  const categoriesData = categoriesQuery.data
  const categories = useMemo(() => categoriesData?.categories ?? [], [categoriesData?.categories])
  /**
   * #963 — whether the category list is an ANSWER. `FloatingCreateCode`'s
   * picker creates a category from a typed name, and `create_category` refuses
   * no duplicate, so the list is the only duplicate guard there is.
   */
  const categoriesLoad = useListLoad(categoriesQuery)

  // #824: THE PANEL'S LABELS ARE NOT DERIVED HERE ANY MORE, and the map that
  // used to be is why `6.1` applied *Teacher Attitudes*.
  //
  // This built `categoryId → digit` from EVERY category returned by the
  // categories endpoint, sorted by `display_order`. The chord RESOLVER builds
  // from `buildShortcutCategories(codes)` — only categories that HAVE codes, in
  // first-appearance order. The two diverge the instant an empty category sorts
  // before a populated one, and project 1 has four such categories. Measured on
  // real data: one of five advertised prefixes was correct, by coincidence.
  //
  // `TextCodePanel` now reads `useCodeShortcutLabels` + `categoryShortcutPrefixes`
  // directly, like `CodePanel` does. `categories` is still passed for names and
  // colours — it just no longer decides which key anything answers to.

  // ── Auto-save config ──────────────────────────────────────────────────

  const configMutation = useMutation({
    mutationFn: (data: Partial<TextCodingViewConfig>) =>
      textCodingApi.updateConfig(projectId, data),
  })

  useEffect(() => {
    if (!configLoadedRef.current) return
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    saveTimerRef.current = setTimeout(() => {
      configMutation.mutate({
        view_mode: viewMode,
        focal_column_ids: focalColumnIds,
        dataset_filter_ids: datasetFilterIds ?? [],
        random_seed: randomSeed,
        hide_empty: hideEmpty,
        context_visibility: contextVisible,
      })
    }, 500)
    return () => { if (saveTimerRef.current) clearTimeout(saveTimerRef.current) }
  }, [viewMode, focalColumnIds, datasetFilterIds, randomSeed, hideEmpty, contextVisible]) // eslint-disable-line react-hooks/exhaustive-deps -- configMutation is a stable mutate call; adding it causes infinite loop

  /**
   * #816 — the project's non-response vocabulary.
   *
   * ⚠️ **Deliberately NOT folded into the debounced save above.** That effect
   * writes six view-STATE fields on a timer; this is a DECLARATION that moves
   * every denominator in the qualitative stack, so it saves on the gesture and
   * reports its own outcome. The two never collide: `update_config` keys on
   * `model_fields_set`, so each request touches only the fields it names.
   *
   * ⚠️ `null` means "go back to the standard list" and MUST reach the wire as
   * an explicit null — an omitted field means "leave it alone", which is a
   * different instruction. The API type is `list | null` for exactly that.
   */
  const treatAsEmptyMutation = useMutation({
    mutationFn: (next: string[] | null) =>
      textCodingApi.updateConfig(projectId, { treat_as_empty: next }),
    onSuccess: () => {
      // The counts in the picker ARE the disclosure — see `TreatAsEmptyEditor`.
      invalidateTextEmptinessReaders(queryClient, projectId)
    },
    onError: (err: Error) =>
      toast.error(extractApiError(err, 'Could not update what counts as no response')),
  })

  /** One object, both picker call sites — a second copy is how two surfaces
   *  start disagreeing about a project-level rule. */
  const treatAsEmptyProps = {
    treatAsEmpty: configData?.treat_as_empty,
    treatAsEmptyIsDefault: configData?.treat_as_empty_is_default ?? true,
    onTreatAsEmptyChange: (next: string[] | null) => treatAsEmptyMutation.mutate(next),
    isSavingTreatAsEmpty: treatAsEmptyMutation.isPending,
  }

  // ── Code creation ───────────────────────────────────────────────────

  const createCodeMutation = useMutation({
    mutationFn: (name: string) => codesApi.create(projectId, { name }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['codes', projectId] })
      queryClient.invalidateQueries({ queryKey: ['categories', projectId] })
    },
  })

  // ── #35 magnitude: rate at apply (variant A) — the TEXT-CODING strip (#868 d) ──
  //
  // The fourth and last coding surface to rate. Mirrors the three workbenches
  // against THIS page's cache shape: `['text-data', …]` is an INFINITE query
  // whose entry is `{ pages: [{ texts: [...] }] }` (#844), and its key carries
  // eight filter params — so the patch is PREFIX-matched (`setQueriesData`) and
  // walks every page. The exact-match `setQueryData` form would write where
  // nothing reads (#800's rule, the query-key half).
  const codeMap = useMemo(() => {
    const map = new Map<number, Code>()
    codes.forEach(c => map.set(c.id, c))
    return map
  }, [codes])

  // `passage` is taken as the scale opens: a filter can take the answer out of the loaded list (#2221).
  const [ratingTarget, setRatingTarget] = useState<{ valueId: number; code: Code; passage: string | undefined } | null>(null)
  // 🔴 #1965 — an open strip belongs to the text it opened on, so a move to another list (a
  // column set or mode), another column (`[`, `]`, *Next column*, the picker) or another record
  // (By Record's *Next*, the record picker) closes it. Kept, a click rated R0002 from R0004's
  // page (driven 2026-12-13). Adjusted while rendering, as the selection's own reset above is.
  // By Record keys on the record the researcher CHOSE (`selectedRecordId`), never the one on
  // screen, so a filter dropping the rated text's record after an apply does not close it.
  const ratingPlaceKey = `${textsListKey}|${viewMode === 'by_record' ? selectedRecordId : activeColumnId}`
  const [ratingPlace, setRatingPlace] = useState(ratingPlaceKey)
  if (ratingPlace !== ratingPlaceKey) {
    setRatingPlace(ratingPlaceKey)
    setRatingTarget(null)
  }
  // #2221 — and to its answer: it closes when the researcher chooses another, in either view.
  const closeScale = useCallback(() => setRatingTarget(null), [])
  const { choose: chooseTexts } = useScaleClosesOnChoice({
    selectedIds: selectedValueIds, setSelectedIds: setSelectedValueIds,
    ratedId: ratingTarget?.valueId ?? null, closeScale,
  })
  const passageOf = useCallback((valueId: number) => {
    const c = comments.find(cm => cm.dataset_value_id === valueId)
    return c && ratedPassageWords(c.row_identifier || c.participant_name || `R${c.dataset_row_id}`, c.value_text)
  }, [comments])
  // #1112: the strip shows the LIVE code, so a scale saved while it is open
  // (and a rename) reaches it; the mount keys on the scale's signature so a
  // new step remounts it with a fresh cursor (`lib/rating-targets.ts`).
  const ratingCode = ratingTarget ? liveRatingCode(ratingTarget.code, codeMap) : null

  // The rating THIS coder holds on this response, read from the cache the chips
  // render from. `?? null`, never `|| null` — a stored 0 is a real rating.
  const currentMagnitude = useCallback(
    (valueId: number, codeId: number): number | null => {
      const c = comments.find(cm => cm.dataset_value_id === valueId)
      const entry = c?.applied_code_details.find(d => d.code_id === codeId && d.user_id === self)
      return entry?.magnitude ?? null
    },
    [comments, self],
  )

  const patchTextMagnitude = useCallback(
    (valueId: number, codeId: number, value: number | null) => {
      queryClient.setQueriesData<InfiniteData<TextCodingListResponse>>(
        { queryKey: ['text-data', projectId] },
        (old) => {
          if (!old?.pages) return old
          return {
            ...old,
            pages: old.pages.map(page => ({
              ...page,
              texts: page.texts.map(t => t.dataset_value_id !== valueId ? t : {
                ...t,
                applied_code_details: t.applied_code_details.map(d =>
                  d.code_id === codeId && d.user_id === self
                    ? { ...d, magnitude: value, magnitude_conflict: null }
                    : d,
                ),
              }),
            })),
          }
        },
      )
    },
    [queryClient, projectId, self],
  )

  /**
   * Optimistic rating + one server call, with two steps the sibling workbenches
   * do not need and this surface does:
   *
   * 1. ⚠️ **Cancel the in-flight settle first.** The APPLY path here does not
   *    paint optimistically — it invalidates `text-data` and lets the refetch
   *    bring the new application in. A rating committed while that refetch is
   *    still in flight would be painted, then OVERWRITTEN by a response that
   *    left the server before the rating did: the chip reads "not rated" over
   *    a rating the server has. `cancelQueries` closes the window.
   * 2. ⚠️ **Settle AFTER the write.** For the same reason the optimistic patch
   *    may find no entry to patch yet (the refetch it cancelled was carrying
   *    it), so the truth is refetched once the rating is stored. The document
   *    workbench skips this because its cache always holds the application
   *    (its apply paints); here one page refetch per rating is the cost the
   *    apply path already pays per apply.
   */
  const runOptimisticMagnitude = useCallback(
    async (valueId: number, codeId: number, value: number | null) => {
      await queryClient.cancelQueries({ queryKey: ['text-data', projectId] })
      const snapshots = queryClient.getQueriesData<InfiniteData<TextCodingListResponse>>({ queryKey: ['text-data', projectId] })
      patchTextMagnitude(valueId, codeId, value)
      try {
        await textCodingApi.setMagnitude(projectId, { dataset_value_id: valueId, code_id: codeId, magnitude: value })
        queryClient.invalidateQueries({ queryKey: ['text-data', projectId] })
        invalidateAfterRating(queryClient, projectId)   // #1425: α, the grid, the queue — elsewhere
      } catch (e) {
        for (const [key, data] of snapshots) queryClient.setQueryData(key, data)
        throw e  // `useHistory` toasts the server's own reason (a refused rating names why)
      }
    },
    [queryClient, projectId, patchTextMagnitude],
  )

  const commitMagnitude = useCallback((value: number) => {
    const target = ratingTarget
    if (!target) return
    const previous = currentMagnitude(target.valueId, target.code.id)
    setRatingTarget(null)
    // Undoable like every other coding mutation here; the inverse restores the
    // PREVIOUS value, which may legitimately be null (unrated) or 0.
    void history.execute({
      type: 'text_code_apply',
      description: `Rate "${target.code.name}"`,
      redo: () => runOptimisticMagnitude(target.valueId, target.code.id, value),
      undo: () => runOptimisticMagnitude(target.valueId, target.code.id, previous),
    })
  }, [ratingTarget, currentMagnitude, history, runOptimisticMagnitude])

  /** Open the strip for an application that ALREADY exists — the `r` verb and
   *  the row menu's "Rate …" item both land here (#868 e/f, on this surface). */
  const openRatingFor = useCallback((valueId: number, code: Code) => {
    if (!code.magnitude_scale) return
    setSelectedValueIds([valueId])
    setRatingTarget({ valueId, code, passage: passageOf(valueId) })
  }, [passageOf])

  /** The codes the ACTIVE coder may rate on one response, in chip order —
   *  derived ONCE (`lib/rating-targets.ts`) so the verb and the menu agree. */
  const ratableCodesForValue = useCallback((valueId: number): Code[] => {
    const c = comments.find(cm => cm.dataset_value_id === valueId)
    return ratableCodes(c?.applied_code_details, codeMap, self)
  }, [comments, codeMap, self])

  /** The same question for the keyboard, which acts on a SINGLE selected response. */
  const ratableForSelection = useCallback((): { valueId: number; codes: Code[] } | null => {
    if (selectedValueIds.length !== 1) return null
    return { valueId: selectedValueIds[0], codes: ratableCodesForValue(selectedValueIds[0]) }
  }, [selectedValueIds, ratableCodesForValue])

  // ── Code toggle handler ───────────────────────────────────────────────

  /** `only` names the texts to act on when the caller is not the selection —
   *  a row menu acts on ITS row (#1760 CW-9: it set the selection and then read
   *  the old one from this closure, so it coded the whole multi-selection and,
   *  with any text there lacking the code, never removed it beside its ✓). */
  const handleCodeToggle = useCallback(async (codeId: number, only?: number[]) => {
    const targets = only ?? selectedValueIds
    if (targets.length === 0) return
    const code = codeMap.get(codeId)

    // Check if the ACTIVE coder already applied the code to all selected (INV-6/#446):
    // toggling a code only a colleague applied must apply mine, not take remove.
    const allHave = targets.every(dvId => {
      const c = comments.find(cm => cm.dataset_value_id === dvId)
      return isCodeAppliedByActiveCoder(c?.applied_code_details, c?.applied_code_ids ?? [], codeId, self)
    })

    const settle = () => {
      queryClient.invalidateQueries({ queryKey: ['text-data', projectId] })
      queryClient.invalidateQueries({ queryKey: ['text-progress', projectId] })
      invalidateDerivedCounts(queryClient, projectId, { metrics: true })  // #450: cross-surface + text-coding metrics
    }

    if (allHave) {
      // #868 (f) on this surface: the rating is captured NOW, per response,
      // while the applications still exist, and the inverse re-applies WITH
      // it — per response whenever any was rated, because the bulk endpoint
      // carries no rating. `?? null`, never `||`: a stored 0 is a rating.
      const captured = new Map(targets.map(id => [id, currentMagnitude(id, codeId)] as const))
      const anyRated = [...captured.values()].some(v => v != null)
      await history.execute({
        type: 'text_code_remove',
        description: `Remove code from ${targets.length} text(s)`,
        redo: async () => {
          if (targets.length === 1) {
            await textCodingApi.removeCode(projectId, { dataset_value_id: targets[0], code_id: codeId })
          } else {
            await textCodingApi.bulkRemoveCode(projectId, { dataset_value_ids: targets, code_id: codeId })
          }
          settle()
        },
        undo: async () => {
          if (targets.length === 1 || anyRated) {
            await Promise.all(targets.map(id => textCodingApi.applyCode(
              projectId, { dataset_value_id: id, code_id: codeId, magnitude: captured.get(id) ?? null },
            )))
          } else {
            reportBulkOutcome(await textCodingApi.bulkCode(projectId, { dataset_value_ids: targets, code_id: codeId }))
          }
          settle()
        },
      })
    } else {
      // Apply to all (bulk).
      // #1028: captured NOW — the undo removes the code only from responses the
      // act put it on (it stripped one that already had it) and puts back any
      // code-set value the server reports it replaced (`lib/apply-undo.ts`).
      const single = targets.length === 1
      const capture = captureApply(
        codeId, targets,
        (id) => comments.find(cm => cm.dataset_value_id === id)?.applied_code_details,
        self,
      )
      let replaced: Replaced = new Map()
      const run = history.execute({
        type: 'text_code_apply',
        description: `Apply code to ${targets.length} text(s)`,
        redo: async () => {
          if (single) {
            replaced = replacedFromSingle(
              targets[0],
              await textCodingApi.applyCode(projectId, { dataset_value_id: targets[0], code_id: codeId }),
            )
          } else {
            const result = await textCodingApi.bulkCode(projectId, { dataset_value_ids: targets, code_id: codeId })
            reportBulkOutcome(result)
            replaced = replacedFromBulk(result)
          }
          settle()
        },
        undo: async () => {
          try {
            await runApplyUndo(
              planApplyUndo(capture, replaced), textUndoApi(projectId, single),
              (id) => codeMap.get(id)?.name ?? 'code',
            )
          } finally {
            settle()
          }
        },
      })
      // #35 variant A — a scaled code applied to ONE response opens its strip
      // straight away (not after the round trip), so the judgement is made with
      // the anchors on screen. `useHistory` serialises, so a rating committed
      // before the apply resolves waits for it. A multi-response apply opens no
      // strip: one rating standing in for several judgements is not a rating.
      if (targets.length === 1 && code?.magnitude_scale) {
        setRatingTarget({ valueId: targets[0], code, passage: passageOf(targets[0]) })
      }
      await run
    }

    setAnnouncement(allHave ? 'Code removed' : 'Code applied')
    setSavedIndicator(true)
    setTimeout(() => setSavedIndicator(false), 1500)
  }, [selectedValueIds, comments, projectId, history, queryClient, self, codeMap, currentMagnitude, passageOf])

  // ── Quote toggle ───────────────────────────────────────────────────────

  const handleQuoteToggle = useCallback(async (dvId: number) => {
    const comment = comments.find(c => c.dataset_value_id === dvId)
    const isCurrentlyQuoted = comment?.is_quoted ?? false
    const currentExcerptId = comment?.excerpt_id ?? null

    if (isCurrentlyQuoted && currentExcerptId) {
      // Unquote: delete the excerpt
      let lastExcerptId: number = currentExcerptId
      await history.execute({
        type: 'quote_delete',
        description: 'Unquote text',
        redo: async () => {
          await excerptsApi.delete(projectId, lastExcerptId)
          queryClient.invalidateQueries({ queryKey: ['text-data', projectId] })
          queryClient.invalidateQueries({ queryKey: ['excerpts-quoted', projectId] })
          setAnnouncement('Text unquoted')
        },
        undo: async () => {
          const excerpt = await excerptsApi.create(projectId, { dataset_value_id: dvId })
          lastExcerptId = excerpt.id
          queryClient.invalidateQueries({ queryKey: ['text-data', projectId] })
          queryClient.invalidateQueries({ queryKey: ['excerpts-quoted', projectId] })
        },
      })
    } else {
      // Quote: create an excerpt
      let createdExcerptId: number | null = null
      await history.execute({
        type: 'quote_create',
        description: 'Quote text',
        redo: async () => {
          const excerpt = await excerptsApi.create(projectId, { dataset_value_id: dvId })
          createdExcerptId = excerpt.id
          queryClient.invalidateQueries({ queryKey: ['text-data', projectId] })
          queryClient.invalidateQueries({ queryKey: ['excerpts-quoted', projectId] })
          setAnnouncement('Text quoted')
        },
        undo: async () => {
          if (createdExcerptId) {
            await excerptsApi.delete(projectId, createdExcerptId)
          }
          queryClient.invalidateQueries({ queryKey: ['text-data', projectId] })
          queryClient.invalidateQueries({ queryKey: ['excerpts-quoted', projectId] })
        },
      })
    }
  }, [projectId, comments, queryClient, history])

  // ── Bulk quote toggle ─────────────────────────────────────────────

  const handleBulkQuoteToggle = useCallback(async () => {
    if (selectedValueIds.length === 0) return

    const allQuoted = selectedValueIds.every(dvId => {
      const c = comments.find(cm => cm.dataset_value_id === dvId)
      return c?.is_quoted ?? false
    })
    const valueIds = [...selectedValueIds]

    if (allQuoted) {
      // Unquote all — collect current excerpt IDs
      const excerptIds: number[] = []
      for (const dvId of valueIds) {
        const c = comments.find(cm => cm.dataset_value_id === dvId)
        if (c?.excerpt_id) excerptIds.push(c.excerpt_id)
      }
      await history.execute({
        type: 'quote_delete',
        description: `Unquote ${valueIds.length} texts`,
        redo: async () => {
          for (const eid of excerptIds) {
            await excerptsApi.delete(projectId, eid)
          }
          queryClient.invalidateQueries({ queryKey: ['text-data', projectId] })
          queryClient.invalidateQueries({ queryKey: ['excerpts-quoted', projectId] })
        },
        undo: async () => {
          await excerptsApi.bulkCreate(projectId, valueIds.map(dvId => ({ dataset_value_id: dvId })))
          queryClient.invalidateQueries({ queryKey: ['text-data', projectId] })
          queryClient.invalidateQueries({ queryKey: ['excerpts-quoted', projectId] })
        },
      })
    } else {
      // Quote all
      await history.execute({
        type: 'quote_create',
        description: `Quote ${valueIds.length} texts`,
        redo: async () => {
          await excerptsApi.bulkCreate(projectId, valueIds.map(dvId => ({ dataset_value_id: dvId })))
          queryClient.invalidateQueries({ queryKey: ['text-data', projectId] })
          queryClient.invalidateQueries({ queryKey: ['excerpts-quoted', projectId] })
        },
        undo: async () => {
          // #844 scoping, 2026-08-27 — this undo DELETED NOTHING and announced
          // success, for two independent reasons either of which was fatal:
          //
          //  1. `getQueryData` is EXACT-match (the #800 rule). This query's real key
          //     was 8 elements then (9 since #1755 added the mode) — so a 2-element
          //     key matched nothing and returned undefined every time.
          //  2. It then read `.comments`; the response field is `texts`.
          //
          // Fixed with the PREFIX-matching pair, which also means the undo does not
          // have to restate a long key it cannot keep in step (#1755 proved it: the
          // key grew and this walk needed no change). `refetchQueries`
          // is awaited first because `redo` only INVALIDATED — without the await the
          // cache still holds the pre-quote rows, where every `excerpt_id` is null,
          // and the undo silently no-ops exactly as before.
          // ⚠️ #844: the cache entry is an INFINITE query now, so its shape is
          // `{ pages: [...] }` and the old `page?.texts` read would silently
          // yield nothing — resurrecting the exact "deleted nothing and
          // announced success" bug described above, through a third door.
          // `refetchQueries` refetches every loaded page, so the excerpt ids
          // this walk needs are present for every text the researcher could
          // have selected (selection can only come from a LOADED row).
          await queryClient.refetchQueries({ queryKey: ['text-data', projectId] })
          const excerptIdByValueId = new Map<number, number>()
          type QuotePage = { texts?: { dataset_value_id: number; excerpt_id: number | null }[] }
          for (const [, entry] of queryClient.getQueriesData<{ pages?: QuotePage[] }>(
            { queryKey: ['text-data', projectId] },
          )) {
            for (const page of entry?.pages ?? []) {
              for (const t of page?.texts ?? []) {
                if (t.excerpt_id != null) excerptIdByValueId.set(t.dataset_value_id, t.excerpt_id)
              }
            }
          }
          for (const dvId of valueIds) {
            // #1755 review: each column and mode is its own cache now, and an
            // inactive one is collected after five minutes — so a text whose quote
            // is not in any cache is asked for its whole quote by the server
            // (`whole-passage` returns the existing one), never skipped in silence.
            const excerptId = excerptIdByValueId.get(dvId)
              ?? (await excerptsApi.wholePassage(projectId, { dataset_value_id: dvId })).id
            await excerptsApi.delete(projectId, excerptId)
          }
          queryClient.invalidateQueries({ queryKey: ['text-data', projectId] })
          queryClient.invalidateQueries({ queryKey: ['excerpts-quoted', projectId] })
        },
      })
    }
    setAnnouncement(allQuoted ? 'Texts unquoted' : 'Texts quoted')
    setSavedIndicator(true)
    setTimeout(() => setSavedIndicator(false), 1500)
  }, [selectedValueIds, comments, projectId, history, queryClient])

  // ── Note deletion with undo ─────────────────────────────────────────

  // #1803 — the inverse restores the SAME note (`lib/text-note-delete-entry.ts`).
  const handleDeleteNote = useCallback(async (noteId: number) => {
    await history.execute(textNoteDeleteEntry(projectId, noteId, () => {
      queryClient.invalidateQueries({ queryKey: ['text-notes'] })
      queryClient.invalidateQueries({ queryKey: ['text-data', projectId] })
      queryClient.invalidateQueries({ queryKey: ['all-notes', projectId] })
    }))
  }, [projectId, history, queryClient])

  // ── Jump to next uncoded ─────────────────────────────────────────────

  const handleJumpToNextUncoded = useCallback(() => {
    // #1747: with no column, nothing loaded, or the previous filter's rows held,
    // there is no walk to report on — and "All texts are coded" was said here.
    if (focalColumnIds.length === 0) {
      // A saved selection not restored yet is not "choose one" (#961).
      toast(configAnswered ? 'Select a text column first.' : 'Your column selection is still loading.')
      return
    }
    if (textsLoad.status !== 'ready') {
      toast(textsLoad.status === 'failed' ? 'The texts could not be loaded.' : 'The texts are still loading.')
      return
    }
    if (updatingFilter) { toast('Still updating for the new filter.'); return }
    // By Record walks the records loaded WHOLE (#1755), so a jump lands on a card it can show.
    const searchPool = viewMode === 'by_text' ? filteredComments : recordModeComments
    // With nothing selected, By Record walks on from the record on screen, not
    // from the first record (the navigator clears the selection on every move).
    const currentIdx = selectedValueIds.length > 0
      ? searchPool.findIndex(c => c.dataset_value_id === selectedValueIds[selectedValueIds.length - 1])
      : viewMode === 'by_record'
        ? Math.max(searchPool.findIndex(c => c.dataset_row_id === currentRecordId), 0) - 1
        : -1
    // Search forward, wrapping around. Coder-aware (Track J · J1 item 3c): a comment
    // coded only by a hidden coder counts as uncoded-for-me; also uses the
    // non-universal definition (was bare applied_code_ids.length).
    for (let offset = 1; offset <= searchPool.length; offset++) {
      const idx = (currentIdx + offset + searchPool.length) % searchPool.length
      if (!isSegmentCodedVisible(searchPool[idx].applied_code_details, effectiveHidden, machineCoderIds)) {
        // #1755: By Record shows ONE record's card, so the jump opens the record
        // it landed in (ending a seek or a pending *Next*) — without it the
        // selection moved to a card not on screen and the next chord coded it
        // (#825's class, the record view's door).
        if (viewMode === 'by_record') chooseRecord(searchPool[idx].dataset_row_id)
        setSelectedValueIds([searchPool[idx].dataset_value_id])
        // #825: SCROLL, or the selection advances invisibly and the next chord
        // codes a record the researcher never saw (reproduced: `Curriculum
        // fidelity` landed on R0038, a row react-virtuoso had not rendered).
        // ⚠️ Only in By Text: `searchPool` is `filteredComments`, the exact array
        // `ByTextTable` virtualises, so the index means the same thing on both
        // sides. In By Record the table is not mounted and the ref is null.
        if (viewMode === 'by_text') byTextRef.current?.scrollToIndex(idx)
        setAnnouncement(`Jumped to uncoded text ${idx + 1}`)
        return
      }
    }
    // #1747: the claim is never wider than the walk — the loaded part of a
    // paged list, the part a filter shows, the one column on screen.
    const columnLabel = activeColumn?.column_name || activeColumn?.column_text
    toast(nothingUncodedMessage({
      units: { one: 'text', many: 'texts' },
      narrowedBy: textsNarrowed ? 'filter' : null,
      hiddenUncoded: null,
      unloaded: hasNextPage ? { loaded: searchPool.length, total: totalTexts } : null,
      where: viewMode === 'by_text' && focalColumnIds.length > 1 && columnLabel ? `in “${columnLabel}”` : null,
    }))
  }, [viewMode, filteredComments, recordModeComments, selectedValueIds, effectiveHidden, machineCoderIds,
      focalColumnIds.length, textsLoad.status, updatingFilter, textsNarrowed,
      activeColumn, hasNextPage, totalTexts, configAnswered, currentRecordId, chooseRecord])

  // ── Keyboard shortcuts ────────────────────────────────────────────────

  // Chord state is owned by useCodeChordShortcuts (wired after the handlers below).
  const [savedIndicator, setSavedIndicator] = useState(false)

  // Floating dialog state
  const [createCodeDialog, setCreateCodeDialog] = useState<{ position: FloatingCoords; valueIds: number[]; initialName?: string } | null>(null)
  const [createNoteDialog, setCreateNoteDialog] = useState<{ position: FloatingCoords; valueId: number } | null>(null)
  const [createNotePending, setCreateNotePending] = useState(false)

  // TextCodingView is the "misfit": it adopts only the chord + verbs layer of the shared
  // hook. ArrowUp/Down stay with ByTextTable; [ / ] cycling + analysis-tab suppression are
  // local concerns wired through extraKeys / the `enabled` flag (#388 P3.3).
  const { chordPrefix, pendingCategoryId } = useCodeChordShortcuts({
    enabled: activeTab === 'coding',
    codes,
    selectionCount: selectedValueIds.length,
    isEditing: false,
    arrowNavEnabled: false,
    onToggleCode: (code) => handleCodeToggle(code.id),
    onJumpUncoded: handleJumpToNextUncoded,
    onToggleQuote: handleBulkQuoteToggle,
    onCreateCode: () => {
      if (selectedValueIds.length === 0) return
      const coords = coordsFromElement(`text-${selectedValueIds[0]}`)
      setCreateCodeDialog({ position: coords, valueIds: [...selectedValueIds], initialName: selectionPrefill() })
    },
    onCreateNote: () => {
      if (selectedValueIds.length === 0) return
      const coords = coordsFromElement(`text-${selectedValueIds[0]}`)
      setCreateNoteDialog({ position: coords, valueId: selectedValueIds[0] })
    },
    onEditOrRename: () => {
      if (viewMode === 'by_text' && activeColumn) startEditingColumnName()
    },
    onArrowHorizontal: (dir) => {
      if (dir === 'right' && focusedPanel === 'main') { setFocusedPanel('codes'); return true }
      if (dir === 'left' && focusedPanel === 'codes') { setFocusedPanel('main'); return true }
      return false
    },
    extraKeys: {
      '[': () => {
        if (viewMode === 'by_text') { goToColumn(-1); return true }
        if (viewMode === 'by_record') { goToRecord(-1); return true }
        return false
      },
      ']': () => {
        if (viewMode === 'by_text') { goToColumn(1); return true }
        if (viewMode === 'by_record') { goToRecord(1); return true }
        return false
      },
      // #868 (d/e/f) — `r` re-opens the rating strip for an application that
      // already exists, the same verb the three workbenches carry. Returns
      // FALSE when there is nothing to rate, so the key falls through rather
      // than being swallowed; opens the FIRST ratable code, and the row menu
      // names each one.
      r: () => {
        const target = ratableForSelection()
        if (!target || target.codes.length === 0) return false
        openRatingFor(target.valueId, target.codes[0])
        return true
      },
    },
    onUndo: () => history.undo(),
    onRedo: () => history.redo(),
  })

  const pendingCategoryName =
    pendingCategoryId !== null ? codes.find(c => c.category_id === pendingCategoryId)?.category_name : null

  // ── Search debounce ──────────────────────────────────────────────────

  const handleSearchInput = useCallback((value: string) => {
    setSearchInput(value)
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current)
    searchTimerRef.current = setTimeout(() => setSearchText(value), 300)
  }, [])

  // Clean up timers on unmount
  useEffect(() => {
    return () => {
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current)
    }
  }, [])

  // ── Randomize ─────────────────────────────────────────────────────────
  // The seed persists in TextCodingConfig, so an order survives reload/re-open.
  // The pill opens a popover (enter / re-mint / clear a seed) instead of
  // click-to-clear, so a documented seed can be re-entered later (#486).

  const mintSeed = () => {
    const seed = Math.floor(Math.random() * 99998) + 2
    setRandomSeed(seed)
    setAnnouncement(`Randomized with seed ${seed}`)
  }

  const clearSeed = () => {
    setRandomSeed(null)
    setAnnouncement('Original order restored')
  }

  const applySeedDraft = () => {
    const parsed = Math.floor(Number(seedDraft))
    if (!Number.isFinite(parsed) || parsed < 1) return
    setRandomSeed(parsed)
    setAnnouncement(`Randomized with seed ${parsed}`)
    setSeedPopoverOpen(false)
  }

  // ── Derived ───────────────────────────────────────────────────────────

  const selectedComment = useMemo(() => {
    if (selectedValueIds.length !== 1) return null
    return comments.find(c => c.dataset_value_id === selectedValueIds[0]) ?? null
  }, [selectedValueIds, comments])

  // #1692 (D378): the panel marks a code applied only where the ACTIVE coder applied it, as the
  // other three panels do (#446's INV-6, `isCodeAppliedByActiveCoder`). The bare
  // `applied_code_ids` is every coder's (#441's rule forbids reading it here): with colleagues
  // shown it marked a colleague's code "applied", and the press — whose toggle already asks the
  // active coder (`allHave`) — applied the viewer's, so the mark never changed.
  const appliedCodeIds = useMemo(() => {
    if (selectedValueIds.length === 0) return []
    const mine = (c: (typeof comments)[number] | undefined) => new Set(
      (c?.applied_code_ids ?? []).filter(id =>
        isCodeAppliedByActiveCoder(c?.applied_code_details, c?.applied_code_ids ?? [], id, self)),
    )
    if (selectedValueIds.length === 1) return [...mine(selectedComment ?? undefined)]
    // Intersection of all selected
    const sets = selectedValueIds.map(dvId => mine(comments.find(cm => cm.dataset_value_id === dvId)))
    const first = sets[0]
    return [...first].filter(id => sets.every(s => s.has(id)))
  }, [selectedValueIds, comments, selectedComment, self])

  // ── Progress display ──────────────────────────────────────────────────

  const overallComments = progressData?.overall_texts ?? { coded: 0, total: 0 }
  const overallRecords = progressData?.overall_records ?? { coded: 0, total: 0 }
  const commentPct = overallComments.total > 0 ? Math.round(overallComments.coded / overallComments.total * 100) : 0
  // The server counts this page's texts, narrowed to the coder's own only while blind.
  const countScope: CountScope = blind ? 'blind' : 'all'
  const questions: FullyCodedSource[] = focalColumnIds.flatMap(id => {
    const column = columnLookup.get(id)
    if (!column) return []
    const counted = progressData?.by_column.find(c => c.column_id === id)
    return [{
      id,
      name: column.column_name || column.column_text,
      count: counted ? { coded: counted.coded, total: counted.total, scope: countScope } : null,
    }]
  })
  const recordPct = overallRecords.total > 0 ? Math.round(overallRecords.coded / overallRecords.total * 100) : 0

  // ── Render ────────────────────────────────────────────────────────────

  // #961 — this page used to open on "No text columns found in this project."
  // for as long as the column list took to answer (~3.4 s on a large survey),
  // and for good when it failed: `textColumns` is `[]` in both cases. Only an
  // ANSWERED empty list may say so. A saved selection that arrives first still
  // renders the workspace, as it always has — the texts load in parallel.
  if (focalColumnIds.length === 0 && columnsLoad.status !== 'ready') {
    return (
      <div className="h-full p-4">
        <LoadState
          load={columnsLoad}
          loadingLabel="Loading text columns…"
          failedTitle="The text columns could not be loaded."
          landingRef={mainViewTabRef}
        />
      </div>
    )
  }

  if (focalColumnIds.length === 0 && textColumns.length === 0) {
    return (
      <div className="h-full p-4">
        <div className="max-w-2xl mx-auto mt-8 text-center text-muted-foreground">
          <p>No text columns found in this project.</p>
          <p className="text-sm mt-2">Import a dataset with open-ended text columns to get started.</p>
        </div>
      </div>
    )
  }

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Screen reader announcements */}
      <div aria-live="polite" className="sr-only">{announcement}</div>

      {/* Header */}
      {/* #516: flex-wrap + the ml-auto tail group below — the toolbar previously
        * clipped its tail (Codebook button) at the 1280 minimum width. */}
      <div className="flex items-center gap-2 px-4 py-2 border-b bg-mm-surface shrink-0 flex-wrap">

        {/* #1921 — the way back to the data. The Data view's *Code Text* is one
          * click in, and this page offered no way out but the top bar's Data menu
          * or the browser's Back. The link names the dataset of the column ON
          * SCREEN and opens its Data view, so with questions from several
          * datasets it follows *Next column*. It renders once the column list has
          * answered: an absent link claims nothing, a placeholder would name the
          * wrong place. `Button asChild` makes ONE anchor (never `<Link><Button>`). */}
        {activeColumn && (
          <Button asChild variant="ghost" size="sm" className="shrink-0 h-7 px-2 text-xs">
            <Link
              to={dataViewPath(projectId, activeColumn.dataset_id)}
              aria-label={`Back to ${activeColumn.dataset_name} data`}
            >
              <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="max-w-[14rem] truncate">{activeColumn.dataset_name} data</span>
            </Link>
          </Button>
        )}

        {/* ── Stable tab toggles (always at left edge) ── */}

        {/* Main tab toggle — #1892: the house tablist (the `flex` wrapper blockifies
            its inline grid, as the hand-built list's `shrink-0` row was). Content-width
            tabs: at equal width this wrapping toolbar takes another line at 640 px
            (`tabWidth`'s docblock has the measurement; #880). */}
        <div className="flex shrink-0">
          <SegmentedControl<ActiveTab>
            tabWidth="content"
            options={MAIN_VIEW_OPTIONS}
            value={activeTab}
            onChange={tab => {
              setActiveTab(tab)
              setAnnouncement(tab === 'coding' ? 'Coding view active' : 'Cross-Analysis view active')
            }}
            ariaLabel="Main view"
            idPrefix="cv-tab"
            selectedTabRef={mainViewTabRef}
          />
        </div>

        {/* View mode toggle (coding only) — #1892, as above. An arrow key reaching
            *By Record* finds the selected text's record exactly as a click does. */}
        {activeTab === 'coding' && (
          <div className="flex shrink-0">
            <SegmentedControl<ViewMode>
              tabWidth="content"
              options={VIEW_MODE_OPTIONS}
              value={viewMode}
              onChange={mode => {
                if (mode === 'by_record' && viewMode === 'by_text' && selectedValueIds.length > 0) {
                  const c = comments.find(cm => cm.dataset_value_id === selectedValueIds[0])
                  // #1755: By Record's list is a different query — find the record
                  // there (bounded), then select this text in it.
                  if (c) {
                    setSelectedRecordId(c.dataset_row_id)
                    setSeek({ rowId: c.dataset_row_id, valueId: c.dataset_value_id, key: textsFiltersKey })
                  }
                }
                setViewMode(mode)
              }}
              ariaLabel="View mode"
              idPrefix="cv-mode"
            />
          </div>
        )}

        {/* ── Separator between mode toggles and contextual controls ── */}
        <div className="w-px h-5 bg-mm-border-subtle mx-1 shrink-0" />

        {/* ── Variable navigation (changes per mode) ── */}

        {/* Column nav (By Text mode only) */}
        {activeColumn && viewMode === 'by_text' && activeTab === 'coding' && (
          <div className="flex items-center gap-1 shrink-0">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => goToColumn(-1)}
              disabled={activeColumnIndex <= 0}
              aria-label="Previous column"
              title="Previous column"
              className="h-8 w-8 p-0"
            >
              <ChevronLeft className="w-4 h-4" />
            </Button>

            <Select
              value={String(activeColumnId)}
              onValueChange={v => { setActiveColumnId(Number(v)); setSelectedValueIds([]) }}
            >
              <SelectTrigger className="h-8 w-44 text-sm overflow-hidden" aria-label="Select text column to code">
                <span className="truncate block text-left">
                  {activeColumn?.column_name || activeColumn?.column_text || 'Select column'}
                </span>
              </SelectTrigger>
              <SelectContent>
                {focalColumnIds.map((colId, i) => {
                  const col = columnLookup.get(colId)
                  return (
                    <SelectItem key={colId} value={String(colId)}>
                      <span className="truncate block">{col?.column_name || col?.column_text || `Column ${i + 1}`}</span>
                    </SelectItem>
                  )
                })}
              </SelectContent>
            </Select>

            <Button
              variant="ghost"
              size="sm"
              onClick={() => goToColumn(1)}
              disabled={activeColumnIndex >= focalColumnIds.length - 1}
              aria-label="Next column"
              title="Next column"
              className="h-8 w-8 p-0"
            >
              <ChevronRight className="w-4 h-4" />
            </Button>

            <span className="text-xs text-muted-foreground font-mono tabular-nums shrink-0">
              {activeColumnIndex + 1} of {focalColumnIds.length}
            </span>
          </div>
        )}

        {/* Record nav (By Record mode only) */}
        {viewMode === 'by_record' && activeTab === 'coding' && records.length > 0 && (
          <div className="flex items-center gap-1 shrink-0">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => goToRecord(-1)}
              disabled={currentRecordIndex <= 0}
              aria-label="Previous record"
              title="Previous record"
              className="h-8 w-8 p-0"
            >
              <ChevronLeft className="w-4 h-4" />
            </Button>

            <Select
              value={currentRecordId !== null ? String(currentRecordId) : undefined}
              onValueChange={v => chooseRecord(Number(v))}
            >
              <SelectTrigger className="h-8 w-48 text-sm overflow-hidden" aria-label="Select record">
                <span className="truncate block text-left">
                  {records[currentRecordIndex]?.row_identifier ||
                   records[currentRecordIndex]?.participant_name ||
                   `Record ${currentRecordIndex + 1}`}
                </span>
              </SelectTrigger>
              <SelectContent>
                {records.map((r, i) => (
                  <SelectItem key={r.dataset_row_id} value={String(r.dataset_row_id)}>
                    {r.row_identifier || r.participant_name || `Record ${i + 1}`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Button
              variant="ghost"
              size="sm"
              onClick={() => goToRecord(1)}
              // #1755: the last LOADED record is not the last record while more can load.
              disabled={currentRecordIndex >= records.length - 1 && !hasNextPage}
              aria-label="Next record"
              title="Next record"
              className="h-8 w-8 p-0"
            >
              <ChevronRight className="w-4 h-4" />
            </Button>

            {/* #1755: the count is the selection's records, never the loaded ones —
                and none is stated while the previous filter's answer is held. */}
            <span className="text-xs text-muted-foreground font-mono tabular-nums shrink-0">
              {updatingFilter ? 'Updating…' : `${currentRecordIndex + 1} of ${totalRecords}`}
            </span>
            <span aria-live="polite" className="text-xs text-muted-foreground shrink-0">
              {recordNavStatus}
            </span>
          </div>
        )}

        {/* Inline column name editing (By Text mode) */}
        {activeColumn && viewMode === 'by_text' && activeTab === 'coding' && (
          isEditingColumnName ? (
            <Input
              ref={columnNameInputRef}
              value={columnNameDraft}
              onChange={e => setColumnNameDraft(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') { e.preventDefault(); saveColumnNameEdit() }
                if (e.key === 'Escape') { e.preventDefault(); setIsEditingColumnName(false) }
              }}
              onBlur={saveColumnNameEdit}
              className="h-7 text-sm font-medium max-w-[clamp(120px,40vw,600px)]"
              aria-label="Rename column"
              autoFocus
            />
          ) : (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  onClick={startEditingColumnName}
                  className="flex items-center gap-1.5 text-sm font-medium text-mm-text truncate max-w-[clamp(120px,40vw,600px)] group hover:text-mm-text-secondary transition-colors text-left"
                >
                  <span className="truncate">{activeColumn.column_name || activeColumn.column_text}</span>
                  <Pencil className="w-3 h-3 text-mm-text-faint opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom" align="start">
                <p>{activeColumn.column_name || activeColumn.column_text}</p>
                <p className="text-[10px] opacity-70 mt-0.5">Click to rename column</p>
              </TooltipContent>
            </Tooltip>
          )
        )}

        {/* Undo/Redo (coding only) */}
        {activeTab === 'coding' && (
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon"
              disabled={!history.canUndo}
              onClick={() => history.undo()}
              aria-label="Undo"
              title="Undo (Ctrl+Z)"
            >
              <Undo2 className="w-4 h-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              disabled={!history.canRedo}
              onClick={() => history.redo()}
              aria-label="Redo"
              title="Redo (Ctrl+Y)"
            >
              <Redo2 className="w-4 h-4" />
            </Button>
          </div>
        )}

        {/* Tail group (#516): one ml-auto unit so at narrow widths it wraps to its
          * own right-aligned row instead of individual controls clipping off-screen. */}
        <div className="flex items-center gap-2 ml-auto">

        {savedIndicator && (
          <span className="text-sm text-green-600 flex items-center gap-1">
            <Check className="w-4 h-4" />
            Saved
          </span>
        )}

        {/* Progress gauges, then the multi-coder controls.
          * #956 — the blind toggle and the coder badge used to render INSIDE
          * `progressData &&`, so whenever the count was loading or had failed
          * the page lost its only statement of blind state and its only way to
          * reveal. That included every Reveal press: blind is in the count's
          * query key, so the key changed, the data went undefined, and the
          * focused toggle unmounted under the keyboard user. The three sibling
          * workbenches never gated either control on data. */}
        <div className="flex items-center gap-4 text-xs empty:hidden">
        {/* #1629 — the texts gauge, and whether this coder has finished each question on
            screen. Mounted whatever the count is doing (#956): a mark does not rest on it. */}
        <FullyCodedButton
          projectId={projectId}
          type="dataset_column"
          sources={questions}
          count={progressData ? { ...overallComments, scope: countScope } : null}
          countNoun="texts "
          bar={(
            <span className="w-16 h-1.5 bg-mm-border-subtle rounded-full overflow-hidden">
              <span className="block h-full bg-emerald-500 rounded-full transition-all" style={{ width: `${commentPct}%` }} />
            </span>
          )}
          title={blind ? "Colleagues' coding is hidden (blind coding); other surfaces show all coders." : undefined}
          codes={codesData?.codes}
          onShowUncoded={activeTab === 'coding' ? handleJumpToNextUncoded : null}
        />
        {progressData ? (
          <>
            <div className="flex items-center gap-2" title={`${overallRecords.coded} of ${overallRecords.total} records coded${blind ? ' — colleagues hidden (blind coding); other surfaces show all coders' : ''}`}>
              <span className="text-muted-foreground">Records:</span>
              <span className="font-medium">{overallRecords.coded}/{overallRecords.total}</span>
              <div className="w-16 h-1.5 bg-mm-border-subtle rounded-full overflow-hidden" role="progressbar" aria-valuenow={recordPct} aria-valuemin={0} aria-valuemax={100} aria-label={`Records coded: ${recordPct}%`}>
                <div className="h-full bg-mm-blue rounded-full transition-all" style={{ width: `${recordPct}%` }} />
              </div>
            </div>
          </>
        ) : progressFailed ? (
          // #956 — say the count is missing rather than vanish, so an absent
          // gauge cannot read as "this layout has no progress". No Retry: the
          // failure is deterministic for this selection, and each attempt
          // freezes the server (see the query). Cause-free on purpose — the
          // sentence stays true whichever failure produced it.
          <span
            className="text-mm-text-muted whitespace-nowrap"
            title="Coding progress could not be counted for the selected columns. Your coding still saves."
          >
            Progress unavailable
            <span className="sr-only">: coding progress could not be counted for the selected columns. Your coding still saves.</span>
          </span>
        ) : null}
        {multiHumanCoder && <BlindModeToggle blind={blind} onToggle={toggleReveal} surface="text_workbench" />}
        <CoderCountBadge projectId={projectId} textColumnIds={focalColumnIds} enabled={multiCoder} withholding={withholding} />
        </div>

        {/* Codebook */}
        <Button variant="ghost" size="icon" onClick={openCodebook} title="Codebook" aria-label="Codebook">
          <BookOpen className="w-4 h-4" />
        </Button>

        </div>{/* end tail group (#516) */}
      </div>

      {/* Toolbar — adapts to active tab */}
      {activeTab === 'coding' ? (
        <div className="flex items-center gap-2 px-4 py-2 border-b bg-mm-surface shrink-0 flex-wrap">
          <TextCodingColumnPicker
            columns={textColumns}
            selectedColumnIds={focalColumnIds}
            onSelectionChange={setFocalColumnIds}
            onSwitchToRecordView={() => setViewMode('by_record')}
            {...treatAsEmptyProps}
          />

          {/* #830(e), the half that survived its own diagnosis. The entry read
              the base *n* as "only visible inside a dialog" — true, and it is
              the number every coding decision is measured against. It states
              itself on the toolbar now.

              ⚠️ The entry's OTHER half — "the view opens on an identifier
              column, and the view choosing it as the default focal column is
              the tool's" — is REFUTED. There is no default-selection code:
              `focalColumnIds` starts `[]` and is written only by the URL
              `?columns=` param, the saved config, or this picker; with none
              selected the view renders its empty state, not a wrong column. The
              `Student_ID` it opened on had been SAVED in that project's
              `TextCodingConfig` by an earlier session's debounced write. Adding
              a "prefer a column with prose" heuristic would have been a fix to
              a code path that does not exist, and it would have fought the
              saved config on every load. */}
          {/* #961 — summed from the column list, so before it answers this read
              "0/0 responded" beside a restored selection. Nothing, not a zero. */}
          {focalColumnIds.length > 0 && columnsLoad.status === 'ready' && (
            <span className="text-xs text-mm-text-muted tabular-nums">
              {codeableBase.nonEmpty}/{codeableBase.total} responded
            </span>
          )}

          {/* Context toggles (By Text only — By Record has built-in context sidebar) */}
          {viewMode === 'by_text' && (
            <>
              <div className="flex items-center gap-1 ml-2">
                {/* #1760 CW-16: offered where the dataset has none, each said
                    why and added an empty column — the mode arm now, since
                    the researcher can change it (a variable's type, another
                    text question). */}
                <Button
                  variant="ghost"
                  size="sm"
                  className={cn('text-xs gap-1', shownContext.demographics && 'bg-[hsl(var(--mm-ctx-demo))] text-[hsl(var(--mm-ctx-demo-text))]', MODE_DISABLED_CLASS)}
                  aria-pressed={shownContext.demographics}
                  // A blocked arm's reason is already in its name; as the
                  // button's title it would be read again as the description
                  // (#1261), so it rides the label's own hover instead.
                  title={hasDemographics === false
                    ? undefined
                    : shownContext.demographics
                      ? "Hide the record's demographic columns"
                      : "Show each record's demographic columns alongside its response"}
                  {...modeDisabledProps({
                    label: 'Demographics',
                    blockedReason: hasDemographics === false ? NO_DEMOGRAPHICS_REASON : null,
                    onActivate: () => setContextVisible(p => ({ ...p, demographics: !p.demographics })),
                  })}
                >
                  {shownContext.demographics ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                  <span title={hasDemographics === false ? NO_DEMOGRAPHICS_REASON : undefined}>Demographics</span>
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className={cn('text-xs gap-1', shownContext.otherComments && 'bg-[hsl(var(--mm-ctx-comments))] text-[hsl(var(--mm-ctx-comments-text))]', MODE_DISABLED_CLASS)}
                  aria-pressed={shownContext.otherComments}
                  title={hasOtherTexts === false
                    ? undefined
                    : shownContext.otherComments
                      ? "Hide the record's other open-text answers"
                      : "Show the record's other open-text answers (text columns besides the one you're coding)"}
                  {...modeDisabledProps({
                    label: 'Other texts',
                    blockedReason: hasOtherTexts === false ? NO_OTHER_TEXTS_REASON : null,
                    onActivate: () => setContextVisible(p => ({ ...p, otherComments: !p.otherComments })),
                  })}
                >
                  {shownContext.otherComments ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                  <span title={hasOtherTexts === false ? NO_OTHER_TEXTS_REASON : undefined}>Other texts</span>
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className={`text-xs gap-1 ${contextVisible.nonComments ? 'bg-[hsl(var(--mm-ctx-responses))] text-[hsl(var(--mm-ctx-responses-text))]' : ''}`}
                  onClick={() => setContextVisible(p => ({ ...p, nonComments: !p.nonComments }))}
                  aria-pressed={contextVisible.nonComments}
                  title={contextVisible.nonComments
                    ? "Hide the record's closed-ended answers"
                    : "Show the record's closed-ended answers (choices, numbers, scales)"}
                >
                  {contextVisible.nonComments ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                  Responses
                </Button>
              </div>

              <div className="w-px h-5 bg-mm-border-subtle mx-1" />
            </>
          )}

          {/* Search */}
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
            <Input
              placeholder="Search..."
              value={searchInput}
              onChange={e => handleSearchInput(e.target.value)}
              className="h-8 w-40 pl-8 text-sm border-orange-200 dark:border-orange-800 focus-visible:ring-orange-500"
              aria-label="Search responses"
              title="Search within the displayed responses"
            />
          </div>

          {/* Randomize (By Text only — the record list has no seeded order) */}
          {viewMode === 'by_text' && (
            randomSeed === null ? (
              <Button
                variant="ghost"
                size="sm"
                className="text-xs gap-1"
                onClick={mintSeed}
                title="Shuffle response order to reduce order effects while coding — the seed is saved so the order can be reproduced"
              >
                <Shuffle className="w-3.5 h-3.5" />
                Randomize
              </Button>
            ) : (
              <Popover
                open={seedPopoverOpen}
                onOpenChange={open => {
                  if (open) setSeedDraft(String(randomSeed))
                  setSeedPopoverOpen(open)
                }}
              >
                <PopoverTrigger asChild>
                  <Button
                    variant="secondary"
                    size="sm"
                    className="text-xs gap-1"
                    title={`Responses are shuffled with seed ${randomSeed} — click to change, enter, or clear the seed`}
                  >
                    <Shuffle className="w-3.5 h-3.5" />
                    Seed {randomSeed}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-64 p-3" align="start" aria-label="Randomization seed">
                  <p className="text-sm font-medium text-mm-text mb-1">Randomization seed</p>
                  <p className="text-xs text-mm-text-muted mb-2">
                    The same seed always reproduces the same order — enter one to
                    match a documented or colleague's order.
                  </p>
                  <div className="flex items-center gap-1.5">
                    <Input
                      type="number"
                      min={1}
                      value={seedDraft}
                      onChange={e => setSeedDraft(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); applySeedDraft() } }}
                      className="h-8 text-sm"
                      aria-label="Randomization seed"
                    />
                    <Button size="sm" className="h-8 text-xs" onClick={applySeedDraft}>
                      Apply
                    </Button>
                  </div>
                  <div className="flex items-center gap-1.5 mt-2">
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 text-xs gap-1"
                      onClick={() => { mintSeed(); setSeedPopoverOpen(false) }}
                    >
                      <Shuffle className="w-3 h-3" />
                      New seed
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 text-xs"
                      onClick={() => { clearSeed(); setSeedPopoverOpen(false) }}
                    >
                      Clear
                    </Button>
                  </div>
                </PopoverContent>
              </Popover>
            )
          )}

          {/* Hide empty */}
          <Button
            variant={hideEmpty ? 'secondary' : 'ghost'}
            size="sm"
            className="text-xs"
            onClick={() => setHideEmpty(!hideEmpty)}
            aria-pressed={hideEmpty}
            title={hideEmpty
              ? 'Empty responses are hidden — click to show them too'
              : 'Hide responses with no text'}
          >
            Hide empty
          </Button>

          {/* Quoted only */}
          <Button
            variant={quotedOnly ? 'secondary' : 'ghost'}
            size="sm"
            className="text-xs gap-1"
            onClick={() => setQuotedOnly(!quotedOnly)}
            aria-label={quotedOnly ? 'Show all responses' : 'Show only quoted responses'}
            aria-pressed={quotedOnly}
            title={quotedOnly
              ? 'Showing only responses with quoted excerpts — click to show all'
              : 'Show only responses with quoted excerpts'}
          >
            <Quote className={`w-3.5 h-3.5 ${quotedOnly ? 'fill-amber-400 text-amber-400' : ''}`} />
          </Button>

          {/* Per-coder visibility filter (Track J · J1, multi-coder only). Hidden while
              blind (DEC-G) — the reveal toggle subsumes it. */}
          {coders.length > 1 && !blind && (
            <CoderFilterPopover
              coders={coders}
              activeCoderId={user?.id ?? null}
              hidden={hiddenCoders}
              onChange={setHiddenCoders}
              activeCoderIds={coderCoverage.isLoaded ? coderCoverage.activeCoderIds : undefined}
              extraCoders={coderCoverage.extraCoders}
              showArchived={showArchivedCoders}
              onShowArchivedChange={setShowArchivedCoders}
            />
          )}

          <div className="flex-1" />

          {/* Export */}
          {/* #1530 D97/D98 (1.5.9): while blind mode withholds, each answer's codes are the
            * viewer's own and the server names the file `_coder-<name>`. It waits for the blind
            * state to settle (#964) — `aria-disabled` + the guard, never `disabled` — or a
            * single coder's file would be narrowed to her own rows on an unanswered roster. */}
          <Button
            variant="ghost"
            size="sm"
            className={`text-xs gap-1 ${blindSettled ? '' : MODE_DISABLED_CLASS}`}
            aria-disabled={!blindSettled || undefined}
            onClick={() => {
              if (!blindSettled) return
              void textCodingApi.exportCoded(projectId, {
                column_ids: columnIdsStr || undefined,
                coder_ids: withholding && self != null ? String(self) : undefined,
              })
            }}
            title="Download the selected columns' responses and codes as CSV"
          >
            <Download className="w-3.5 h-3.5" />
            Export
          </Button>
        </div>
      ) : (
        <div className="flex items-center gap-2 px-4 py-2 border-b bg-mm-surface shrink-0">
          {/* ⚠️ The ANALYSIS tab gets the same editor, deliberately: this is
              the tab whose every number is a denominator #519 routes through
              `treat_as_empty`, so it is at least as much the place to ask what
              counts as an answer as the coding tab is. */}
          <TextCodingColumnPicker
            columns={textColumns}
            selectedColumnIds={focalColumnIds}
            onSelectionChange={setFocalColumnIds}
            {...treatAsEmptyProps}
          />
          {configAnswered && (
            <span className="text-xs text-muted-foreground">
              {focalColumnIds.length} column{focalColumnIds.length !== 1 ? 's' : ''} selected
            </span>
          )}
        </div>
      )}

      {/* Main area */}
      <div className="flex-1 flex overflow-hidden">
        {activeTab === 'analysis' ? (
          /* Cross-Analysis panel */
          <div className="flex-1 overflow-y-auto" role="tabpanel" id="cv-panel-analysis" aria-labelledby="cv-tab-analysis">
            {focalColumnIds.length === 0 && !configAnswered ? (
              <LoadingNotice label="Loading your column selection…" />
            ) : focalColumnIds.length === 0 ? (
              <div className="flex items-center justify-center h-full text-muted-foreground text-sm">
                Select one or more text columns to use cross-analysis.
              </div>
            ) : (
              <CrossAnalysisPanel
                projectId={projectId}
                focalColumnIds={focalColumnIds}
                textColumns={textColumns}
              />
            )}
          </div>
        ) : (
          <>
            {/* Content */}
            <div className="flex-1 overflow-hidden flex flex-col" role="tabpanel" id="cv-panel-coding" aria-labelledby="cv-tab-coding">
              <div className="flex-1 min-h-0">
              {/* #961 — the saved selection arrives with the config, so until it
                  has answered "select a column" is an instruction to redo work
                  that is about to be restored. */}
              {focalColumnIds.length === 0 && !configAnswered ? (
                <LoadingNotice label="Loading your column selection…" />
              ) : focalColumnIds.length === 0 ? (
                <div className="flex items-center justify-center h-full text-muted-foreground text-sm">
                  Select one or more text columns to begin coding.
                </div>
              ) : viewMode === 'by_text' ? (
                <div className="flex flex-col h-full">
                  {/* #717: the container context for ByTextTable's sticky-relax
                      rule. It sits HERE, outside the Virtuoso scroller, on purpose —
                      `container-type: inline-size` applies size containment, and
                      #697 already found CSS perturbing the getBoundingClientRect
                      react-virtuoso measures. Containing an ancestor is safe;
                      containing the measured scroller is not. */}
                  <div
                    className={`flex-1 min-h-0 @container transition-opacity ${updatingFilter ? 'opacity-60' : ''}`}
                    aria-busy={updatingFilter || undefined}
                  >
                    <ByTextTable
                      ref={byTextRef}
                      comments={filteredComments}
                      textsLoad={textsLoad}
                      retryLandingRef={mainViewTabRef}
                      selectedValueIds={selectedValueIds}
                      onSelectionChange={chooseTexts}
                      onQuoteToggle={handleQuoteToggle}
                      onContextCodeApply={(dvId, codeId) => {
                        setSelectedValueIds([dvId])
                        handleCodeToggle(codeId, [dvId])
                      }}
                      onContextCreateCode={(coords) => {
                        setCreateCodeDialog({ position: coords, valueIds: [...selectedValueIds], initialName: selectionPrefill() })
                      }}
                      onContextCreateNote={(dvId, coords) => {
                        setCreateNoteDialog({ position: coords, valueId: dvId })
                      }}
                      onRateCode={openRatingFor}
                      ratableCodesFor={ratableCodesForValue}
                      contextVisible={shownContext}
                      focalColumnIds={activeColumnId ? [activeColumnId] : focalColumnIds}
                      projectId={projectId}
                      codes={codes}
                      hiddenCoderIds={effectiveHidden}
                      activeCoderId={self}
                      extraCoders={coderCoverage.extraCoders}
                      showArchived={chipShowArchived}
                      searchText={searchText}
                      onClearSearch={() => { setSearchInput(''); setSearchText('') }}
                      narrowed={textsNarrowed}
                      // #1755: the page IS the column on screen now, so its total is this table's.
                      totalRowCount={updatingFilter ? undefined : totalTexts}
                      // Not while the previous filter's rows are held: their next page
                      // belongs to a selection that is no longer asked for (#1038 i).
                      // `cancelRefetch: false` (#1755 review): an apply's re-read in
                      // flight is never cancelled for a next page.
                      onEndReached={() => { if (hasNextPage && !updatingFilter) void fetchNextPage({ cancelRefetch: false }) }}
                    />
                  </div>
                  <TextPagingStatus
                    loaded={comments.length}
                    total={totalTexts}
                    hasMore={!!hasNextPage}
                    isLoadingMore={isFetchingNextPage}
                    onLoadMore={() => void fetchNextPage({ cancelRefetch: false })}
                    loadFailed={commentsQuery.isFetchNextPageError}
                    updating={updatingFilter}
                  />
                </div>
              ) : (
                <ByRecordPanel
                  projectId={projectId}
                  // #1755: the records loaded whole, and the one the navigator names.
                  comments={recordModeComments}
                  // A first page holding less than one whole record is still loading,
                  // never "No records found."
                  textsLoad={records.length === 0 && hasMoreTexts && textsLoad.status === 'ready'
                    ? { ...textsLoad, status: 'loading' }
                    : textsLoad}
                  retryLandingRef={mainViewTabRef}
                  focalColumnIds={focalColumnIds}
                  selectedRecordId={currentRecordId}
                  codes={codes}
                  hiddenCoderIds={effectiveHidden}
                  activeCoderId={self}
                  extraCoders={coderCoverage.extraCoders}
                  showArchived={chipShowArchived}
                  selectedValueIds={selectedValueIds}
                  onSelectComment={(dvId) => {
                    // A text chosen on the card shown pins its record: a seek or a
                    // pending *Next* landing later must not move the view off it.
                    setSeek(null)
                    setAdvanceFrom(null)
                    if (currentRecordId !== null) setSelectedRecordId(currentRecordId)
                    chooseTexts([dvId])
                  }}
                  onQuoteToggle={handleQuoteToggle}
                  onContextCodeApply={(dvId, codeId) => {
                    setSelectedValueIds([dvId])
                    handleCodeToggle(codeId, [dvId])
                  }}
                  onContextCreateCode={(coords) => {
                    setCreateCodeDialog({ position: coords, valueIds: [...selectedValueIds], initialName: selectionPrefill() })
                  }}
                  onContextCreateNote={(dvId, coords) => {
                    setCreateNoteDialog({ position: coords, valueId: dvId })
                  }}
                  onRateCode={openRatingFor}
                  ratableCodesFor={ratableCodesForValue}
                />
              )}
              </div>
              {/*
                #35 / #868 (d) — the rating strip, mounted BELOW whichever view is
                showing and OUTSIDE both scrollers (#826: a conditional child
                inside a virtualised row risks the remount that drops focus to
                <body>). One mount serves By Text and By Record, keyed on the
                target (#870 c) so a second scaled apply remounts it with a fresh
                cursor and focus.
              */}
              {ratingTarget && ratingCode?.magnitude_scale && (
                // py-1, not py-2: the vertical budget at 640×360 is measured on
                // the document workbench at 85px for the whole control.
                <div className="border-t border-border bg-mm-surface px-3 py-1 shrink-0">
                  <MagnitudeStrip
                    key={`${ratingTarget.valueId}-${ratingTarget.code.id}-${scaleSignature(ratingCode.magnitude_scale)}`}
                    codeName={ratingCode.name}
                    scale={ratingCode.magnitude_scale}
                    value={currentMagnitude(ratingTarget.valueId, ratingTarget.code.id)}
                    passage={selectedValueIds.length === 1 && selectedValueIds[0] === ratingTarget.valueId
                      ? undefined : ratingTarget.passage}
                    onCommit={commitMagnitude}
                    onSkip={closeScale}
                  />
                </div>
              )}
            </div>

            {/* Right panels: CodePanel + NotesPanel + MemosPanel — fixed width
              (#565: the resizer never worked; removed) */}
            <div className={`relative border-l bg-mm-surface flex flex-col shrink-0 ${PANEL_RAIL_SCROLL} w-72`}>
              <CollapsiblePanel
                title="Codes"
                isCollapsed={panelStates.codes.collapsed}
                onToggle={() => setPanelStates(p => ({ ...p, codes: { collapsed: !p.codes.collapsed } }))}
                headerExtra={
                  <button
                    onClick={(e) => { e.stopPropagation(); handleJumpToNextUncoded() }}
                    className="inline-flex items-center gap-1 text-[10px] text-mm-text-muted hover:text-mm-text-secondary transition-colors"
                  >
                    Jump to uncoded
                    <SkipForward className="w-3 h-3" aria-hidden="true" />
                  </button>
                }
                className={panelStates.codes.collapsed ? '' : `flex-[2] ${PANEL_EXPANDED}`}
              >
                <PageErrorBoundary>
                  <TextCodePanel
                    codes={codes}
                    codesLoad={codesLoad}
                    categories={categories}
                    projectId={projectId}
                    appliedCodeIds={appliedCodeIds}
                    onToggleCode={(codeId) => handleCodeToggle(codeId)}
                    onCreateCode={(name) => createCodeMutation.mutate(name)}
                    selectedCount={selectedValueIds.length}
                    codeSets={
                      /* Row 48 — the fourth coding surface, and it keys on the
                         CELL rather than a segment; everything else about the
                         act is identical. SINGLE response only, for the reason
                         its three siblings carry. */
                      <CodeSetStrip
                        projectId={projectId}
                        target={
                          selectedValueIds.length === 1
                            ? { kind: 'text', datasetValueId: selectedValueIds[0] }
                            : null
                        }
                        appliedCodeDetails={
                          selectedValueIds.length === 1
                            ? comments.find(
                                cm => cm.dataset_value_id === selectedValueIds[0],
                              )?.applied_code_details
                            : undefined
                        }
                        activeCoderId={self}
                        codes={codes}
                        history={history}
                        onSettled={() => {
                          queryClient.invalidateQueries({ queryKey: ['text-data', projectId] })
                          queryClient.invalidateQueries({ queryKey: ['text-progress', projectId] })
                        }}
                      />
                    }
                    isFocused={focusedPanel === 'codes'}
                    onFocusChange={(f) => f && setFocusedPanel('codes')}
                  />
                </PageErrorBoundary>
              </CollapsiblePanel>
              <CollapsiblePanel
                title="Notes"
                isCollapsed={panelStates.notes.collapsed}
                onToggle={() => setPanelStates(p => ({ ...p, notes: { collapsed: !p.notes.collapsed } }))}
                className={panelStates.notes.collapsed ? '' : `flex-1 ${PANEL_EXPANDED}`}
              >
                <PageErrorBoundary>
                  <TextNotesPanel
                    projectId={projectId}
                    focalColumnIds={focalColumnIds}
                    selectedValueId={selectedValueIds.length === 1 ? selectedValueIds[0] : null}
                    onDeleteNote={handleDeleteNote}
                  />
                </PageErrorBoundary>
              </CollapsiblePanel>
              <CollapsiblePanel
                title="Memos"
                isCollapsed={panelStates.memos.collapsed}
                onToggle={() => setPanelStates(p => ({ ...p, memos: { collapsed: !p.memos.collapsed } }))}
                className={panelStates.memos.collapsed ? '' : `flex-1 ${PANEL_EXPANDED}`}
              >
                <PageErrorBoundary>
                  <MemoPanel
                    projectId={projectId}
                    entityType={null}
                    codes={codes}
                  />
                </PageErrorBoundary>
              </CollapsiblePanel>
            </div>
          </>
        )}
      </div>

      {/* Floating create code dialog */}
      {createCodeDialog && (
        <FloatingCreateCode
          categoriesLoad={categoriesLoad}
          position={createCodeDialog.position}
          projectId={projectId}
          initialName={createCodeDialog.initialName}
          categories={categories}
          onCreated={async (code) => {
            const valueIds = createCodeDialog.valueIds
            setCreateCodeDialog(null)

            if (valueIds.length === 0) return

            const invalidate = () => {
              queryClient.invalidateQueries({ queryKey: ['text-data', projectId] })
              queryClient.invalidateQueries({ queryKey: ['text-progress', projectId] })
              queryClient.invalidateQueries({ queryKey: ['codes', projectId] })
            }

            // Apply the new code to all selected texts in one undo entry
            history.execute({
              type: 'text_code_apply',
              description: `Apply code "${code.name}" to ${valueIds.length} text(s)`,
              redo: async () => {
                if (valueIds.length === 1) {
                  await textCodingApi.applyCode(projectId, { dataset_value_id: valueIds[0], code_id: code.id })
                } else {
                  reportBulkOutcome(await textCodingApi.bulkCode(projectId, { dataset_value_ids: valueIds, code_id: code.id }))
                }
                invalidate()
              },
              undo: async () => {
                if (valueIds.length === 1) {
                  await textCodingApi.removeCode(projectId, { dataset_value_id: valueIds[0], code_id: code.id })
                } else {
                  await textCodingApi.bulkRemoveCode(projectId, { dataset_value_ids: valueIds, code_id: code.id })
                }
                invalidate()
              },
            })
            toast.success(`Created "${code.name}" and applied to ${valueIds.length} comment${valueIds.length > 1 ? 's' : ''}`)
          }}
          onClose={() => setCreateCodeDialog(null)}
        />
      )}

      {/* Floating create note dialog */}
      {createNoteDialog && (
        <FloatingCreateNote
          position={createNoteDialog.position}
          isPending={createNotePending}
          onSubmit={async (content) => {
            setCreateNotePending(true)
            try {
              await textCodingApi.createNote(projectId, {
                dataset_value_id: createNoteDialog.valueId,
                content,
              })
              queryClient.invalidateQueries({ queryKey: ['text-notes'] })
              queryClient.invalidateQueries({ queryKey: ['text-data', projectId] })
              setCreateNoteDialog(null)
              setSelectedValueIds([createNoteDialog.valueId])
              setPanelStates(p => ({ ...p, notes: { collapsed: false } }))
              setFocusedPanel('notes')
            } finally {
              setCreateNotePending(false)
            }
          }}
          onClose={() => setCreateNoteDialog(null)}
        />
      )}

      {/* Chord indicator */}
      {chordPrefix !== null && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 bg-mm-surface border border-mm-border-medium rounded-lg px-4 py-2 shadow-lg z-50">
          <span className="text-sm font-mono text-mm-text">{chordPrefix}.</span>
          <span className="text-sm text-mm-text-muted ml-1">{pendingCategoryName ? `${pendingCategoryName} — press 1-9` : 'press 1-9 for code'}</span>
        </div>
      )}

      {/* Status bar */}
      <div className="px-4 py-1.5 border-t bg-mm-surface text-xs text-muted-foreground flex items-center gap-4 shrink-0">
        <span>{activeTab === 'analysis' ? 'Cross-Analysis' : viewMode === 'by_text' ? 'By Text' : 'By Record'}</span>
        {activeTab === 'coding' && randomSeed !== null && <span>Randomized · seed {randomSeed}</span>}
        {activeTab === 'coding' && selectedValueIds.length > 0 && <span>{selectedValueIds.length} selected</span>}
        <div className="flex-1" />
        {activeTab === 'coding' && (
          // #880 — the shortcut hint collapses below `md`. MEASURED at the 640×360
          // CSS viewport a 1280×720 window has at 200% zoom: it wraps to TWO lines
          // there and the status bar costs 45 px, while the coding tabpanel above it
          // is 9 px tall. `sr-only`, never `hidden` (#717) — it stays in the
          // accessibility tree, and it is redundant besides: every key it names is
          // in the Keyboard Shortcuts dialog. ⚠️ The hint is STATE-DEPENDENT
          // (`codeKeyHint`, #824) — do not replace it with a fixed string.
          <span className="opacity-60 sr-only md:not-sr-only">{codeKeyHint(codes)} · s: quote · c: create code · n: note · r: rate · j: next uncoded · []: {viewMode === 'by_text' ? 'prev/next column' : 'prev/next record'} · Ctrl+Z/Y: undo/redo</span>
        )}
      </div>
    </div>
  )
}
