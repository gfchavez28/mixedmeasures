import { useCallback, useRef, useState, useEffect, useMemo, forwardRef, type ReactNode, type RefObject, type CSSProperties } from 'react'
import { mergeArchivedIntoCoderMap, chipHiddenWithArchived, isAllowList, type CoderLens } from '@/lib/coder-color'
import { createPortal } from 'react-dom'
import { Virtuoso, VirtuosoHandle, type Components } from 'react-virtuoso'
import { Search, X, Filter, Merge, Play, Pause, Quote, Users } from 'lucide-react'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { type Segment, type Code, type Coder, type Speaker, type Conversation, mediaApi } from '@/lib/api'
import type { ListLoad, ListStatus } from '@/lib/list-status'
import { LoadState } from '@/components/LoadStatus'
import { useMainContentLanding } from '@/hooks/useMainContentLanding'
import type { FloatingCoords } from '@/lib/floating-utils'
import { getSpeakerInitials } from '@/lib/conversation-import-utils'
import { useTextSplitSelection } from '@/hooks/useTextSplitSelection'
import { useSegmentSelection } from '@/hooks/useSegmentSelection'
import { usePlayback } from '@/hooks/usePlayback'
import { scrubberPlayheadTime } from '@/lib/playback-utils'
import { useScrollbarGutter } from '@/hooks/useScrollbarGutter'
import SegmentRow from './SegmentRow'
import SplitToolbar from './SplitToolbar'
import TimelineScrubber from './TimelineScrubber'
import VideoPane, { type VideoPaneHandle } from './VideoPane'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import CoderFilterPopover from '@/components/CoderFilterPopover'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { passesSpeakerFilter, passesQuotedFilter } from '@/lib/transcript-filters'


// KWIC snippet with highlighted match for search results
function renderSearchSnippet(text: string, query: string, contextChars = 50): ReactNode {
  const lower = text.toLowerCase()
  const queryLower = query.toLowerCase()
  const index = lower.indexOf(queryLower)
  if (index === -1) return text.slice(0, contextChars * 2) + (text.length > contextChars * 2 ? '...' : '')

  const matchStart = index
  const matchEnd = index + query.length
  let beforeStart = Math.max(0, matchStart - contextChars)
  const afterEnd = Math.min(text.length, matchEnd + contextChars)

  // Try to start at a word boundary
  if (beforeStart > 0) {
    const spaceIndex = text.indexOf(' ', beforeStart)
    if (spaceIndex !== -1 && spaceIndex < matchStart) {
      beforeStart = spaceIndex + 1
    }
  }

  const prefix = beforeStart > 0 ? '...' : ''
  const suffix = afterEnd < text.length ? '...' : ''

  return (
    <>
      {prefix}{text.slice(beforeStart, matchStart)}
      <mark className="bg-yellow-200 text-yellow-900 rounded-sm px-0.5">{text.slice(matchStart, matchEnd)}</mark>
      {text.slice(matchEnd, afterEnd)}{suffix}
    </>
  )
}

// #436: ARIA listbox semantics for the virtualized transcript. The Virtuoso List is
// the `listbox` that owns the segment rows (each SegmentRow root is role="option" with
// aria-selected); the per-item wrapper is role="presentation" so the listbox→option
// ownership survives the Virtuoso wrapper div. Defined at module scope (stable identity)
// so Virtuoso doesn't remount the list on every parent render. Keyboard navigation +
// multi-select are handled by the workbench's own keyboard layer (useSegmentSelection),
// not roving tabindex — the roles add valid structure without changing interaction.
// #484: the listbox is focusable (tabIndex={0}) and carries aria-activedescendant so a
// screen reader can follow the workbench's own arrow-nav. The #436 structural roles are
// valid, but a screen reader had no focus anchor: arrow-nav (a window keydown listener)
// only moved selection, never focus, so NVDA's browse mode ate the arrows. We use
// aria-activedescendant — NOT roving tabindex — because the list is virtualized: real focus
// stays on the never-unmounting List container and survives Virtuoso row recycling, and it
// composes with the existing window-level arrow model instead of fighting it. The active id
// is threaded via Virtuoso `context` (module-scope component identity stays stable → no remount).
interface TranscriptListContext {
  activeDescendantId?: string
}

const transcriptComponents: Components<Segment, TranscriptListContext> = {
  List: forwardRef<HTMLDivElement, { style?: CSSProperties; children?: ReactNode; context?: TranscriptListContext }>(
    function TranscriptList({ style, children, context }, ref) {
      return (
        <div
          ref={ref}
          style={style}
          role="listbox"
          aria-multiselectable="true"
          aria-label="Transcript segments"
          tabIndex={0}
          aria-activedescendant={context?.activeDescendantId}
        >
          {children}
        </div>
      )
    },
  ),
  Item: function TranscriptItem({ children, item: _item, context: _context, ...props }) {
    return <div {...props} role="presentation">{children}</div>
  },
}

/** Imperative playback surface exposed to the workbench (Space shortcut +
 * the Escape overlay layer for video theater/PiP). */
export interface PlaybackHandle {
  togglePlayback: () => void
  /** Exit video theater/PiP back to the docked size. True if an overlay was exited. */
  exitVideoOverlay: () => boolean
  /**
   * Whether there is anything to play — `lib/playback-utils::isPlayableMedia`, read
   * from `usePlayback` and never re-derived (#784).
   *
   * The workbench's Space shortcut needs it to decide whether to CLAIM the key. Without
   * it the handler returned `true` unconditionally, so on a conversation with no
   * recording Space was swallowed and did nothing at all — not even the page scroll the
   * browser would have given. The Observations sibling has always checked this; the two
   * handlers now have the same shape, which is the point.
   */
  hasPlayableMedia: boolean
}

interface TranscriptPanelProps {
  segments: Segment[]
  allSegments: Segment[]
  selectedSegments: number[]
  onSelectionChange: (ids: number[]) => void
  /** #2221 — the selections a playing recording makes by itself (`usePlayback`'s `onFollow`). */
  onFollow: (ids: number[]) => void
  conversationId: number
  codes: Code[]
  // Filter props (Item 14)
  uniqueSpeakers: string[]
  speakerFilter: Set<string>
  onSpeakerFilterChange: (speakers: Set<string>) => void
  textFilter: string
  onTextFilterChange: (text: string) => void
  // Merge props (Item 18)
  onMergeSegments?: (segmentIds: number[]) => void
  // Unmerge prop (Issue 100)
  onUnmergeSegment?: (segmentId: number) => void
  // Click handler for notes in transcript (Item 66)
  onNoteClick?: (noteId: number) => void
  // Inline editing props (Issues 101 & 102)
  editingSegmentId?: number | null
  editField?: 'text' | 'speaker'
  onStartEdit?: (segmentId: number, field: 'text' | 'speaker') => void
  onCancelEdit?: () => void
  onSaveEdit?: (segmentId: number, update: { text?: string; speaker_id?: number }) => void
  /** #2053 — *New speaker…*, chosen from this turn's list of speakers. */
  onNewSpeaker?: (segmentId: number) => void
  speakers?: Speaker[]
  // Excerpt filter
  quotedFilter?: boolean
  onQuotedFilterChange?: (quoted: boolean) => void
  onToggleQuote?: (segmentId: number) => void
  onSaveExcerpt?: (segmentId: number, startOffset: number, endOffset: number) => void
  onDeleteExcerpt?: (excerptId: number) => void
  onAddNoteToExcerpt?: (excerptId: number, segmentId: number) => void
  // Drag-and-drop (Issue 110)
  // Group props (Phase 8)
  onGroupSegments?: (segmentIds: number[]) => void
  onUngroupSegments?: (groupId: number, memberSegmentIds: number[]) => void
  // Context menu actions
  onContextCodeApply?: (segmentId: number, codeId: number) => void
  onContextCreateCode?: (coords: FloatingCoords) => void
  onContextCreateNote?: (segmentId: number, coords: FloatingCoords) => void
  // Split support
  onSplitSegment?: (ranges: { segment_id: number; start_offset: number; end_offset: number }[]) => void
  // Unsplit/rejoin support
  onUnsplitSegment?: (segmentId: number) => void
  // Column visibility toggles
  showTimestamps?: boolean
  showNotes?: boolean
  showCodes?: boolean
  projectId?: number
  allCodes?: Code[]
  /** #961 — whether `allCodes` is an answer; each row's add-code popover reads it. */
  codesStatus: ListStatus
  /**
   * #963 Tier 2 — whether `segments`/`allSegments` are an ANSWER.
   *
   * REQUIRED, so a second mount cannot inherit the old behaviour by omission.
   * Measured before the fix (dev corpus, conversation 9, `/segments` held back
   * by an in-page wrapper): this panel read *"No segments found"* while the
   * transcript was loading, and — after the request had failed twice — said the
   * same thing PERMANENTLY, with nothing anywhere on the page reporting a
   * failure. A researcher's only available reading of that is that their
   * transcript is gone.
   *
   * This panel is also the workbench's `role="status"` neighbour: the toolbar
   * gauge stays SILENT while loading because the notice rendered here says it
   * once (`ObservationWorkbench`'s arrangement, and the reason its own comment
   * gives for staying quiet).
   */
  segmentsLoad: ListLoad
  codeMap?: Map<number, Code>
  onCodeChange?: () => void
  /** Clicking an applied-code chip pivots to that code in the codes panel (#422a). */
  onFocusCode?: (codeId: number) => void
  /** #875 / #868 (e-f) — threaded straight to SegmentRow; the workbench owns them. */
  onChipRemove?: (segmentId: number, codeId: number) => void
  onChipApply?: (segmentId: number, codeId: number) => void
  onRateCode?: (segmentId: number, code: Code) => void
  ratableCodesFor?: (segmentId: number) => Code[]
  /** Track J · J1: user_id → Coder lens for attribution badges (multi-coder mode only). */
  coderMap?: Map<number, Coder>
  /** Track J · J1 visibility filter (only wired in multi-coder mode). */
  coders?: Coder[]
  activeCoderId?: number | null
  /** The lens the chips apply. #964: an allow-list while blind mode cannot yet
   *  name the colleagues — the filter popover only ever edits a hide SET. */
  coderFilterHidden?: CoderLens
  /**
   * #1077 (c) — the participant turns still waiting for a person, as the
   * workbench's gauge and `j` count them. Each row's orange "uncoded" ring reads
   * membership here and derives NOTHING itself. REQUIRED: a row that decided on
   * its own (`applied_codes.length === 0`) counted a model's labels as coding and,
   * while blind, revealed that a colleague had coded a turn by the ring's absence.
   */
  uncodedSegmentIds: ReadonlySet<number>
  onCoderFilterChange?: (next: Set<number>) => void
  /** Group A (#457): coder ids with codings on THIS conversation + archived-who-coded
   *  extras — drive the picklist "active here" markers (undefined = no markers). */
  coderActiveIds?: Set<number>
  coderExtra?: Coder[]
  /** #451: archived coders' chips are hidden by default; this "view all coders"
   *  toggle reveals them. The panel folds the archived extras into the chip map
   *  (so they render attributed) and forces them hidden unless this is on. */
  coderShowArchived?: boolean
  onCoderShowArchivedChange?: (v: boolean) => void
  /** Blind mode (DEC-G): suppress the coder-filter popover (the hidden set still
      threads to rows so colleague chips stay hidden). */
  hideCoderFilter?: boolean
  scrubberPortalRef?: RefObject<HTMLDivElement | null>
  /** Conversation metadata — used for audio playback sync */
  conversation?: Conversation
  /** Ref for parent to access togglePlayback */
  playbackRef?: RefObject<PlaybackHandle | null>
}

const HEADER_HEIGHT = 40

export default function TranscriptPanel({
  segments,
  allSegments,
  selectedSegments,
  onSelectionChange,
  onFollow,
  conversationId,
  codes,
  uniqueSpeakers,
  speakerFilter,
  onSpeakerFilterChange,
  textFilter,
  onTextFilterChange,
  onMergeSegments,
  onUnmergeSegment,
  onNoteClick,
  editingSegmentId,
  editField,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onNewSpeaker,
  speakers,
  quotedFilter = false,
  onQuotedFilterChange,
  onToggleQuote,
  onSaveExcerpt,
  onDeleteExcerpt,
  onAddNoteToExcerpt,
  onGroupSegments,
  onUngroupSegments,
  onContextCodeApply,
  onContextCreateCode,
  onContextCreateNote,
  onSplitSegment,
  onUnsplitSegment,
  showTimestamps = true,
  showNotes = true,
  showCodes = true,
  projectId,
  allCodes,
  codesStatus,
  segmentsLoad,
  codeMap,
  onCodeChange,
  onFocusCode,
  onChipRemove,
  onChipApply,
  onRateCode,
  ratableCodesFor,
  coderMap,
  coders,
  activeCoderId,
  coderFilterHidden,
  uncodedSegmentIds,
  onCoderFilterChange,
  coderActiveIds,
  coderExtra,
  coderShowArchived,
  onCoderShowArchivedChange,
  hideCoderFilter,
  scrubberPortalRef,
  conversation,
  playbackRef,
}: TranscriptPanelProps) {
  const listRef = useRef<VirtuosoHandle>(null)
  const gutter = useScrollbarGutter()
  /**
   * #963 — where focus goes when a successful Retry unmounts the button that
   * was pressed. The layout's `<main id="main-content">`, NOT a `tabIndex={-1}`
   * wrapper inside this panel: a focusable container here would take focus on
   * every whitespace click in the transcript, beside the chord layer.
   */
  const retryLanding = useMainContentLanding()
  const containerRef = useRef<HTMLDivElement>(null)

  // #2053 — the speaker list unmounts as it closes, so by now focus is on <body>. The turns'
  // list takes it before the dialog opens, and the dialog hands it back there.
  const handleNewSpeaker = useCallback((segmentId: number) => {
    containerRef.current?.querySelector<HTMLElement>('[role="listbox"]')?.focus({ preventScroll: true })
    onNewSpeaker?.(segmentId)
  }, [onNewSpeaker])

  // #451 — archived coders who coded here are absent from the roster coderMap (so
  // their chips would render anonymous). Fold the extras in so they render attributed,
  // and force them hidden unless "view all coders" is on.
  const archivedIds = useMemo(() => new Set((coderExtra ?? []).map(c => c.id)), [coderExtra])
  const chipCoderMap = useMemo(
    () => (coderMap ? mergeArchivedIntoCoderMap(coderMap, coderExtra ?? []) : coderMap),
    [coderMap, coderExtra],
  )
  const chipHidden = useMemo(
    () => chipHiddenWithArchived(coderFilterHidden ?? new Set(), archivedIds, !!coderShowArchived),
    [coderFilterHidden, archivedIds, coderShowArchived],
  )

  // #484: aria-activedescendant target = the last-selected segment (this component's
  // existing notion of "current", cf. the auto-scroll effect below). Single-step arrow
  // nav (the reported gap) announces the moved-to segment exactly; a shift+range announces
  // the range's far end. Threaded to the module-scope listbox via Virtuoso `context`.
  const listContext = useMemo<TranscriptListContext>(
    () => ({
      activeDescendantId: selectedSegments.length > 0
        ? `segment-${selectedSegments[selectedSegments.length - 1]}`
        : undefined,
    }),
    [selectedSegments],
  )

  // Issue 119: Skip auto-scroll when selection came from a mouse click
  const skipAutoScroll = useRef(false)

  // Ref for segments to avoid auto-scroll re-firing on background refetch (Issue 123)
  const segmentsForScrollRef = useRef(segments)
  useEffect(() => { segmentsForScrollRef.current = segments }, [segments])

  // State mirror of scrubberPortalRef for render (refs cannot be read during render)
  const [portalTarget, setPortalTarget] = useState<HTMLDivElement | null>(null)
  useEffect(() => {
    setPortalTarget(scrubberPortalRef?.current ?? null)
  }, [scrubberPortalRef])

  // Issue 120: Search popover state
  const [searchOpen, setSearchOpen] = useState(false)
  const [focusedSearchIndex, setFocusedSearchIndex] = useState(-1)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const searchResultsRef = useRef<HTMLDivElement>(null)

  // Media element ref for real playback — the hidden <audio> element for
  // audio conversations, the VideoPane's <video> for video ones. One ref,
  // exactly one element mounted at a time; usePlayback drives whichever it is.
  const mediaElementRef = useRef<HTMLVideoElement | HTMLAudioElement | null>(null)
  const isVideo = conversation?.media_type === 'video'
  const videoPaneHandleRef = useRef<VideoPaneHandle>(null)

  // Playback state (Item 62) — extracted to usePlayback hook. The playback
  // gate (hasPlayableMedia) comes FROM the hook — single-sourced in
  // lib/playback-utils::isPlayableMedia — never re-derive it here.
  const {
    isPlaying,
    playbackSpeed,
    currentPlaybackTime,
    segmentsWithTime,
    hasPlayableMedia,
    togglePlayback,
    cyclePlaybackSpeed,
    handleTimeSeek,
    isMediaReady,
    isBuffering,
    mediaError,
    isTranscriptOnly,
  } = usePlayback({ segments, selectedSegments, onSelectionChange, onFollow, mediaRef: mediaElementRef, source: conversation })

  // Show toast on media error
  useEffect(() => {
    if (mediaError) toast.error(mediaError)
  }, [mediaError])

  // Expose the playback handle to the parent: Space shortcut + the Escape
  // overlay layer (video theater/PiP exit — routed through the workbench's
  // single keydown listener, never a second one here).
  useEffect(() => {
    if (playbackRef) {
      const handle: PlaybackHandle = {
        togglePlayback,
        exitVideoOverlay: () => videoPaneHandleRef.current?.exitOverlay() ?? false,
        hasPlayableMedia,
      }
      // eslint-disable-next-line react-hooks/immutability -- imperative ref handle assignment in effect
      ;(playbackRef as React.MutableRefObject<PlaybackHandle | null>).current = handle
    }
    return () => {
      if (playbackRef) {
        (playbackRef as React.MutableRefObject<PlaybackHandle | null>).current = null
      }
    }
  }, [togglePlayback, playbackRef, hasPlayableMedia])

  // Auto-scroll to selected segment when selection changes (for keyboard navigation)
  // Issue 119: Skip auto-scroll for mouse clicks (segment is already visible)
  // Issue 123: Only fire on selectedSegments change, not segments refetch.
  //   Uses segmentsForScrollRef to avoid re-firing when segments gets a new reference
  //   from a background React Query refetch (which would scroll back to old selection).
  // Issue 210: Removed manual visible-range check — Virtuoso's align:'nearest' handles it natively.
  useEffect(() => {
    if (skipAutoScroll.current) {
      skipAutoScroll.current = false
      return
    }
    if (selectedSegments.length > 0 && listRef.current) {
      const lastSelectedId = selectedSegments[selectedSegments.length - 1]
      const currentSegments = segmentsForScrollRef.current
      const segmentIndex = currentSegments.findIndex(s => s.id === lastSelectedId)
      if (segmentIndex >= 0) {
        listRef.current.scrollToIndex({ index: segmentIndex, behavior: 'auto', align: 'center' })
      }
    }
  }, [selectedSegments])

  // Playback logic now in usePlayback hook (above)

  // Clear all filters
  const clearFilters = useCallback(() => {
    onSpeakerFilterChange(new Set())
    onTextFilterChange('')
    onQuotedFilterChange?.(false)
  }, [onSpeakerFilterChange, onTextFilterChange, onQuotedFilterChange])

  // hasActiveFilters checks speaker filter and quoted filter (text search is a popover overlay, not a filter)
  const hasActiveFilters = speakerFilter.size > 0 || quotedFilter

  // Issue 120: Search results for popover (search through ALL segments regardless of speaker filter)
  const searchResults = useMemo(() => {
    if (!textFilter) return []
    const lower = textFilter.toLowerCase()
    return allSegments
      .filter(s => s.text.toLowerCase().includes(lower))
      .slice(0, 20)
  }, [allSegments, textFilter])

  /** #1760 CW-1 — the speakers whose box is ticked (the filter's names that
   *  this conversation actually has, or all of them). */
  const shownSpeakers = useMemo(
    () => uniqueSpeakers.filter(s => passesSpeakerFilter({ speaker_name: s }, speakerFilter)),
    [uniqueSpeakers, speakerFilter],
  )

  /** A search pick searches EVERY segment (Issue 120), so it clears whichever
   *  filter would hide the segment picked — the speaker filter (as it always
   *  did) and, since #1766, the quoted-only filter, which it left on: the
   *  selection holds only what the list shows, so a hidden pick would be
   *  deselected the moment it was made. */
  const revealSearchPick = useCallback((segment: Segment) => {
    if (!passesSpeakerFilter(segment, speakerFilter)) onSpeakerFilterChange(new Set())
    if (!passesQuotedFilter(segment, quotedFilter)) onQuotedFilterChange?.(false)
  }, [speakerFilter, onSpeakerFilterChange, quotedFilter, onQuotedFilterChange])

  // Speaker lookup for search result badges
  const speakerLookup = useMemo(() => {
    const map = new Map<number, Speaker>()
    speakers?.forEach(s => map.set(s.id, s))
    return map
  }, [speakers])

  // Wrap onSelectionChange to clear speaker filter on regular (non-modifier) clicks
  const handleSelectionWithFilterClear = useCallback((ids: number[]) => {
    onSelectionChange(ids)
  }, [onSelectionChange])

  const { handleItemClick: handleSegmentItemClick } = useSegmentSelection({
    items: segments,
    getId: (s) => s.id,
    selectedIds: selectedSegments,
    onSelectionChange: handleSelectionWithFilterClear,
  })

  const handleSegmentClick = useCallback(
    (segment: Segment, event: React.MouseEvent) => {
      // Issue 119: Mouse clicks should not trigger auto-scroll
      skipAutoScroll.current = true
      handleSegmentItemClick(segment.id, event)
      // Issue 116: Clear speaker filter on regular click
      if (!event.shiftKey && !event.ctrlKey && !event.metaKey && speakerFilter.size > 0) {
        onSpeakerFilterChange(new Set())
      }
    },
    [handleSegmentItemClick, speakerFilter, onSpeakerFilterChange]
  )

  // Check if selected segments are adjacent (for merge validation)
  const areSelectedAdjacent = useCallback(() => {
    if (selectedSegments.length < 2) return false
    // Get segments in order by sequence_order
    const selectedSegs = segments
      .filter(s => selectedSegments.includes(s.id))
      .sort((a, b) => a.sequence_order - b.sequence_order)
    // Check if they're consecutive
    for (let i = 0; i < selectedSegs.length - 1; i++) {
      if (selectedSegs[i + 1].sequence_order !== selectedSegs[i].sequence_order + 1) {
        return false
      }
    }
    return true
  }, [segments, selectedSegments])

  // Phase 8: Precompute group members map from ALL segments (unfiltered)
  // so undo/ARIA use correct full membership even when speaker filter is active
  const groupMembersMap = useMemo(() => {
    const map = new Map<number, number[]>()
    allSegments.forEach(s => {
      if (s.group_id !== null && s.group_id !== undefined) {
        const existing = map.get(s.group_id) || []
        existing.push(s.id)
        map.set(s.group_id, existing)
      }
    })
    return map
  }, [allSegments])

  // Phase 8: Can selected segments be grouped?
  const canGroupSelected = useMemo(() => {
    if (selectedSegments.length < 2) return false
    const selectedSegs = segments
      .filter(s => selectedSegments.includes(s.id))
      .sort((a, b) => a.sequence_order - b.sequence_order)
    for (let i = 0; i < selectedSegs.length - 1; i++) {
      if (selectedSegs[i + 1].sequence_order !== selectedSegs[i].sequence_order + 1) return false
    }
    return selectedSegs.every(s => s.group_id === null && !s.is_merged)
  }, [segments, selectedSegments])

  // Phase 8: Are none of the selected segments grouped? (merge guard)
  const noneSelectedGrouped = useMemo(() => {
    return segments
      .filter(s => selectedSegments.includes(s.id))
      .every(s => s.group_id === null)
  }, [segments, selectedSegments])

  // Text split selection via shared hook
  const {
    splitSelection,
    handleSplit,
    handleCancelSplit,
    getTextSelectionForSegment,
    announcement: splitAnnouncement,
  } = useTextSplitSelection(containerRef, segments, onSplitSegment, onSelectionChange, { allSegments })

  const itemContent = useCallback(
    (index: number) => {
      const segment = segments[index]
      const isSelected = selectedSegments.includes(segment.id)

      // Determine merge capabilities (with group guard)
      const prevSegment = index > 0 ? segments[index - 1] : null
      const nextSegment = index < segments.length - 1 ? segments[index + 1] : null
      const canMergeWithPrev = !!(prevSegment
        && prevSegment.sequence_order === segment.sequence_order - 1
        && !segment.group_id && !prevSegment.group_id)
      const canMergeWithNext = !!(nextSegment
        && nextSegment.sequence_order === segment.sequence_order + 1
        && !segment.group_id && !nextSegment.group_id)
      const canMergeSelected = isSelected && selectedSegments.length > 1
        && areSelectedAdjacent() && noneSelectedGrouped

      // Compute group position (Phase 8)
      let groupPosition: 'first' | 'middle' | 'last' | 'solo' | null = null
      let groupAriaLabel: string | undefined
      if (segment.group_id) {
        const prevInGroup = index > 0 && segments[index - 1].group_id === segment.group_id
        const nextInGroup = index < segments.length - 1 && segments[index + 1].group_id === segment.group_id
        if (prevInGroup && nextInGroup) groupPosition = 'middle'
        else if (prevInGroup) groupPosition = 'last'
        else if (nextInGroup) groupPosition = 'first'
        else groupPosition = 'solo'

        const members = groupMembersMap.get(segment.group_id) || []
        const posInGroup = members.indexOf(segment.id) + 1
        groupAriaLabel = `Grouped segment ${posInGroup} of ${members.length}`
      }

      const segIsGrouped = !!segment.group_id
      const groupMemberIds = segIsGrouped ? (groupMembersMap.get(segment.group_id!) || []) : []

      return (
        // #436: presentation so the listbox(List)→option(SegmentRow) ownership isn't
        // broken by this decorative border wrapper.
        <div className="border-b border-mm-border-subtle" role="presentation">
              <SegmentRow
                segment={segment}
                isSelected={isSelected}
                isUncoded={uncodedSegmentIds.has(segment.id)}
                onClick={(e) => handleSegmentClick(segment, e)}
                conversationId={conversationId}
                codes={codes}
                /* #751: `index` and `segments.length` are the same fact from the
                   same array — the one Virtuoso's `totalCount` is built from. */
                positionInSet={index + 1}
                setSize={segments.length}
                canMergeWithPrev={canMergeWithPrev}
                canMergeWithNext={canMergeWithNext}
                canMergeSelected={canMergeSelected}
                selectedCount={selectedSegments.length}
                onMergeWithPrev={canMergeWithPrev && onMergeSegments
                  ? () => onMergeSegments([prevSegment!.id, segment.id])
                  : undefined}
                onMergeWithNext={canMergeWithNext && onMergeSegments
                  ? () => onMergeSegments([segment.id, nextSegment!.id])
                  : undefined}
                onMergeSelected={canMergeSelected && onMergeSegments
                  ? () => {
                      const sortedIds = segments
                        .filter(s => selectedSegments.includes(s.id))
                        .sort((a, b) => a.sequence_order - b.sequence_order)
                        .map(s => s.id)
                      onMergeSegments(sortedIds)
                    }
                  : undefined}
                onUnmerge={segment.is_merged && onUnmergeSegment
                  ? () => onUnmergeSegment(segment.id)
                  : undefined}
                onUnsplit={segment.is_split && onUnsplitSegment
                  ? () => onUnsplitSegment(segment.id)
                  : undefined}
                onNoteClick={onNoteClick}

                isEditing={editingSegmentId === segment.id}
                editField={editField}
                onStartEdit={onStartEdit}
                onCancelEdit={onCancelEdit}
                onSaveEdit={onSaveEdit}
                onNewSpeaker={onNewSpeaker ? handleNewSpeaker : undefined}
                onToggleQuote={onToggleQuote}
                onSaveExcerpt={onSaveExcerpt}
                onDeleteExcerpt={onDeleteExcerpt}
                onAddNoteToExcerpt={onAddNoteToExcerpt}
                speakers={speakers}
                searchHighlight={textFilter}
                groupPosition={groupPosition}
                groupAriaLabel={groupAriaLabel}
                canGroupSelected={isSelected && canGroupSelected}
                onGroupSelected={canGroupSelected && onGroupSegments
                  ? () => {
                      const sortedIds = segments
                        .filter(s => selectedSegments.includes(s.id))
                        .sort((a, b) => a.sequence_order - b.sequence_order)
                        .map(s => s.id)
                      onGroupSegments(sortedIds)
                    }
                  : undefined}
                isGrouped={segIsGrouped}
                onUngroup={segIsGrouped && segment.group_id && onUngroupSegments
                  ? () => onUngroupSegments(segment.group_id!, groupMemberIds)
                  : undefined}
                onContextCodeApply={onContextCodeApply}
                onContextCreateCode={onContextCreateCode}
                onContextCreateNote={onContextCreateNote}
                onRightClickSelect={!isSelected ? () => {
                  skipAutoScroll.current = true
                  onSelectionChange([segment.id])
                } : undefined}
                onSplitAtSelection={splitSelection && onSplitSegment && splitSelection.ranges.some(r => r.segment_id === segment.id)
                  ? handleSplit
                  : undefined}
                textSelection={getTextSelectionForSegment(segment.id)}
                showTimestamps={showTimestamps}
                showNotes={showNotes}
                showCodes={showCodes}
                projectId={projectId}
                allCodes={allCodes}
                codesStatus={codesStatus}
                codeMap={codeMap}
                onCodeChange={onCodeChange}
                onFocusCode={onFocusCode}
                onChipRemove={onChipRemove}
                onChipApply={onChipApply}
                onRateCode={onRateCode}
                ratableCodesFor={ratableCodesFor}
                coderMap={chipCoderMap}
                hiddenCoderIds={chipHidden}
                activeCoderId={activeCoderId}
              />
        </div>
      )
    },
    [segments, selectedSegments, handleSegmentClick, conversationId, codes, areSelectedAdjacent, onMergeSegments, onUnmergeSegment, onUnsplitSegment, onNoteClick, editingSegmentId, editField, onStartEdit, onCancelEdit, onSaveEdit, onNewSpeaker, handleNewSpeaker, onToggleQuote, onSaveExcerpt, onDeleteExcerpt, onAddNoteToExcerpt, speakers, textFilter, canGroupSelected, noneSelectedGrouped, onGroupSegments, onUngroupSegments, groupMembersMap, onContextCodeApply, onContextCreateCode, onContextCreateNote, splitSelection, handleSplit, onSplitSegment, showTimestamps, showNotes, showCodes, projectId, allCodes, codesStatus, codeMap, onCodeChange, onFocusCode, onChipRemove, onChipApply, onRateCode, ratableCodesFor, chipCoderMap, chipHidden, onSelectionChange, getTextSelectionForSegment, activeCoderId, uncodedSegmentIds]
  )

  // Handle scrubber position change (for live scroll during drag)
  const handleScrubberPositionChange = useCallback((position: number) => {
    if (!listRef.current || segments.length === 0) return
    // Position is 0-1, map to segment index
    const index = Math.floor(position * (segments.length - 1))
    listRef.current.scrollToIndex({ index, behavior: 'auto', align: 'start' })
  }, [segments.length])

  // Transcript-domain playhead for the scrubbers (toolbar + video pane).
  // Single-sourced in playback-utils (#563c) — see there for why this must NOT
  // fall back to the selected segment's start while paused.
  const scrubberCurrentTime = scrubberPlayheadTime(
    currentPlaybackTime,
    selectedSegments.length > 0 ? selectedSegments[0] : null,
    segments,
  )

  // Scrubber seek + scroll-to-segment (shared by the toolbar scrubber and
  // the video pane's transport).
  const handleScrubTimeChange = useCallback((time: number) => {
    const result = handleTimeSeek(time)
    if (result && listRef.current) {
      listRef.current.scrollToIndex({ index: result.segmentIndex, behavior: 'auto', align: 'center' })
    }
  }, [handleTimeSeek])

  // Show controls when segments have timestamps OR when playable media is attached (play/pause only).
  // For VIDEO the toolbar scrubber-portal slot stays EMPTY — the pane's
  // transport strip owns play/seek/speed (mockup note 6). Audio unchanged.
  const showPlaybackControls = (segmentsWithTime.length > 0 || hasPlayableMedia) && !isVideo
  // Disabled while media metadata is still loading AND when media errored —
  // a file the browser can't decode must not present a clickable-but-dead
  // play button (clicking would just re-error).
  const playButtonDisabled = hasPlayableMedia && (!isMediaReady || !!mediaError)

  const scrubberControls = showPlaybackControls ? (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="h-7 w-7 p-0 flex-shrink-0"
        onClick={togglePlayback}
        disabled={playButtonDisabled}
        aria-label={
          isBuffering ? 'Buffering audio' :
          isPlaying ? (hasPlayableMedia ? 'Pause audio' : 'Pause transcript') :
          (hasPlayableMedia ? 'Play audio (Space)' : 'Play transcript (Space)')
        }
        title={
          mediaError ? 'Audio unavailable — this codec can’t play in-browser' :
          playButtonDisabled ? 'Loading audio...' :
          isPlaying ? 'Pause (Space)' : 'Play (Space)'
        }
      >
        {isBuffering ? (
          <Loader2 className="w-4 h-4 animate-spin" />
        ) : isPlaying ? (
          <Pause className="w-4 h-4" />
        ) : (
          <Play className="w-4 h-4" />
        )}
      </Button>
      {segmentsWithTime.length > 0 && (
        <TimelineScrubber
          segments={allSegments}
          currentTime={scrubberCurrentTime}
          onTimeChange={handleScrubTimeChange}
          onPositionChange={handleScrubberPositionChange}
          mediaDuration={conversation?.media_duration_seconds}
          mediaOffset={conversation?.media_offset_seconds ?? 0}
          isVbr={conversation?.media_is_vbr === true}
          className="flex-1"
        />
      )}
      <Button
        variant="ghost"
        size="sm"
        className="h-7 px-2 text-xs flex-shrink-0 font-mono"
        onClick={cyclePlaybackSpeed}
        title="Click to change playback speed"
      >
        {playbackSpeed}x
      </Button>
    </>
  ) : null

  return (
    // #1513: the LAYOUT sizes this panel and its list — `flex-1 min-h-0` here,
    // in the workbench's column, and on the list's wrapper below, with the
    // Virtuoso at its default `height: 100%` (the document and observation
    // workbenches' shape). The list's height was a pixel figure measured in
    // JS (on mount, 100 ms later, on a window or video-pane resize), so
    // nothing re-measured it when the rating strip mounted BELOW this panel:
    // at 1366×768 the list was drawn over the strip (0 of 3 ticks took a
    // click) and the column scrolled its own header out of view. It also ran
    // 44 px past the column with the strip closed. Measured before and after
    // in the batch's kit. Do not give the panel `h-full` back, or the
    // Virtuoso a pixel height: the strip is a SIBLING of this panel in that
    // column, so anything sized to the column's full height overflows it.
    <div ref={containerRef} className="flex-1 min-h-0 flex flex-col">
      {/* Video pane (Layout A: docked at the top of the transcript column).
        * Mounts the <video> element into the shared media ref. In flow and
        * `flex-shrink-0`, so its size (collapsed bar, S/M/L, theater) comes
        * out of the list's share by layout; the PiP well is fixed-position
        * and leaves only its placeholder bar here. */}
      {isVideo && hasPlayableMedia && conversation && projectId && (
        <div className="flex-shrink-0">
          {/* key: remount per conversation — fresh persisted size, fresh
            * <video> src, theater/PiP state drops (they never persist) */}
          <VideoPane
            key={conversationId}
            ref={videoPaneHandleRef}
            projectId={projectId}
            ownerKind="conversation"
            ownerId={conversationId}
            mediaRef={mediaElementRef}
            mediaVersion={conversation.media_version}
            segments={allSegments}
            mediaDuration={conversation.media_duration_seconds}
            mediaOffset={conversation.media_offset_seconds ?? 0}
            isVbr={conversation.media_is_vbr === true}
            isPlaying={isPlaying}
            isMediaReady={isMediaReady}
            isBuffering={isBuffering}
            mediaError={mediaError}
            isTranscriptOnly={isTranscriptOnly}
            currentTime={scrubberCurrentTime}
            playbackSpeed={playbackSpeed}
            onTogglePlayback={togglePlayback}
            onCycleSpeed={cyclePlaybackSpeed}
            onTimeChange={handleScrubTimeChange}
            onPositionChange={handleScrubberPositionChange}
          />
        </div>
      )}

      {/* Hidden audio element for real audio playback (video mounts the
        * pane's <video> instead; the gate is the shared isPlayableMedia
        * predicate, the element choice is media_type) */}
      {!isVideo && hasPlayableMedia && conversation && projectId && (
        <audio
          ref={mediaElementRef as RefObject<HTMLAudioElement>}
          // media_version in the URL (#549): a replaced recording changes the
          // src, which per spec re-runs the media load algorithm — the element
          // reloads in place with fresh (never HTTP-cache-stale) bytes.
          src={mediaApi.getStreamUrl(projectId, 'conversation', conversationId, conversation.media_version)}
          preload="metadata"
        />
      )}

      {/* Portal scrubber controls into toolbar slot if available */}
      {scrubberControls && portalTarget && createPortal(scrubberControls, portalTarget)}

      {/* Column Headers - moved below scrubber (Item 64) */}
      <div
        className="flex-shrink-0 bg-mm-surface border-b px-4 py-2 flex items-center gap-3 font-medium text-sm text-mm-text-secondary"
        // #741: pad by the scrollbar's real width — the header is outside the
        // Virtuoso scroller, so without this every trailing column drifts right
        // of the column it names as soon as the transcript overflows.
        style={{ height: HEADER_HEIGHT, paddingRight: `calc(1rem + ${gutter.gutter}px)` }}
      >
        {/* Excerpt filter toggle */}
        <button
          className={`w-5 flex-shrink-0 transition-colors ${
            quotedFilter ? 'text-mm-blue' : 'text-emerald-400 hover:text-mm-blue'
          }`}
          onClick={() => onQuotedFilterChange?.(!quotedFilter)}
          title={quotedFilter ? 'Show all segments' : 'Show excerpted segments only'}
        >
          <Quote className={`w-4 h-4 ${quotedFilter ? 'fill-mm-blue' : ''}`} />
        </button>

        {/* Time Column Header */}
        {showTimestamps && <span className="w-16 flex-shrink-0 bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300 rounded-full px-2.5 py-0.5 text-xs font-medium text-center">Time</span>}

        {/* Speaker Header with Filter */}
        <Popover>
          <PopoverTrigger asChild>
            <button className="w-24 flex-shrink-0 flex items-center gap-1 bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300 rounded-full px-2.5 py-0.5 text-xs font-medium hover:bg-emerald-100 dark:hover:bg-emerald-900/50">
              Speaker
              {speakerFilter.size > 0 && (
                <span className="text-xs bg-emerald-200 text-emerald-800 dark:bg-emerald-800 dark:text-emerald-200 px-1 rounded-full">
                  {speakerFilter.size}
                </span>
              )}
              <Filter className="w-3 h-3" />
            </button>
          </PopoverTrigger>
          <PopoverContent className="w-56 p-2" align="start" aria-label="Filter by speaker">
            <div className="text-xs text-mm-text-muted mb-2">Filter by speaker</div>
            <div className="space-y-2 max-h-48 overflow-y-auto">
              {uniqueSpeakers.map(speaker => {
                const shown = passesSpeakerFilter({ speaker_name: speaker }, speakerFilter)
                // The last speaker shown cannot be unticked: an empty filter
                // means EVERY speaker, so unticking it would show them all.
                // Counted from the boxes, never `speakerFilter.size` — the
                // filter can hold a name this conversation does not have.
                const onlyOneShown = shown && shownSpeakers.length === 1
                return (
                <div key={speaker} className="flex items-center gap-2">
                  <Checkbox
                    id={`speaker-${speaker}`}
                    checked={shown}
                    disabled={onlyOneShown}
                    onCheckedChange={(checked) => {
                      // #1760 CW-1: a box reads as this speaker being SHOWN, so
                      // unticking hides them. It used to start a filter of ONLY
                      // the unticked speaker, whose box then stayed ticked.
                      const next = new Set(shownSpeakers)
                      if (checked === true) next.add(speaker)
                      else next.delete(speaker)
                      if (next.size === 0) return
                      onSpeakerFilterChange(uniqueSpeakers.every(s => next.has(s)) ? new Set() : next)
                    }}
                  />
                  <Label htmlFor={`speaker-${speaker}`} className="text-sm cursor-pointer">
                    {speaker}
                  </Label>
                </div>
                )
              })}
            </div>
            {speakerFilter.size > 0 && (
              <Button
                variant="ghost"
                size="sm"
                className="w-full mt-2"
                onClick={() => onSpeakerFilterChange(new Set())}
              >
                Clear filter
              </Button>
            )}
          </PopoverContent>
        </Popover>

        {/* Text Header with Search Popover (Issue 120) */}
        <div className="flex-1 relative">
          <Search className="absolute left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-mm-text-faint z-10" />
          <Input
            ref={searchInputRef}
            placeholder="Search segments..."
            role="combobox"
            aria-expanded={searchOpen && !!textFilter}
            aria-controls="segment-search-listbox"
            aria-autocomplete="list"
            value={textFilter}
            onChange={(e) => {
              onTextFilterChange(e.target.value)
              setSearchOpen(true)
              setFocusedSearchIndex(-1)
            }}
            onFocus={() => textFilter && setSearchOpen(true)}
            onBlur={() => setSearchOpen(false)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                if (searchOpen) {
                  setSearchOpen(false)
                  setFocusedSearchIndex(-1)
                } else {
                  onTextFilterChange('')
                }
                searchInputRef.current?.blur()
              } else if (e.key === 'ArrowDown' && searchOpen && searchResults.length > 0) {
                e.preventDefault()
                setFocusedSearchIndex(prev => {
                  const next = Math.min(prev + 1, searchResults.length - 1)
                  setTimeout(() => {
                    searchResultsRef.current?.querySelectorAll('[data-search-result]')[next]
                      ?.scrollIntoView({ block: 'nearest' })
                  }, 0)
                  return next
                })
              } else if (e.key === 'ArrowUp' && searchOpen && searchResults.length > 0) {
                e.preventDefault()
                setFocusedSearchIndex(prev => {
                  const next = Math.max(prev - 1, 0)
                  setTimeout(() => {
                    searchResultsRef.current?.querySelectorAll('[data-search-result]')[next]
                      ?.scrollIntoView({ block: 'nearest' })
                  }, 0)
                  return next
                })
              } else if (e.key === 'Enter' && searchOpen && focusedSearchIndex >= 0 && focusedSearchIndex < searchResults.length) {
                e.preventDefault()
                const segment = searchResults[focusedSearchIndex]
                revealSearchPick(segment)
                onSelectionChange([segment.id])
                setSearchOpen(false)
                setFocusedSearchIndex(-1)
                searchInputRef.current?.blur()
              }
            }}
            className="h-7 pl-7 pr-7 text-sm border-emerald-200 dark:border-emerald-800 focus-visible:ring-emerald-500"
          />
          {textFilter && (
            <button
              className="absolute right-1.5 top-1/2 -translate-y-1/2 text-mm-text-faint hover:text-mm-text-secondary z-10"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onTextFilterChange('')
                setSearchOpen(false)
              }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}

          {/* Search Results Dropdown */}
          {searchOpen && textFilter && (
            <div
              ref={searchResultsRef}
              className="absolute top-full left-0 right-0 mt-1 bg-mm-surface border rounded-md shadow-lg max-h-80 overflow-y-auto z-50"
              id="segment-search-listbox"
              role="listbox"
              onMouseDown={(e) => e.preventDefault()}
            >
              {searchResults.length === 0 ? (
                <div className="p-3 text-sm text-mm-text-muted">No matching segments</div>
              ) : (
                <>
                  <div className="px-3 py-1.5 text-xs text-mm-text-muted border-b bg-mm-bg">
                    {searchResults.length >= 20 ? '20+' : searchResults.length} result{searchResults.length !== 1 ? 's' : ''}
                  </div>
                  {searchResults.map((segment, index) => {
                    const speaker = segment.speaker_id ? speakerLookup.get(segment.speaker_id) : null
                    const isFacilitator = speaker?.is_facilitator ?? false
                    return (
                      <button
                        key={segment.id}
                        data-search-result
                        role="option"
                        aria-selected={focusedSearchIndex === index}
                        className={`w-full text-left px-3 py-2 hover:bg-mm-surface-hover border-b last:border-b-0 flex items-start gap-2 ${focusedSearchIndex === index ? 'bg-mm-surface-hover' : ''}`}
                        onMouseEnter={() => setFocusedSearchIndex(index)}
                        onClick={() => {
                          revealSearchPick(segment)
                          onSelectionChange([segment.id])
                          setSearchOpen(false)
                          searchInputRef.current?.blur()
                        }}
                      >
                        <span className={`w-6 h-6 rounded-full text-xs font-semibold flex items-center justify-center ring-1 flex-shrink-0 mt-0.5 ${
                          isFacilitator
                            ? 'bg-purple-200 text-purple-800 ring-purple-300'
                            : 'bg-orange-200 text-orange-800 ring-orange-300'
                        }`}>
                          {getSpeakerInitials(segment.speaker_name || '')}
                        </span>
                        <span className="text-xs text-mm-text-secondary line-clamp-2">
                          {renderSearchSnippet(segment.text, textFilter)}
                        </span>
                      </button>
                    )
                  })}
                </>
              )}
            </div>
          )}
        </div>

        {/* Codes header (#739: Codes -> Notes on every coding surface) */}
        {showCodes && (
          <div data-col="codes" className="w-[160px] flex-shrink-0 flex items-center gap-1.5">
            <span className="bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300 rounded-full px-2.5 py-0.5 text-xs font-medium">Codes</span>
            {coders && coders.length > 1 && coderFilterHidden && !isAllowList(coderFilterHidden) && onCoderFilterChange && !hideCoderFilter && (
              <CoderFilterPopover
                coders={coders}
                activeCoderId={activeCoderId ?? null}
                hidden={coderFilterHidden}
                onChange={onCoderFilterChange}
                activeCoderIds={coderActiveIds}
                extraCoders={coderExtra}
                showArchived={coderShowArchived}
                onShowArchivedChange={onCoderShowArchivedChange}
              />
            )}
          </div>
        )}

        {/* Notes header — #739 put this last, so it needs the SAME 40px track
            the row cell declares. It had no width at all: harmless while Codes
            was last on both (the flexible text column absorbed the difference),
            and the #666/#741 misalignment the moment Notes became the trailing
            track. */}
        {showNotes && (
          <div data-col="notes" className="w-[40px] flex-shrink-0 flex items-center justify-center gap-1">
            <span className="bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300 rounded-full px-2 py-0.5 text-xs font-medium">Notes</span>
            {hasActiveFilters && (
              <Button
                variant="ghost"
                size="sm"
                className="h-5 px-1 text-xs"
                onClick={clearFilters}
                title="Clear all filters"
              >
                <X className="w-3 h-3" />
              </Button>
            )}
          </div>
        )}
      </div>

      {/* Virtualized List — `min-h-0` lets it shrink below its content (#1513) */}
      <div className="flex-1 min-h-0 relative">
        {/* Merge/Group Action Bar - overlaid so it doesn't shift the transcript */}
        {selectedSegments.length > 1 && areSelectedAdjacent() && noneSelectedGrouped && (onMergeSegments || onGroupSegments) && (
          <div className="absolute top-0 left-0 right-0 z-10 bg-emerald-50 border-b border-emerald-200 px-4 py-2 flex items-center justify-between shadow-xs">
            <span className="text-sm text-emerald-700">
              {selectedSegments.length} adjacent segments selected
            </span>
            <div className="flex items-center gap-2">
              {canGroupSelected && onGroupSegments && (
                <Button
                  size="sm"
                  variant="default"
                  className="bg-teal-600 hover:bg-teal-700"
                  onClick={() => {
                    const sortedIds = segments
                      .filter(s => selectedSegments.includes(s.id))
                      .sort((a, b) => a.sequence_order - b.sequence_order)
                      .map(s => s.id)
                    onGroupSegments(sortedIds)
                  }}
                  title="Code these segments as one unit — they stay separate segments (can be ungrouped)"
                >
                  <Users className="w-4 h-4 mr-1" />
                  Group Segments
                </Button>
              )}
              {onMergeSegments && (
                <Button
                  size="sm"
                  variant="default"
                  className="bg-emerald-600 hover:bg-emerald-700"
                  onClick={() => {
                    const sortedIds = segments
                      .filter(s => selectedSegments.includes(s.id))
                      .sort((a, b) => a.sequence_order - b.sequence_order)
                      .map(s => s.id)
                    onMergeSegments(sortedIds)
                  }}
                  title="Combine these segments into a single segment (can be unmerged)"
                >
                  <Merge className="w-4 h-4 mr-1" />
                  Merge Segments
                </Button>
              )}
            </div>
          </div>
        )}

        {segmentsLoad.status !== 'ready' ? (
          /* #963 Tier 2 — "there are none" is a claim only an ANSWERED list may
             make. ⚠️ The gate is `!== 'ready'` and NOT `|| load.retrying`:
             `LoadState` already keeps the failure notice mounted through a retry
             (status is 'loading' then, with nothing cached), and adding the
             disjunct here would hold that notice for a render AFTER a retry
             SUCCEEDED — `inFlight` outlives `data` arriving by one tick. */
          <LoadState
            load={segmentsLoad}
            loadingLabel="Loading segments…"
            failedTitle="This transcript could not be loaded"
            landingRef={retryLanding}
          />
        ) : segments.length === 0 ? (
          <div className="p-8 text-center text-mm-text-muted">
            {hasActiveFilters ? (
              <div>
                <p>No segments match your filters</p>
                <Button variant="link" onClick={clearFilters} className="mt-2">
                  Clear filters
                </Button>
              </div>
            ) : (
              'No segments found'
            )}
          </div>
        ) : (
          <Virtuoso
            ref={listRef}
            scrollerRef={gutter.setScroller}
            totalCount={segments.length}
            itemContent={itemContent}
            components={transcriptComponents}
            context={listContext}
            overscan={200}
          />
        )}
      </div>

      {/* Split toolbar - floating near text selection */}
      {splitSelection && onSplitSegment && (
        <SplitToolbar
          position={splitSelection.rect}
          onSplit={handleSplit}
          onCancel={handleCancelSplit}
        />
      )}

      {/* Split selection announcements */}
      <div role="status" aria-live="polite" className="sr-only">{splitAnnouncement}</div>
    </div>
  )
}

