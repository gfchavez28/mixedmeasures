import { useState, useRef, useEffect, useCallback, useMemo, useId } from 'react'
import { useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { LoadState } from '@/components/LoadStatus'
import { useListLoad } from '@/hooks/useListLoad'
import { Search, FileText, Tag, Users, StickyNote, MessageSquare, MessageCircle, Layers, Video, X, LoaderCircle, ChevronDown, Quote, ArrowUpRight, Table2, Columns3, NotebookPen } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'
import { dataViewPath, variableViewPath } from '@/lib/dataset-routes'
import { personPagePath } from '@/lib/person-page'
import { foundPerson, foundVariable, type FoundName } from '@/lib/search-names'
import {
  searchApi,
  type SearchEntityType,
  type SegmentSearchResult,
  type CodeSearchResult,
  type ConversationSearchResult,
  type NoteSearchResult,
  type MemoSearchResult,
  type DocumentSearchResult,
  type ObservationSearchResult,
  type TextSearchResult,
  type CanvasSearchResult,
  type ParticipantSearchResult,
  type DatasetSearchResult,
  type VariableSearchResult,
} from '@/lib/api'
import { getSpeakerInitials, getInitialsBadgeColors } from '@/lib/conversation-import-utils'
import { displayCountAfterLocalFilter } from '@/lib/search-display'
import { highlightParts, searchSnippet } from '@/lib/search-text'
import {
  canRouteNoteHit,
  canRouteSegmentHit,
  noteHitPath,
  segmentHitPath,
} from '@/lib/search-source'
import {
  type FilterCategory,
  SOURCE_FILTERS,
  ANNOTATION_FILTERS,
  ALL_FILTERS,
  DEFAULT_FILTERS,
  LAST_FILTER_HINT,
  QUOTABLE_FILTERS,
  QUOTED_ONLY_IDLE_HINT,
  filtersToBackendTypes,
} from '@/lib/search-filters'
import { MODE_DISABLED_CLASS } from '@/lib/mode-disabled'

interface SearchPopoverProps {
  open: boolean
  onClose: () => void
  projectId: number
  onOpenCodebook?: () => void
  onOpenMemos?: () => void
}

// All backend entity types (for prefix parsing)
const ALL_BACKEND_TYPES: SearchEntityType[] = ['codes', 'segments', 'documents', 'observations', 'text', 'canvases', 'notes', 'memos', 'conversations', 'participants', 'datasets', 'variables']
/**
 * The words an operator can name a kind by (`code:term`, `term -memos`): its name on the wire, or
 * one of it. Derived: a hand-kept list left out `text` and `canvas`, which the box itself completes.
 */
const KIND_BY_WORD = new Map<string, SearchEntityType>(ALL_BACKEND_TYPES.flatMap(
  (kind): [string, SearchEntityType][] => [[kind, kind], [kind === 'canvases' ? 'canvas' : kind.replace(/s$/, ''), kind]]))
const KIND_WORDS = [...KIND_BY_WORD.keys()].join('|')
const PREFIX_OPERATOR = new RegExp(`^(${KIND_WORDS}):(.+)$`, 'i')
/** Looks ahead for the space after it, which the next exclusion begins with. */
const EXCLUSION_OPERATOR = new RegExp(`\\s+-(${KIND_WORDS})(?=\\s|$)`, 'gi')
// ── Flat result item for keyboard nav ──

type FlatItemType = 'segment' | 'code' | 'conversation' | 'note' | 'memo' | 'document' | 'observation' | 'text' | 'canvas' | 'participant' | 'dataset' | 'variable'

type FlatResultItem =
  | { type: 'segment'; data: SegmentSearchResult }
  | { type: 'code'; data: CodeSearchResult }
  | { type: 'conversation'; data: ConversationSearchResult }
  | { type: 'note'; data: NoteSearchResult }
  | { type: 'memo'; data: MemoSearchResult }
  | { type: 'document'; data: DocumentSearchResult }
  | { type: 'observation'; data: ObservationSearchResult }
  | { type: 'text'; data: TextSearchResult }
  | { type: 'canvas'; data: CanvasSearchResult }
  | { type: 'participant'; data: ParticipantSearchResult }
  | { type: 'dataset'; data: DatasetSearchResult }
  | { type: 'variable'; data: VariableSearchResult }

function getItemId(item: FlatResultItem): string {
  return `search-result-${item.type}-${item.data.id}`
}

// ── Source badge pill ──

/**
 * The source pill on a segment/note row.
 *
 * ⚠️ **The light-mode text is `-800`, not `-600`, and that is a WCAG fix — do not
 * "restore" the lighter tone.** Measured 2026-08-09 against the built stylesheet
 * (Tailwind v4 OKLCH → sRGB, WCAG 2.x relative luminance), at `text-[10px]` where AA
 * demands **4.5:1** for normal-size text:
 *
 * | badge | was (`-600` on `-100`) | now (`-800` on `-100`) |
 * |-------|------------------------|------------------------|
 * | Conv  | **2.93:1 FAIL**        | 6.45:1 PASS            |
 * | Doc   | 4.68:1 pass            | 7.51:1 PASS            |
 * | Obs   | **3.25:1 FAIL**        | 6.69:1 PASS            |
 *
 * Two of the three shipped below AA. Only the LIGHT tone moved: dark mode already
 * passed (8.21 / 5.59 / 7.88, compositing the real `-900/30` tint over the dialog's
 * `hsl(230,10%,12%)`), and the hue is unchanged in both themes because these colours
 * are the entity identity — green/purple/teal match the TopRail tabs and clip bars.
 *
 * ⚠️ Neither contrast guard covers this: `contrast-matrix.test.ts` and
 * `chrome-contrast.test.ts` both parse `mm-*` tokens out of `index.css`, and these
 * are raw palette utilities. Same blind spot as #667 (3 of 16 code swatches) and
 * #699 (2 tokens of ~20) — an entity-palette sweep is worth filing.
 *
 * The visible text stays abbreviated so the pill does not crowd the row, while the
 * announced text is the whole word — "Document", not "Doc". Never focusable (the
 * #559 rule): a tab stop per row would cost every keyboard user N stops to reach
 * what the name already announces in browse mode.
 *
 * ⚠️ **`aria-hidden` + `sr-only`, deliberately NOT `role="img"` + `aria-label`** —
 * even though that is the shape the internal design notes names for static badges. Two reasons, and
 * the first is the one that decided it: `ChartFigure.test.tsx` is a fail-closed scan
 * banning `role="img"` anywhere in `src/` (#698 — it suppresses children, which
 * buries a chart's axis labels and values). It offers an ALLOWED escape hatch, and
 * taking it would have been the easy move; but an exemption is a small permanent
 * hole in a guard, and this needs none. Second, it announces BETTER: `role="img"`
 * reads "Document, image", while this reads plain "Document". The rule's actual
 * intent — named, not focusable — is fully satisfied.
 */
const SOURCE_BADGES: Record<string, { label: string; full: string; className: string }> = {
  document: {
    label: 'Doc',
    full: 'Document',
    className: 'bg-purple-100 text-purple-800 dark:bg-purple-900/30 dark:text-purple-400',
  },
  conversation: {
    label: 'Conv',
    full: 'Conversation',
    className: 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400',
  },
  observation: {
    // Teal = the observation accent (TopRail tab, clip bars).
    label: 'Obs',
    full: 'Observation',
    className: 'bg-teal-100 text-teal-800 dark:bg-teal-900/30 dark:text-teal-400',
  },
}

function SourceBadge({ sourceKind }: { sourceKind?: string }) {
  const badge = sourceKind ? SOURCE_BADGES[sourceKind] : undefined
  if (!badge) return null
  return (
    <span
      title={badge.full}
      className={`inline-flex px-1.5 py-0.5 rounded text-[10px] font-medium ${badge.className}`}
    >
      <span aria-hidden="true">{badge.label}</span>
      <span className="sr-only">{badge.full}</span>
    </span>
  )
}

export default function SearchPopover({
  open,
  onClose,
  projectId,
  onOpenCodebook,
  onOpenMemos,
}: SearchPopoverProps) {
  const navigate = useNavigate()
  const inputRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [selectedFilters, setSelectedFilters] = useState<FilterCategory[]>(DEFAULT_FILTERS)
  const [quotedOnly, setQuotedOnly] = useState(false)
  const [expandedType, setExpandedType] = useState<SearchEntityType | null>(null)
  const [focusedIndex, setFocusedIndex] = useState(-1)
  const [debouncedBackendTypes, setDebouncedBackendTypes] = useState<SearchEntityType[]>(() => filtersToBackendTypes(DEFAULT_FILTERS))
  const lastFilterHintId = useId()
  const quotedHintId = useId()
  const expandedHeadingId = useId()

  // Which sources are checked (for filtering displayed segment results) is decided
  // below, beside the operator it yields to (#1764 OT-8).

  // Reset state when closing
  const queryClient = useQueryClient()
  useEffect(() => {
    if (!open) {
      setQuery('')
      setDebouncedQuery('')
      setExpandedType(null)
      setFocusedIndex(-1)
      // Row 64: the answers go too. A person, a dataset or a variable may be renamed or gone before
      // the next search, and a kept answer would still offer the old name, leading to nobody. Here
      // and not in a list of the acts that change one: a list misses the next act.
      queryClient.removeQueries({ queryKey: ['search', projectId] })
    }
  }, [open, projectId, queryClient])

  // Auto-focus input on open
  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 100)
    }
  }, [open])

  // Reset focus when query changes
  useEffect(() => {
    setFocusedIndex(-1)
  }, [query])

  // Parse query for operators (prefix like "code:term" or exclusion like "term -memos")
  // #1764 OT-8: `keeps*` say whether an operator keeps that kind's PASSAGES. Only an
  // exclusion drops one (`term -documents` — the review noted its passages still listed,
  // because `segments` stays requested for the other two kinds); every other arm keeps all.
  // Decided HERE, as plain booleans: reading `parsedTypes` in the component for it made the
  // React Compiler give up on the display memos below (lint 5 → 8 warnings, measured).
  type ParsedQuery = {
    searchTerm: string; parsedTypes: SearchEntityType[] | null
    keepsConversations: boolean; keepsDocuments: boolean; keepsObservations: boolean
  }
  const parseQuery = (rawQuery: string): ParsedQuery => {
    const keepsAll = { keepsConversations: true, keepsDocuments: true, keepsObservations: true }
    const trimmed = rawQuery.trim()
    if (!trimmed) return { searchTerm: '', parsedTypes: null, ...keepsAll }

    const prefixMatch = trimmed.match(PREFIX_OPERATOR)
    if (prefixMatch) {
      const kind = KIND_BY_WORD.get(prefixMatch[1].toLowerCase())
      const searchTerm = prefixMatch[2].trim()
      if (kind && searchTerm.length > 0) {
        return { searchTerm, parsedTypes: [kind], ...keepsAll }
      }
    }

    const exclusions: SearchEntityType[] = []
    for (const match of trimmed.matchAll(EXCLUSION_OPERATOR)) {
      const kind = KIND_BY_WORD.get(match[1].toLowerCase())
      if (kind) exclusions.push(kind)
    }

    if (exclusions.length > 0) {
      const searchTerm = trimmed.replace(EXCLUSION_OPERATOR, '').trim()
      // #1764 OT-8: an exclusion takes away from EVERY kind, not from the ticks — the
      // filter row is hidden while an operator is typed, so the ticks are out of sight.
      const backendTypes = filtersToBackendTypes(ALL_FILTERS)
      const remainingTypes = backendTypes.filter(t => !exclusions.includes(t))
      if (remainingTypes.length > 0) {
        return {
          searchTerm, parsedTypes: remainingTypes,
          keepsConversations: !exclusions.includes('conversations'),
          keepsDocuments: !exclusions.includes('documents'),
          keepsObservations: !exclusions.includes('observations'),
        }
      }
    }

    return { searchTerm: trimmed, parsedTypes: null, ...keepsAll }
  }

  const {
    searchTerm: parsedSearchTerm, parsedTypes, keepsConversations, keepsDocuments, keepsObservations,
  } = parseQuery(query)
  const effectiveBackendTypes = parsedTypes || filtersToBackendTypes(selectedFilters)
  const hasOperator = parsedTypes !== null
  // #1764 OT-8: while an operator is typed the filter row is HIDDEN, so nothing in it may
  // narrow the search — the operator alone says what is searched (the banner names it).
  // Before, *Quoted only* and an unticked source still applied out of sight: "Searching
  // segments only" over an empty list.
  // #1764 OT-7: *Quoted only* narrows passages and survey answers, so it acts only while
  // one of those kinds is ticked; with only codes, notes or memos it changed nothing.
  const quotableKindTicked = selectedFilters.some(f => QUOTABLE_FILTERS.has(f))
  const effectiveQuotedOnly = quotedOnly && !hasOperator && quotableKindTicked
  // Under an operator a passage's kind is shown when the OPERATOR keeps it (`keeps*`, decided
  // in `parseQuery`), never by the hidden ticks. `=== true` is load-bearing for the React
  // Compiler: a bare property read off the parsed object counted as "may be mutated later",
  // and it skipped the display memos below (lint 5 → 8, measured); a comparison is a primitive.
  const showConvSegments = hasOperator ? keepsConversations === true : selectedFilters.includes('conversations')
  const showDocSegments = hasOperator ? keepsDocuments === true : selectedFilters.includes('documents')
  const showObsSegments = hasOperator ? keepsObservations === true : selectedFilters.includes('observations')

  // Debounce search
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(parsedSearchTerm)
      setDebouncedBackendTypes(effectiveBackendTypes)
    }, 300)
    return () => clearTimeout(timer)
  }, [parsedSearchTerm, effectiveBackendTypes])

  // Search query
  const searchQuery = useQuery({
    queryKey: ['search', projectId, debouncedQuery, debouncedBackendTypes.join(','), expandedType, effectiveQuotedOnly],
    queryFn: () => {
      const quoted = effectiveQuotedOnly ? true : undefined
      if (expandedType) {
        return searchApi.searchFullType(projectId, debouncedQuery, expandedType, quoted)
      }
      return searchApi.search(projectId, debouncedQuery, debouncedBackendTypes, 5, quoted)
    },
    enabled: open && debouncedQuery.length >= 2 && debouncedBackendTypes.length > 0,
    staleTime: 30000,
  })
  const { data: searchResults, isLoading, isFetching } = searchQuery
  /**
   * #963 Tier 3 — a settled failure fell through to *"No results for '…'"*,
   * which is a claim about the PROJECT: it says the researcher's own material
   * does not contain what they searched for. `isLoading` is
   * `isPending && isFetching`, so it went false as soon as the failure settled
   * and the sentence stood until the term was changed.
   *
   * ⚠️ The DISABLED case is decided by `showResults` below — the query is off
   * under two characters, and the popover says nothing at all then, which is
   * why the status is only consulted inside that gate.
   */
  const searchLoad = useListLoad(searchQuery)

  const toggleFilter = (filter: FilterCategory) => {
    // #1764 OT-9: the last ticked box refuses here, BEFORE anything else changes — the
    // review found `setExpandedType(null)` below still collapsing an expanded "All codes"
    // list on the refused press. The updater's own check stays for two presses in one tick.
    if (selectedFilters.length === 1 && selectedFilters[0] === filter) return
    setSelectedFilters(prev => {
      if (prev.includes(filter)) {
        if (prev.length === 1) return prev
        return prev.filter(f => f !== filter)
      }
      return [...prev, filter]
    })
    setExpandedType(null)
  }

  /**
   * One filter box. #1764 OT-9: the only box left ticked cannot be unticked (a search of
   * nothing is not a search — `toggleFilter`'s refusal is the load-bearing half), so it
   * says so: `aria-disabled` with `LAST_FILTER_HINT` as its description, which is also
   * shown beside the row. It stays focusable — the tab stop is the disclosure.
   */
  const renderFilterBox = (f: FilterCategory) => {
    const isLastTicked = selectedFilters.length === 1 && selectedFilters[0] === f
    return (
      <div key={f} className="flex items-center gap-1.5">
        <Checkbox
          id={`search-filter-${f}`}
          checked={selectedFilters.includes(f)}
          onCheckedChange={() => toggleFilter(f)}
          aria-disabled={isLastTicked || undefined}
          aria-describedby={isLastTicked ? lastFilterHintId : undefined}
          className={isLastTicked ? MODE_DISABLED_CLASS : undefined}
        />
        <Label htmlFor={`search-filter-${f}`} className="text-xs font-normal cursor-pointer capitalize">
          {f}
        </Label>
      </div>
    )
  }

  // ── Display-filtered results ──
  // Segments: filter by source_kind to match checked source checkboxes.
  // #507: keep the backend's honest total when the filter removed nothing —
  // items is CAPPED, so items.length is the cap, not the match count.
  const displaySegments = useMemo(() => {
    if (!searchResults?.segments) return null
    const fetched = searchResults.segments.items
    const items = fetched.filter(s => {
      // Fail closed on anything unroutable FIRST (#569): a row this build cannot
      // navigate must never render, and `canRouteSegmentHit` is the same authority
      // the click handler uses — so the two can no longer drift apart.
      if (!canRouteSegmentHit(s)) return false
      if (s.source_kind === 'conversation') return showConvSegments
      if (s.source_kind === 'document') return showDocSegments
      if (s.source_kind === 'observation') return showObsSegments
      return false
    })
    if (items.length === 0) return null
    return {
      count: displayCountAfterLocalFilter(searchResults.segments.count, fetched.length, items.length),
      items,
    }
  }, [searchResults?.segments, showConvSegments, showDocSegments, showObsSegments])

  // Notes: the same posture as segments — a kind this popover can't navigate must
  // not render a row that clicks through to /conversations/null. That is no longer
  // a hand-kept whitelist beside the router; it IS the router (#569), so a future
  // source kind is unrenderable until it is given a route.
  const displayNotes = useMemo(() => {
    if (!searchResults?.notes) return null
    const fetched = searchResults.notes.items
    const items = fetched.filter(canRouteNoteHit)
    if (items.length === 0) return null
    return {
      count: displayCountAfterLocalFilter(searchResults.notes.count, fetched.length, items.length),
      items,
    }
  }, [searchResults?.notes])

  // Comments: filter by is_quoted when quotedOnly is on
  const displayTexts = useMemo(() => {
    if (!searchResults?.text) return null
    if (!effectiveQuotedOnly) return searchResults.text
    const fetched = searchResults.text.items
    const items = fetched.filter(c => c.is_quoted)
    if (items.length === 0) return null
    return {
      count: displayCountAfterLocalFilter(searchResults.text.count, fetched.length, items.length),
      items,
    }
  }, [searchResults?.text, effectiveQuotedOnly])

  // Conversations/Documents name matches: suppress when quotedOnly (name matches aren't "quoted")
  const displayConversations = useMemo(() => {
    if (effectiveQuotedOnly) return null
    return searchResults?.conversations ?? null
  }, [searchResults?.conversations, effectiveQuotedOnly])

  // Observation name matches (the 4th name block, slab 4b) — same posture.
  const displayObservations = useMemo(() => {
    if (effectiveQuotedOnly) return null
    return searchResults?.observations ?? null
  }, [searchResults?.observations, effectiveQuotedOnly])

  const displayDocuments = useMemo(() => {
    if (effectiveQuotedOnly) return null
    return searchResults?.documents ?? null
  }, [searchResults?.documents, effectiveQuotedOnly])

  const displayCanvases = useMemo(() => {
    if (effectiveQuotedOnly) return null
    return searchResults?.canvases ?? null
  }, [searchResults?.canvases, effectiveQuotedOnly])

  // Row 64 — names too, so none of them is "quoted".
  const displayParticipants = useMemo(() => {
    if (effectiveQuotedOnly) return null
    return searchResults?.participants ?? null
  }, [searchResults?.participants, effectiveQuotedOnly])

  const displayDatasets = useMemo(() => {
    if (effectiveQuotedOnly) return null
    return searchResults?.datasets ?? null
  }, [searchResults?.datasets, effectiveQuotedOnly])

  const displayVariables = useMemo(() => {
    if (effectiveQuotedOnly) return null
    return searchResults?.variables ?? null
  }, [searchResults?.variables, effectiveQuotedOnly])

  const formatTime = (seconds: number | null): string => {
    if (seconds === null) return ''
    const mins = Math.floor(seconds / 60)
    const secs = Math.floor(seconds % 60)
    return `${mins}:${secs.toString().padStart(2, '0')}`
  }

  const truncate = (text: string, maxLength: number): string => {
    if (text.length <= maxLength) return text
    return text.slice(0, maxLength) + '...'
  }

  // #1920: both fold spacing as the server's answer search does, so an answer found
  // across a line break shows the match and marks it (`lib/search-text.ts`).
  const highlightMatch = (text: string, searchTerm: string): React.ReactNode =>
    highlightParts(text, searchTerm).map((part, i) =>
      part.match ? (
        <mark key={i} className="bg-[hsl(var(--mm-green)/0.25)] text-foreground rounded-sm px-0.5">
          {part.text}
        </mark>
      ) : (
        part.text
      ),
    )

  const getSnippet = searchSnippet

  const closeAndNavigate = useCallback((path: string) => {
    onClose()
    navigate(path)
  }, [onClose, navigate])

  const handleSegmentClick = (segment: SegmentSearchResult) => {
    // #569: routing lives in lib/search-source.ts so it is testable and so the
    // render filter above cannot disagree with it. A null path means "this build
    // cannot route that kind" — the row should not have rendered, so do nothing
    // rather than navigate somewhere wrong.
    const path = segmentHitPath(projectId, segment, parsedSearchTerm)
    if (path) closeAndNavigate(path)
  }

  const handleCodeClick = (_code: CodeSearchResult) => {
    onClose()
    onOpenCodebook?.()
  }

  // Secondary action on a code result: jump to the coded-content view in
  // Qualitative Analysis, filtered to this code. Same deep-link the codebook
  // "View all N segments" uses, so it lands on ContentByCode — which carries
  // the #454 blind-mode notice (an all-coder "N uses" can resolve to a
  // self-only view while blind, explained there rather than a silent empty).
  const handleViewCodeInAnalysis = (code: CodeSearchResult) => {
    closeAndNavigate(`/projects/${projectId}/analysis/qualitative?tab=content&contentMode=by-code&codes=${code.id}`)
  }

  const handleConversationClick = (conversation: ConversationSearchResult) => {
    closeAndNavigate(`/projects/${projectId}/conversations/${conversation.id}`)
  }

  const handleNoteClick = (note: NoteSearchResult) => {
    const path = noteHitPath(projectId, note)
    if (path) closeAndNavigate(path)
  }

  const handleMemoClick = (_memo: MemoSearchResult) => {
    onClose()
    onOpenMemos?.()
  }

  const handleDocumentClick = (doc: DocumentSearchResult) => {
    closeAndNavigate(`/projects/${projectId}/documents/${doc.id}`)
  }

  const handleObservationClick = (obs: ObservationSearchResult) => {
    closeAndNavigate(`/projects/${projectId}/observations/${obs.id}`)
  }

  /**
   * #834: land on the RECORD, in the Data view.
   *
   * This used to navigate to `…/datasets/text-coding?columns=N` — the column,
   * never the row. Measured live: the Text Coding list is deliberately shuffled
   * (it renders a seed), so the matched record was not merely unselected, it
   * was not on screen and its position was randomised. Search answered "which
   * record said this" and the click discarded the answer.
   *
   * The Data view is the destination because it is the only one that shows the
   * REST of that record — which is what someone searching for a remembered
   * quote is after. The grid resolves `row` to a page itself.
   *
   * ⚠️ The coding workflow is NOT lost, and deliberately does not cost a second
   * control here: the Data view's own `Code Text` button reaches Text Coding
   * for this dataset one click from where we land. A secondary button inside a
   * `role="option"` row would be nested interactive content and a tab stop per
   * hit (#771/#785) — real accessibility cost to duplicate an adjacent path.
   */
  const handleTextClick = (comment: TextSearchResult) => {
    closeAndNavigate(dataViewPath(projectId, comment.dataset_id, {
      rowId: comment.row_id,
      columnId: comment.column_id,
    }))
  }

  const handleCanvasClick = (result: CanvasSearchResult) => {
    closeAndNavigate(`/projects/${projectId}/analysis/canvas?canvas=${result.canvas_id}`)
  }

  const handleParticipantClick = (person: ParticipantSearchResult) => {
    closeAndNavigate(personPagePath(projectId, person.id))
  }

  const handleDatasetClick = (dataset: DatasetSearchResult) => {
    closeAndNavigate(dataViewPath(projectId, dataset.id))
  }

  const handleVariableClick = (variable: VariableSearchResult) => {
    closeAndNavigate(variableViewPath(projectId, variable.dataset_id, variable.id))
  }

  const handleShowAll = (type: SearchEntityType) => {
    setExpandedType(type)
    setFocusedIndex(-1)
  }
  const handleBackFromExpanded = () => {
    setExpandedType(null)
    setFocusedIndex(-1)
  }

  // Use display-filtered results for hasResults / counts
  const hasResults = !!(
    (displaySegments && displaySegments.count > 0) ||
    (searchResults?.codes?.count || 0) > 0 ||
    (displayConversations?.count || 0) > 0 ||
    (displayObservations?.count || 0) > 0 ||
    (displayNotes?.count || 0) > 0 ||
    (searchResults?.memos?.count || 0) > 0 ||
    (displayDocuments?.count || 0) > 0 ||
    (displayTexts?.count || 0) > 0 ||
    (displayCanvases?.count || 0) > 0 ||
    (displayParticipants?.count || 0) > 0 ||
    (displayDatasets?.count || 0) > 0 ||
    (displayVariables?.count || 0) > 0
  )

  const showResults = debouncedQuery.length >= 2

  // Build flat list of navigable result items (in render order)
  const flatItems: FlatResultItem[] = useMemo(() => {
    if (!searchResults || !hasResults) return []
    const items: FlatResultItem[] = []

    // Map SearchEntityType (plural) → FlatItemType (singular). Partial stays as
    // the fail-closed posture for a FUTURE wire type this popover can't render.
    const typeMap: Partial<Record<SearchEntityType, FlatItemType>> = {
      codes: 'code', segments: 'segment', documents: 'document', text: 'text',
      conversations: 'conversation', observations: 'observation',
      notes: 'note', memos: 'memo', canvases: 'canvas',
      participants: 'participant', datasets: 'dataset', variables: 'variable',
    }

    if (expandedType) {
      const flatType = typeMap[expandedType]
      if (!flatType) {
        // A wire type this popover can't render (fail-closed for future kinds).
      } else if (expandedType === 'segments' && displaySegments) {
        for (const item of displaySegments.items) items.push({ type: flatType, data: item } as FlatResultItem)
      } else if (expandedType === 'notes' && displayNotes) {
        for (const item of displayNotes.items) items.push({ type: flatType, data: item } as FlatResultItem)
      } else if (expandedType !== 'notes') {
        const resultSet = searchResults[expandedType]
        if (resultSet) {
          for (const item of resultSet.items) items.push({ type: flatType, data: item } as FlatResultItem)
        }
      }
    } else {
      if (searchResults.codes) for (const c of searchResults.codes.items) items.push({ type: 'code', data: c })
      if (displayParticipants) for (const p of displayParticipants.items) items.push({ type: 'participant', data: p })
      if (displaySegments) for (const s of displaySegments.items) items.push({ type: 'segment', data: s })
      if (displayDocuments) for (const d of displayDocuments.items) items.push({ type: 'document', data: d })
      if (displayDatasets) for (const d of displayDatasets.items) items.push({ type: 'dataset', data: d })
      if (displayVariables) for (const v of displayVariables.items) items.push({ type: 'variable', data: v })
      if (displayTexts) for (const c of displayTexts.items) items.push({ type: 'text', data: c })
      if (displayCanvases) for (const c of displayCanvases.items) items.push({ type: 'canvas', data: c })
      if (displayConversations) for (const c of displayConversations.items) items.push({ type: 'conversation', data: c })
      if (displayObservations) for (const o of displayObservations.items) items.push({ type: 'observation', data: o })
      if (displayNotes) for (const n of displayNotes.items) items.push({ type: 'note', data: n })
      if (searchResults.memos) for (const m of searchResults.memos.items) items.push({ type: 'memo', data: m })
    }
    return items
  }, [searchResults, hasResults, expandedType, displaySegments, displayNotes, displayTexts, displayConversations, displayObservations, displayDocuments, displayCanvases, displayParticipants, displayDatasets, displayVariables])

  // Total result count for footer
  const totalResultCount = useMemo(() => {
    if (!searchResults) return 0
    return (displaySegments?.count || 0) +
      (searchResults.codes?.count || 0) +
      (displayConversations?.count || 0) +
      (displayObservations?.count || 0) +
      (displayNotes?.count || 0) +
      (searchResults.memos?.count || 0) +
      (displayDocuments?.count || 0) +
      (displayTexts?.count || 0) +
      (displayCanvases?.count || 0) +
      (displayParticipants?.count || 0) +
      (displayDatasets?.count || 0) +
      (displayVariables?.count || 0)
  }, [searchResults, displaySegments, displayNotes, displayConversations, displayObservations, displayDocuments, displayTexts, displayCanvases, displayParticipants, displayDatasets, displayVariables])

  const activeTypeCount = useMemo(() => {
    if (!searchResults) return 0
    let count = 0
    if ((displaySegments?.count || 0) > 0) count++
    if ((searchResults.codes?.count || 0) > 0) count++
    if ((displayConversations?.count || 0) > 0) count++
    if ((displayObservations?.count || 0) > 0) count++
    if ((displayNotes?.count || 0) > 0) count++
    if ((searchResults.memos?.count || 0) > 0) count++
    if ((displayDocuments?.count || 0) > 0) count++
    if ((displayTexts?.count || 0) > 0) count++
    if ((displayCanvases?.count || 0) > 0) count++
    if ((displayParticipants?.count || 0) > 0) count++
    if ((displayDatasets?.count || 0) > 0) count++
    if ((displayVariables?.count || 0) > 0) count++
    return count
  }, [searchResults, displaySegments, displayNotes, displayConversations, displayObservations, displayDocuments, displayTexts, displayCanvases, displayParticipants, displayDatasets, displayVariables])

  // Activate the focused item
  const activateItem = useCallback((item: FlatResultItem) => {
    switch (item.type) {
      case 'segment': handleSegmentClick(item.data as SegmentSearchResult); break
      case 'code': handleCodeClick(item.data as CodeSearchResult); break
      case 'conversation': handleConversationClick(item.data as ConversationSearchResult); break
      case 'note': handleNoteClick(item.data as NoteSearchResult); break
      case 'memo': handleMemoClick(item.data as MemoSearchResult); break
      case 'document': handleDocumentClick(item.data as DocumentSearchResult); break
      case 'observation': handleObservationClick(item.data as ObservationSearchResult); break
      case 'text': handleTextClick(item.data as TextSearchResult); break
      case 'canvas': handleCanvasClick(item.data as CanvasSearchResult); break
      case 'participant': handleParticipantClick(item.data as ParticipantSearchResult); break
      case 'dataset': handleDatasetClick(item.data as DatasetSearchResult); break
      case 'variable': handleVariableClick(item.data as VariableSearchResult); break
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, parsedSearchTerm])

  // Scroll focused item into view
  useEffect(() => {
    if (focusedIndex < 0 || !flatItems[focusedIndex]) return
    const id = getItemId(flatItems[focusedIndex])
    const el = document.getElementById(id)
    el?.scrollIntoView({ block: 'nearest' })
  }, [focusedIndex, flatItems])

  // Ghost text suggestion
  const getGhostSuggestion = (): string => {
    const includeMatch = query.match(/^([a-z]+)$/i)
    if (includeMatch) {
      const partial = includeMatch[1].toLowerCase()
      for (const t of ALL_BACKEND_TYPES) {
        if (t.startsWith(partial) && t !== partial) return t.slice(partial.length) + ':'
        if (t.slice(0, -1) === partial) return 's:'
      }
    }
    const excludeMatch = query.match(/\s-([a-z]*)$/i)
    if (excludeMatch) {
      const partial = excludeMatch[1].toLowerCase()
      const alreadyExcluded = (query.match(/\s-([a-z]+)/gi) || []).slice(0, -1).map(m => {
        let t = m.trim().slice(1).toLowerCase()
        if (!t.endsWith('s')) t += 's'
        return t
      })
      for (const t of ALL_BACKEND_TYPES) {
        if (alreadyExcluded.includes(t)) continue
        if (t.startsWith(partial) && t !== partial) return t.slice(partial.length)
        if (partial && t.slice(0, -1).startsWith(partial)) return t.slice(partial.length)
      }
    }
    return ''
  }

  const ghostSuggestion = getGhostSuggestion()

  const handleInputKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Tab' && ghostSuggestion) {
      e.preventDefault()
      setQuery(query + ghostSuggestion)
      return
    }

    // Keyboard navigation
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (flatItems.length > 0) {
        setFocusedIndex(prev => Math.min(prev + 1, flatItems.length - 1))
      }
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      setFocusedIndex(prev => Math.max(prev - 1, -1))
      return
    }
    if (e.key === 'Enter' && focusedIndex >= 0 && flatItems[focusedIndex]) {
      e.preventDefault()
      const focused = flatItems[focusedIndex]
      // Shift+Enter on a code jumps to its coded content in Qualitative Analysis
      // (plain Enter still opens the codebook). Mirrors the "Analysis" button.
      if (e.shiftKey && focused.type === 'code') {
        handleViewCodeInAnalysis(focused.data as CodeSearchResult)
      } else {
        activateItem(focused)
      }
      return
    }
    if (e.key === 'Home' && flatItems.length > 0) {
      e.preventDefault()
      setFocusedIndex(0)
      return
    }
    if (e.key === 'End' && flatItems.length > 0) {
      e.preventDefault()
      setFocusedIndex(flatItems.length - 1)
      return
    }
    if (e.key === 'Escape' && focusedIndex >= 0) {
      e.preventDefault()
      setFocusedIndex(-1)
      inputRef.current?.focus()
      return
    }
  }

  const focusedItemId = focusedIndex >= 0 && flatItems[focusedIndex]
    ? getItemId(flatItems[focusedIndex])
    : undefined

  // ── Render helpers ──

  const renderResultButton = (item: FlatResultItem, globalIndex: number, children: React.ReactNode) => {
    const isFocused = focusedIndex === globalIndex
    const id = getItemId(item)
    return (
      <button
        key={id}
        id={id}
        role="option"
        aria-selected={isFocused}
        tabIndex={-1}
        className={`w-full text-left px-3 py-2 flex items-start gap-2 transition-colors outline-none ${
          isFocused ? 'bg-[hsl(var(--mm-green)/0.14)]' : 'hover:bg-[hsl(var(--mm-green)/0.08)]'
        }`}
        onClick={() => activateItem(item)}
        onMouseEnter={() => setFocusedIndex(globalIndex)}
      >
        {children}
      </button>
    )
  }

  // Track cumulative index across sections
  let globalIdx = 0

  const renderSegment = (segment: SegmentSearchResult, item: FlatResultItem) => {
    const idx = globalIdx++
    return renderResultButton(item, idx, <>
      {segment.is_quoted && <Quote className="w-3.5 h-3.5 text-amber-500 fill-amber-500 flex-shrink-0 mt-0.5" />}
      {segment.speaker_name && (
        <span className={`w-5 h-5 rounded-full text-[11px] font-semibold flex items-center justify-center ring-1 flex-shrink-0 mt-0.5 ${getInitialsBadgeColors(segment.is_facilitator)}`} title={segment.speaker_name}>
          {getSpeakerInitials(segment.speaker_name)}
        </span>
      )}
      <div className="flex-1 min-w-0">
        <p className="text-sm">{highlightMatch(getSnippet(segment.text, debouncedQuery), debouncedQuery)}</p>
        <p className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1.5">
          <SourceBadge sourceKind={segment.source_kind} />
          {segment.conversation_name}
          {segment.speaker_name && ` \u00b7 ${segment.speaker_name}`}
          {segment.start_time !== null && ` \u00b7 ${formatTime(segment.start_time)}`}
        </p>
      </div>
    </>)
  }

  const renderCode = (code: CodeSearchResult, item: FlatResultItem) => {
    const idx = globalIdx++
    const isFocused = focusedIndex === idx
    const id = getItemId(item)
    // The option button (codebook on click) + a sibling "Analysis" action.
    // Kept as siblings, NOT nested, so the listbox option stays a real button
    // and we don't nest interactives (invalid HTML / the #437 lesson).
    return (
      <div key={id} className="flex items-stretch">
        <button
          id={id}
          role="option"
          aria-selected={isFocused}
          tabIndex={-1}
          className={`flex-1 min-w-0 text-left px-3 py-2 flex items-start gap-2 transition-colors outline-none ${
            isFocused ? 'bg-[hsl(var(--mm-green)/0.14)]' : 'hover:bg-[hsl(var(--mm-green)/0.08)]'
          }`}
          onClick={() => activateItem(item)}
          onMouseEnter={() => setFocusedIndex(idx)}
        >
          <div className="flex-1 min-w-0">
            <p className="text-sm">{highlightMatch(code.name, debouncedQuery)}</p>
            {code.description && <p className="text-xs text-muted-foreground line-clamp-1">{highlightMatch(code.description, debouncedQuery)}</p>}
          </div>
          <span
            className="text-xs text-muted-foreground whitespace-nowrap"
            title="Times this code is applied — across segments and dataset responses, counting every coder"
          >
            {code.usage_count} use{code.usage_count === 1 ? '' : 's'}
          </span>
        </button>
        <button
          type="button"
          tabIndex={-1}
          onClick={() => handleViewCodeInAnalysis(code)}
          onMouseEnter={() => setFocusedIndex(idx)}
          title="View coded content in Qualitative Analysis"
          aria-label={`View "${code.name}" in Qualitative Analysis`}
          className="shrink-0 px-2.5 flex items-center gap-1 text-[11px] font-medium text-mm-green-text border-l border-border/50 hover:bg-[hsl(var(--mm-green)/0.12)] transition-colors outline-none"
        >
          <ArrowUpRight className="w-3.5 h-3.5" />
          Analysis
        </button>
      </div>
    )
  }

  const renderConversation = (conv: ConversationSearchResult, item: FlatResultItem) => {
    const idx = globalIdx++
    return renderResultButton(item, idx, <>
      <div className="flex-1 min-w-0">
        <p className="text-sm">{highlightMatch(conv.name, debouncedQuery)}</p>
        {conv.subject_id && <p className="text-xs text-muted-foreground">Subject: {highlightMatch(conv.subject_id, debouncedQuery)}</p>}
      </div>
      <span className="text-xs text-muted-foreground">{conv.segment_count} segments</span>
    </>)
  }

  const renderNote = (note: NoteSearchResult, item: FlatResultItem) => {
    const idx = globalIdx++
    return renderResultButton(item, idx, <>
      <div className="flex-1 min-w-0">
        <p className="text-sm">{highlightMatch(getSnippet(note.content, debouncedQuery), debouncedQuery)}</p>
        <p className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1.5">
          <SourceBadge sourceKind={note.source_kind} />
          {note.conversation_name}
          {note.segment_text_preview && ` \u00b7 "${truncate(note.segment_text_preview, 30)}"`}
        </p>
      </div>
    </>)
  }

  const renderMemo = (memo: MemoSearchResult, item: FlatResultItem) => {
    const idx = globalIdx++
    return renderResultButton(item, idx, <>
      <div className="flex-1 min-w-0">
        <p className="text-sm">{highlightMatch(getSnippet(memo.content, debouncedQuery), debouncedQuery)}</p>
        <p className="text-xs text-muted-foreground mt-0.5">
          M-{memo.numeric_id}
          {memo.entity_name ? ` \u00b7 ${memo.entity_type}: ${memo.entity_name}` : ' \u00b7 Project-wide'}
        </p>
      </div>
    </>)
  }

  const renderDocument = (doc: DocumentSearchResult, item: FlatResultItem) => {
    const idx = globalIdx++
    return renderResultButton(item, idx, <>
      <div className="flex-1 min-w-0">
        <p className="text-sm">{highlightMatch(doc.name, debouncedQuery)}</p>
        <p className="text-xs text-muted-foreground mt-0.5">
          {doc.segment_count} segments
          {doc.source_format && ` \u00b7 ${doc.source_format.toUpperCase()}`}
        </p>
      </div>
    </>)
  }

  const renderObservation = (obs: ObservationSearchResult, item: FlatResultItem) => {
    const idx = globalIdx++
    return renderResultButton(item, idx, <>
      <div className="flex-1 min-w-0">
        <p className="text-sm">{highlightMatch(obs.name, debouncedQuery)}</p>
        <p className="text-xs text-muted-foreground mt-0.5">
          {obs.segment_count} clip{obs.segment_count === 1 ? '' : 's'}
          {obs.has_media && ' · recording attached'}
        </p>
      </div>
    </>)
  }

  const renderComment = (comment: TextSearchResult, item: FlatResultItem) => {
    const idx = globalIdx++
    return renderResultButton(item, idx, <>
      {comment.is_quoted && <Quote className="w-3.5 h-3.5 text-amber-500 fill-amber-500 flex-shrink-0 mt-0.5" />}
      <div className="flex-1 min-w-0">
        <p className="text-sm">{highlightMatch(getSnippet(comment.value_text, debouncedQuery), debouncedQuery)}</p>
        <p className="text-xs text-muted-foreground mt-0.5">
          {comment.dataset_name}
          {` \u00b7 ${comment.column_name}`}
          {comment.row_identifier && ` \u00b7 ${comment.row_identifier}`}
          {comment.applied_code_count > 0 && ` \u00b7 ${comment.applied_code_count} codes`}
        </p>
      </div>
    </>)
  }

  const renderCanvas = (result: CanvasSearchResult, item: FlatResultItem) => {
    const idx = globalIdx++
    return renderResultButton(item, idx, <>
      <div className="flex-1 min-w-0">
        <p className="text-sm">{highlightMatch(getSnippet(result.match_text, debouncedQuery), debouncedQuery)}</p>
        <p className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1.5">
          <span className={`inline-flex px-1.5 py-0.5 rounded text-[10px] font-medium ${
            result.match_type === 'theme'
              ? 'bg-violet-100 text-violet-600 dark:bg-violet-900/30 dark:text-violet-400'
              : 'bg-mm-blue/12 text-mm-blue-text'
          }`}>
            {result.match_type === 'theme' ? 'Theme' : 'Content'}
          </span>
          {result.canvas_name}
          {result.theme_name && ` \u00b7 ${result.theme_name}`}
        </p>
      </div>
    </>)
  }

  /** Row 64 — a thing found by its name: the name, the others it goes by, and one plain fact. */
  const renderNamed = (found: FoundName, item: FlatResultItem, fact?: string) => {
    const idx = globalIdx++
    return renderResultButton(item, idx, <>
      <div className="flex-1 min-w-0">
        <p className="text-sm [overflow-wrap:anywhere]">{highlightMatch(getSnippet(found.title, debouncedQuery), debouncedQuery)}</p>
        {(found.details.length > 0 || fact) && (
          <p className="text-xs text-muted-foreground mt-0.5 [overflow-wrap:anywhere]">
            {found.details.map((detail, i) => (
              <span key={i}>{i > 0 && ' \u00b7 '}{highlightMatch(getSnippet(detail, debouncedQuery), debouncedQuery)}</span>
            ))}
            {fact && `${found.details.length > 0 ? ' \u00b7 ' : ''}${fact}`}
          </p>
        )}
      </div>
    </>)
  }
  const renderParticipant = (person: ParticipantSearchResult, item: FlatResultItem) =>
    renderNamed(foundPerson(person), item)
  const renderDataset = (dataset: DatasetSearchResult, item: FlatResultItem) =>
    renderNamed({ title: dataset.name, details: [] }, item,
      `${countOf(dataset.row_count, 'record')} \u00b7 ${countOf(dataset.column_count, 'variable')}`)
  const renderVariable = (variable: VariableSearchResult, item: FlatResultItem) =>
    renderNamed(foundVariable(variable, debouncedQuery), item, variable.dataset_name)

  // The expanded list is capped by the server; it says so rather than calling part of it "all".
  const expandedSet = expandedType === 'segments' ? displaySegments
    : expandedType ? searchResults?.[expandedType] ?? null : null

  // Reset globalIdx before every render
  globalIdx = 0

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent
        className="sm:max-w-[560px] p-0 gap-0 overflow-hidden bg-white dark:bg-[hsl(230,10%,12%)] [&>button:last-child]:hidden"
        aria-label="Search this project"
      >
        <DialogTitle className="sr-only">Search this project</DialogTitle>
        <DialogDescription className="sr-only">Search across conversations, documents, observations, datasets with their variables and open-text responses, participants, canvases, codes, notes and memos</DialogDescription>

        {/* Search input */}
        <div className="p-3 border-b bg-[hsl(var(--mm-green)/0.08)]">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            {/* Ghost text overlay */}
            <div className="absolute inset-0 flex items-center pl-9 pr-8 pointer-events-none">
              <span className="text-sm text-transparent">{query}</span>
              <span className="text-sm text-muted-foreground/50">{ghostSuggestion}</span>
            </div>
            <Input
              ref={inputRef}
              type="text"
              placeholder="Search transcripts, people, variables, codes..."
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setExpandedType(null)
              }}
              onKeyDown={handleInputKeyDown}
              role="combobox"
              aria-expanded={showResults && hasResults}
              aria-controls="search-results-list"
              aria-activedescendant={focusedItemId}
              aria-label="Search this project"
              className="pl-9 pr-8 border-0 shadow-none focus-visible:ring-0 bg-transparent"
            />
            {query && (
              <button
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                onClick={() => {
                  setQuery('')
                  setDebouncedQuery('')
                  inputRef.current?.focus()
                }}
                aria-label="Clear search"
              >
                <X className="w-4 h-4" />
              </button>
            )}
            {(isLoading || isFetching) && debouncedQuery.length >= 2 && (
              <LoaderCircle className="absolute right-8 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground animate-spin" />
            )}
          </div>

          {/* Filter checkboxes */}
          <div className="flex items-center gap-2 mt-2 text-sm flex-wrap">
            {hasOperator && query.length >= 2 && (
              <span className="text-xs text-mm-green-text">
                Searching {effectiveBackendTypes.join(', ')} only
              </span>
            )}
            {!hasOperator && (
              <>
                {/* Sources cluster */}
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2" role="group" aria-label="Filter by source">
                  {SOURCE_FILTERS.map(renderFilterBox)}
                </div>

                {/* Annotations cluster: a line of its own at the window's full width, so no rule before it */}
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2" role="group" aria-label="Filter by annotation">
                  {ANNOTATION_FILTERS.map(renderFilterBox)}
                </div>

                <div className="w-px h-4 bg-mm-border-subtle" />

                {/* Quoted modifier — #1764 OT-7: off, and saying why, while no kind it
                    narrows is ticked (a precondition beside it, so native `disabled`). */}
                <div className="flex items-center gap-1.5">
                  <Checkbox
                    id="search-filter-quoted"
                    checked={quotedOnly && quotableKindTicked}
                    disabled={!quotableKindTicked}
                    aria-describedby={quotableKindTicked ? undefined : quotedHintId}
                    onCheckedChange={() => setQuotedOnly(!quotedOnly)}
                  />
                  <Label htmlFor="search-filter-quoted" className={`text-xs font-normal flex items-center gap-1 ${quotableKindTicked ? 'cursor-pointer' : 'text-mm-text-muted'}`}>
                    <Quote className="w-3 h-3 text-amber-500 fill-amber-500" />
                    Quoted only
                  </Label>
                </div>
                {!quotableKindTicked && (
                  <span id={quotedHintId} className="text-xs text-mm-text-muted">{QUOTED_ONLY_IDLE_HINT}</span>
                )}
                {selectedFilters.length === 1 && (
                  <span id={lastFilterHintId} className="text-xs text-mm-text-muted">{LAST_FILTER_HINT}</span>
                )}
              </>
            )}
            {ghostSuggestion && (
              <span className="ml-auto text-xs text-muted-foreground">Tab to complete</span>
            )}
          </div>
        </div>

        {/* Results area. It gives way in a short window: at 640×360 the 400 px list stood the box
            being typed in 92 px above the top edge (#1194's class, driven). 11rem is what is not the
            list, two rows of boxes and the footer, with a margin. */}
        <div
          id="search-results-list"
          className="max-h-[min(400px,calc(100dvh-11rem))] overflow-y-auto"
          role="listbox"
          aria-label="Search results"
          aria-busy={searchLoad.status === 'loading'}
        >
          {showResults && searchLoad.status !== 'ready' && (
            <LoadState
              load={searchLoad}
              loadingLabel="Searching…"
              failedTitle="The search could not be run."
              size="panel"
            />
          )}

          {showResults && searchLoad.status === 'ready' && !hasResults && (
            <div className="p-6 text-center text-muted-foreground text-sm">
              No results for &ldquo;{debouncedQuery}&rdquo;
            </div>
          )}

          {showResults && hasResults && !expandedType && (() => {
            globalIdx = 0
            return (
              <div className="divide-y divide-border">
                {/* Codes */}
                {searchResults!.codes && searchResults!.codes.count > 0 && (
                  <ResultSection
                    title="Codes" icon={<Tag className="w-4 h-4" />}
                    count={searchResults!.codes.count} showingCount={searchResults!.codes.items.length}
                    onShowAll={() => handleShowAll('codes')}
                  >
                    {searchResults!.codes.items.map((code) => {
                      const item: FlatResultItem = { type: 'code', data: code }
                      return renderCode(code, item)
                    })}
                  </ResultSection>
                )}

                {/* Participants (row 64): above the material, because a name is typed to find its person */}
                {displayParticipants && displayParticipants.count > 0 && (
                  <ResultSection
                    title="Participants" icon={<Users className="w-4 h-4" />}
                    count={displayParticipants.count} showingCount={displayParticipants.items.length}
                    onShowAll={() => handleShowAll('participants')}
                  >
                    {displayParticipants.items.map(person =>
                      renderParticipant(person, { type: 'participant', data: person }))}
                  </ResultSection>
                )}

                {/* Segments (display-filtered) */}
                {displaySegments && displaySegments.count > 0 && (
                  <ResultSection
                    title="Segments" icon={<FileText className="w-4 h-4" />}
                    count={displaySegments.count} showingCount={displaySegments.items.length}
                    onShowAll={() => handleShowAll('segments')}
                  >
                    {displaySegments.items.map((segment) => {
                      const item: FlatResultItem = { type: 'segment', data: segment }
                      return renderSegment(segment, item)
                    })}
                  </ResultSection>
                )}

                {/* Documents */}
                {displayDocuments && displayDocuments.count > 0 && (
                  <ResultSection
                    title="Documents" icon={<FileText className="w-4 h-4" />}
                    count={displayDocuments.count} showingCount={displayDocuments.items.length}
                    onShowAll={() => handleShowAll('documents')}
                  >
                    {displayDocuments.items.map((doc) => {
                      const item: FlatResultItem = { type: 'document', data: doc }
                      return renderDocument(doc, item)
                    })}
                  </ResultSection>
                )}

                {/* Datasets, then variables (row 64): beside the answers they hold */}
                {displayDatasets && displayDatasets.count > 0 && (
                  <ResultSection
                    title="Datasets" icon={<Table2 className="w-4 h-4" />}
                    count={displayDatasets.count} showingCount={displayDatasets.items.length}
                    onShowAll={() => handleShowAll('datasets')}
                  >
                    {displayDatasets.items.map(dataset =>
                      renderDataset(dataset, { type: 'dataset', data: dataset }))}
                  </ResultSection>
                )}
                {displayVariables && displayVariables.count > 0 && (
                  <ResultSection
                    title="Variables" icon={<Columns3 className="w-4 h-4" />}
                    count={displayVariables.count} showingCount={displayVariables.items.length}
                    onShowAll={() => handleShowAll('variables')}
                  >
                    {displayVariables.items.map(variable =>
                      renderVariable(variable, { type: 'variable', data: variable }))}
                  </ResultSection>
                )}

                {/* Text columns */}
                {displayTexts && displayTexts.count > 0 && (
                  <ResultSection
                    title="Text columns" icon={<MessageCircle className="w-4 h-4" />}
                    count={displayTexts.count} showingCount={displayTexts.items.length}
                    onShowAll={() => handleShowAll('text')}
                  >
                    {displayTexts.items.map((comment) => {
                      const item: FlatResultItem = { type: 'text', data: comment }
                      return renderComment(comment, item)
                    })}
                  </ResultSection>
                )}

                {/* Canvases */}
                {displayCanvases && displayCanvases.count > 0 && (
                  <ResultSection
                    title="Canvases" icon={<Layers className="w-4 h-4" />}
                    count={displayCanvases.count} showingCount={displayCanvases.items.length}
                    onShowAll={() => handleShowAll('canvases')}
                  >
                    {displayCanvases.items.map((result) => {
                      const item: FlatResultItem = { type: 'canvas', data: result }
                      return renderCanvas(result, item)
                    })}
                  </ResultSection>
                )}

                {/* Conversations */}
                {displayConversations && displayConversations.count > 0 && (
                  <ResultSection
                    title="Conversations" icon={<MessageSquare className="w-4 h-4" />}
                    count={displayConversations.count} showingCount={displayConversations.items.length}
                    onShowAll={() => handleShowAll('conversations')}
                  >
                    {displayConversations.items.map((conversation) => {
                      const item: FlatResultItem = { type: 'conversation', data: conversation }
                      return renderConversation(conversation, item)
                    })}
                  </ResultSection>
                )}

                {/* Observations */}
                {displayObservations && displayObservations.count > 0 && (
                  <ResultSection
                    title="Observations" icon={<Video className="w-4 h-4" />}
                    count={displayObservations.count} showingCount={displayObservations.items.length}
                    onShowAll={() => handleShowAll('observations')}
                  >
                    {displayObservations.items.map((obs) => {
                      const item: FlatResultItem = { type: 'observation', data: obs }
                      return renderObservation(obs, item)
                    })}
                  </ResultSection>
                )}

                {/* Notes */}
                {displayNotes && displayNotes.count > 0 && (
                  <ResultSection
                    title="Notes" icon={<StickyNote className="w-4 h-4" />}
                    count={displayNotes.count} showingCount={displayNotes.items.length}
                    onShowAll={() => handleShowAll('notes')}
                  >
                    {displayNotes.items.map((note) => {
                      const item: FlatResultItem = { type: 'note', data: note }
                      return renderNote(note, item)
                    })}
                  </ResultSection>
                )}

                {/* Memos */}
                {searchResults!.memos && searchResults!.memos.count > 0 && (
                  <ResultSection
                    title="Memos" icon={<NotebookPen className="w-4 h-4" />}
                    count={searchResults!.memos.count} showingCount={searchResults!.memos.items.length}
                    onShowAll={() => handleShowAll('memos')}
                  >
                    {searchResults!.memos.items.map((memo) => {
                      const item: FlatResultItem = { type: 'memo', data: memo }
                      return renderMemo(memo, item)
                    })}
                  </ResultSection>
                )}
              </div>
            )
          })()}

          {/* Expanded single-type view */}
          {showResults && hasResults && expandedType && (() => {
            globalIdx = 0
            return (
              <div role="group" aria-labelledby={expandedHeadingId}>
                <div className="sticky top-0 bg-[hsl(var(--mm-green)/0.08)] px-3 py-2 border-b flex items-center gap-2 z-10">
                  <button className="text-sm text-mm-green-text hover:underline" onClick={handleBackFromExpanded}>
                    &larr; Back
                  </button>
                  {expandedSet && expandedSet.count > expandedSet.items.length ? (
                    <span id={expandedHeadingId} className="text-sm font-medium">
                      The first {expandedSet.items.length.toLocaleString()} of {expandedSet.count.toLocaleString()} {expandedType}
                    </span>
                  ) : (
                    <span id={expandedHeadingId} className="text-sm font-medium capitalize">
                      All {expandedType} ({expandedSet?.count ?? 0})
                    </span>
                  )}
                </div>
                <div className="divide-y divide-border/50">
                  {expandedType === 'codes' && searchResults?.codes?.items.map(code => {
                    const item: FlatResultItem = { type: 'code', data: code }
                    return renderCode(code, item)
                  })}
                  {expandedType === 'participants' && displayParticipants?.items.map(person =>
                    renderParticipant(person, { type: 'participant', data: person }))}
                  {expandedType === 'datasets' && displayDatasets?.items.map(dataset =>
                    renderDataset(dataset, { type: 'dataset', data: dataset }))}
                  {expandedType === 'variables' && displayVariables?.items.map(variable =>
                    renderVariable(variable, { type: 'variable', data: variable }))}
                  {expandedType === 'segments' && displaySegments?.items.map(segment => {
                    const item: FlatResultItem = { type: 'segment', data: segment }
                    return renderSegment(segment, item)
                  })}
                  {expandedType === 'documents' && searchResults?.documents?.items.map(doc => {
                    const item: FlatResultItem = { type: 'document', data: doc }
                    return renderDocument(doc, item)
                  })}
                  {expandedType === 'text' && searchResults?.text?.items.map(comment => {
                    const item: FlatResultItem = { type: 'text', data: comment }
                    return renderComment(comment, item)
                  })}
                  {expandedType === 'canvases' && searchResults?.canvases?.items.map(result => {
                    const item: FlatResultItem = { type: 'canvas', data: result }
                    return renderCanvas(result, item)
                  })}
                  {expandedType === 'conversations' && searchResults?.conversations?.items.map(conv => {
                    const item: FlatResultItem = { type: 'conversation', data: conv }
                    return renderConversation(conv, item)
                  })}
                  {expandedType === 'observations' && searchResults?.observations?.items.map(obs => {
                    const item: FlatResultItem = { type: 'observation', data: obs }
                    return renderObservation(obs, item)
                  })}
                  {expandedType === 'notes' && displayNotes?.items.map(note => {
                    const item: FlatResultItem = { type: 'note', data: note }
                    return renderNote(note, item)
                  })}
                  {expandedType === 'memos' && searchResults?.memos?.items.map(memo => {
                    const item: FlatResultItem = { type: 'memo', data: memo }
                    return renderMemo(memo, item)
                  })}
                </div>
              </div>
            )
          })()}

          {/* Empty initial state */}
          {!showResults && (
            <div className="p-6 text-center text-muted-foreground text-sm">
              <p>Type at least 2 characters to search</p>
              <p className="text-xs mt-1">Try <code className="bg-muted px-1 rounded">code:term</code> or <code className="bg-muted px-1 rounded">term -memos</code></p>
              <p className="text-xs mt-2 text-mm-text-faint">
                <kbd className="inline-flex items-center justify-center min-w-[18px] h-5 px-1 bg-mm-bg border border-mm-border-medium rounded text-[10px] font-mono">&darr;</kbd>
                <kbd className="inline-flex items-center justify-center min-w-[18px] h-5 px-1 bg-mm-bg border border-mm-border-medium rounded text-[10px] font-mono ml-0.5">&uarr;</kbd>
                {' '}navigate
                {' '}<kbd className="inline-flex items-center justify-center min-w-[18px] h-5 px-1 bg-mm-bg border border-mm-border-medium rounded text-[10px] font-mono ml-1">&crarr;</kbd>
                {' '}select
              </p>
            </div>
          )}
        </div>

        {/* Result count footer */}
        {showResults && hasResults && (
          <div className="px-3 py-2 border-t text-xs text-mm-text-faint flex items-center justify-between gap-2">
            <span role="status">
              {totalResultCount} result{totalResultCount !== 1 ? 's' : ''} across {activeTypeCount} type{activeTypeCount !== 1 ? 's' : ''}
            </span>
            {focusedIndex >= 0 && flatItems[focusedIndex]?.type === 'code' && (
              <span aria-hidden="true" className="flex items-center gap-1 whitespace-nowrap">
                <kbd className="inline-flex items-center justify-center h-5 px-1 bg-mm-bg border border-mm-border-medium rounded text-[10px] font-mono">&#8679;&crarr;</kbd>
                Go to Qualitative
              </span>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

/** "1 record", "40 records". */
const countOf = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`

function ResultSection({
  title, icon, count, showingCount, onShowAll, children,
}: {
  title: string; icon: React.ReactNode; count: number; showingCount: number; onShowAll: () => void; children: React.ReactNode
}) {
  // #2268 (c): a result says only what it is called ("E180"), so its kind is the name of the group it is in.
  const headingId = useId()
  return (
    <div role="group" aria-labelledby={headingId}>
      <div className="flex items-center justify-between px-3 py-2 bg-[hsl(var(--mm-green)/0.08)] border-b" role="presentation">
        <div id={headingId} className="flex items-center gap-2 text-sm font-medium text-foreground">
          {icon}
          {title}{' '}
          <span className="text-muted-foreground font-normal">({count})</span>
        </div>
        {count > showingCount && (
          // `relative`: this scrolling list must not let the hidden words out of the button (#1156).
          <button className="relative text-xs text-mm-green-text hover:underline flex items-center gap-1" onClick={onShowAll}>
            Show all {count}{' '}<span className="sr-only">in {title}</span>
            <ChevronDown className="w-3 h-3" />
          </button>
        )}
      </div>
      <div className="divide-y divide-border/50">
        {children}
      </div>
    </div>
  )
}
