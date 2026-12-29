import React, { useState, useEffect, useRef, useMemo } from 'react'
import { Link } from 'react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { SELECTED_TINT } from '@/lib/selection'
import { optionPositionAria } from '@/lib/listbox-aria'
import { Quote, Paperclip, Check, Plus } from 'lucide-react'
import { type Segment, type SegmentExcerptInfo, type Code, type Coder, type Speaker, segmentsApi, speakersApi } from '@/lib/api'
import type { ListStatus } from '@/lib/list-status'
import { keyboardToOpenScale } from '@/lib/rating-strip-focus'
import { isWholeExcerpt } from '@/lib/excerpt-shape'
import InlineCodeActions from '@/components/qualitative-analysis/InlineCodeActions'
import { highlightText } from '@/components/qualitative-analysis/highlight-text'
import { getSpeakerInitials, getInitialsBadgeColors } from '@/lib/conversation-import-utils'
import { formatTimestamp, cn, getCodeColor, getContrastColor, hexToRowBg, hexToRowHoverBg } from '@/lib/utils'
import { useTheme } from '@/lib/theme-context'
import { useCodeShortcutLabels } from '@/hooks/useCodeShortcutLabels'
import { isCodeAppliedByActiveCoder } from '@/lib/coding-progress'
import { invalidateAfterRating, invalidateDerivedCounts } from '@/lib/coding-cache'
import type { CoderLens } from '@/lib/coder-color'
import type { FloatingCoords } from '@/lib/floating-utils'
import { ColorSwatchPicker } from '@/components/ColorSwatchPicker'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubTrigger,
  ContextMenuSubContent,
} from '@/components/ui/context-menu'
import {
  Tooltip,
  TooltipContent,
  TooltipPortal,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useDialogFromSelectItem } from '@/hooks/useDialogFromSelectItem'
import { sliceByCodePoints, codePointLength } from '@/lib/text-offsets'
import { quoteRuns, quoteRunClass, quoteLabel, compareQuotesInPassageOrder } from '@/lib/quote-runs'
import { mergeSelectedLabel, ROW_MENU } from '@/lib/row-menu-vocabulary'
import { REJOIN_SAYS, UNMERGE_SAYS } from '@/lib/segment-undo-copy'
import { aboutPerson, personPagePath } from '@/lib/person-page'
import { participantName } from '@/lib/participant-naming'

/** The speaker list's last item (#2053). Not a number, so it can never be a speaker's id. */
const NEW_SPEAKER = '__new__'

// Speaker background colors using mm-* tokens (dark mode aware)
const SPEAKER_BG_TOKENS = [
  'bg-[hsl(var(--mm-speaker-1))]',
  'bg-[hsl(var(--mm-speaker-2))]',
  'bg-[hsl(var(--mm-speaker-3))]',
  'bg-[hsl(var(--mm-speaker-4))]',
  'bg-[hsl(var(--mm-speaker-5))]',
  'bg-[hsl(var(--mm-speaker-6))]',
]
const FACILITATOR_BG_TOKEN = 'bg-[hsl(var(--mm-speaker-facilitator))]'

// Speaker hover colors — intensified version of each speaker's hue
const SPEAKER_HOVER_TOKENS = [
  'hover:bg-[hsl(var(--mm-speaker-1-hover))]',
  'hover:bg-[hsl(var(--mm-speaker-2-hover))]',
  'hover:bg-[hsl(var(--mm-speaker-3-hover))]',
  'hover:bg-[hsl(var(--mm-speaker-4-hover))]',
  'hover:bg-[hsl(var(--mm-speaker-5-hover))]',
  'hover:bg-[hsl(var(--mm-speaker-6-hover))]',
]
const FACILITATOR_HOVER_TOKEN = 'hover:bg-[hsl(var(--mm-speaker-facilitator-hover))]'

// Get speaker background color based on color_index and is_facilitator status
function getSpeakerBgColor(colorIndex: number, isFacilitator: boolean): string {
  if (isFacilitator) return FACILITATOR_BG_TOKEN
  return SPEAKER_BG_TOKENS[colorIndex % SPEAKER_BG_TOKENS.length]
}

// Get speaker hover color — same hue but intensified
function getSpeakerHoverColor(colorIndex: number, isFacilitator: boolean): string {
  if (isFacilitator) return FACILITATOR_HOVER_TOKEN
  return SPEAKER_HOVER_TOKENS[colorIndex % SPEAKER_HOVER_TOKENS.length]
}

/**
 * *About <name>* (row 63, D422): opens the page of the person speaking. A speaker nobody linked, and
 * a joined turn's, has nobody to open, so the item is absent. A component of its own because it is
 * mounted only while the menu is open: every row would otherwise search the speakers as it draws.
 */
function AboutSpeakerItem({ projectId, speakerId, speakers }: {
  projectId: number
  speakerId: number | null
  speakers: Speaker[] | undefined
}) {
  const person = speakers?.find(s => s.id === speakerId)?.participant
  if (!person) return null
  return (
    <ContextMenuItem asChild>
      <Link to={personPagePath(projectId, person.id)}>
        <span className="truncate max-w-64">{aboutPerson(participantName(person))}</span>
      </Link>
    </ContextMenuItem>
  )
}


interface SegmentRowProps {
  segment: Segment
  isSelected: boolean
  /**
   * #1077 (c) — draw the orange "uncoded" ring. Decided by the WORKBENCH, from the
   * same set `j` jumps through (`isSegmentCodedVisible` under the gauge's lens,
   * machine coders excluded, facilitator turns never), never from this row's own
   * code list: `applied_codes.length === 0` counted a model's labels and
   * universal-only markers as coding, and while blind it left a turn only a
   * colleague had coded with no chip and no ring — which said someone had.
   * The ClipTimeline `clipFill` precedent: the component cannot derive it.
   */
  isUncoded: boolean
  onClick: (e: React.MouseEvent) => void
  conversationId: number
  codes: Code[]
  /**
   * #751 — 1-based position in the navigable set, and that set's size. Required
   * because the listbox is virtualised: without them a screen reader counts the
   * DOM and announces the render window's size as the list length. See
   * `lib/listbox-aria.ts`.
   */
  positionInSet: number
  setSize: number
  // Merge support
  canMergeWithPrev?: boolean
  canMergeWithNext?: boolean
  canMergeSelected?: boolean
  selectedCount?: number
  onMergeWithPrev?: () => void
  onMergeWithNext?: () => void
  onMergeSelected?: () => void
  // Unmerge support
  onUnmerge?: () => void
  // Unsplit/rejoin support
  onUnsplit?: () => void
  // Click handler for notes (Item 66)
  onNoteClick?: (noteId: number) => void
  // Inline editing props (Issues 101 & 102)
  isEditing?: boolean
  editField?: 'text' | 'speaker'
  onStartEdit?: (segmentId: number, field: 'text' | 'speaker') => void
  onCancelEdit?: () => void
  onSaveEdit?: (segmentId: number, update: { text?: string; speaker_id?: number }) => void
  /** #2053 — *New speaker…*, the last item of the speaker list. Absent, it is not offered. */
  onNewSpeaker?: (segmentId: number) => void
  speakers?: Speaker[]
  // Excerpt toggle (quote)
  onToggleQuote?: (segmentId: number) => void
  onSaveExcerpt?: (segmentId: number, startOffset: number, endOffset: number) => void
  onDeleteExcerpt?: (excerptId: number) => void
  onAddNoteToExcerpt?: (excerptId: number, segmentId: number) => void
  // Search highlighting (Issue 112)
  searchHighlight?: string
  // Group support (Phase 8)
  groupPosition?: 'first' | 'middle' | 'last' | 'solo' | null
  canGroupSelected?: boolean
  onGroupSelected?: () => void
  isGrouped?: boolean
  onUngroup?: () => void
  groupAriaLabel?: string
  // Context menu actions
  onContextCodeApply?: (segmentId: number, codeId: number) => void
  onContextCreateCode?: (coords: FloatingCoords) => void
  onContextCreateNote?: (segmentId: number, coords: FloatingCoords) => void
  // Right-click selection (select if not already selected, like ByTextTable)
  onRightClickSelect?: () => void
  // Split from context menu
  onSplitAtSelection?: () => void
  // Text selection within this segment (for highlight + copy)
  textSelection?: { start: number; end: number } | null
  // Column visibility toggles
  showTimestamps?: boolean
  showNotes?: boolean
  showCodes?: boolean
  projectId?: number
  allCodes?: Code[]
  /** #961 — whether `allCodes` is an answer; the add-code popover reads it. */
  codesStatus: ListStatus
  codeMap?: Map<number, Code>
  onCodeChange?: () => void
  /** Clicking an applied-code chip pivots to that code in the codes panel (#422a). */
  onFocusCode?: (codeId: number) => void
  /**
   * #875 / #868 (e-f) — the HOST owns the chip's gestures and the rate menu, so
   * the rating capture, the history entry and the strip live in one place per
   * workbench. Optional: the read-only fallback branch below renders no chips.
   */
  onChipRemove?: (segmentId: number, codeId: number) => void
  onChipApply?: (segmentId: number, codeId: number) => void
  onRateCode?: (segmentId: number, code: Code) => void
  ratableCodesFor?: (segmentId: number) => Code[]
  /** Track J · J1: user_id → Coder lens for attribution badges (only set in multi-coder mode). */
  coderMap?: Map<number, Coder>
  /** Track J · J1: coder ids hidden by the visibility filter (chips by these coders are hidden). */
  hiddenCoderIds?: CoderLens
  /** Track J · J1: the active coder, so the context-menu "applied" check is per-me (#446). */
  activeCoderId?: number | null
}

function SegmentRow({
  segment,
  isSelected,
  isUncoded,
  onClick,
  conversationId,
  codes,
  canMergeWithPrev,
  canMergeWithNext,
  canMergeSelected,
  selectedCount = 0,
  onMergeWithPrev,
  onMergeWithNext,
  onMergeSelected,
  onUnmerge,
  onUnsplit,
  onNoteClick,
  isEditing = false,
  editField = 'text',
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onNewSpeaker,
  onToggleQuote,
  onSaveExcerpt,
  onDeleteExcerpt,
  onAddNoteToExcerpt,
  speakers = [],
  searchHighlight,
  groupPosition = null,
  canGroupSelected,
  onGroupSelected,
  isGrouped,
  onUngroup,
  groupAriaLabel,
  onContextCodeApply,
  onContextCreateCode,
  onContextCreateNote,
  onRightClickSelect,
  onSplitAtSelection,
  textSelection,
  showTimestamps = true,
  showNotes = true,
  showCodes = true,
  projectId,
  allCodes,
  codesStatus,
  codeMap,
  onCodeChange,
  onFocusCode,
  onChipRemove,
  onChipApply,
  onRateCode,
  ratableCodesFor,
  coderMap,
  hiddenCoderIds,
  activeCoderId,
  positionInSet,
  setSize,
}: SegmentRowProps) {
  const queryClient = useQueryClient()
  const { isDark } = useTheme()
  const [showUnmergeDialog, setShowUnmergeDialog] = useState(false)
  const [showUnsplitDialog, setShowUnsplitDialog] = useState(false)
  const lastCoordsRef = useRef<FloatingCoords>({ x: 0, y: 0 })

  // Inline editing local state (Issues 101 & 102)
  const [editText, setEditText] = useState(segment.text)
  const [editSpeakerId, setEditSpeakerId] = useState(segment.speaker_id)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const editContainerRef = useRef<HTMLDivElement>(null)

  // #2053 — *New speaker…* is an item of the speaker list, so its dialog opens only once the
  // list has closed (#1994). Closing it ends the edit, which takes the trigger with it.
  const newSpeakerFromList = useDialogFromSelectItem(() => onNewSpeaker?.(segment.id))

  // Derived: does the current text differ from the original?
  const hasTextChanges = isEditing && editField === 'text' && editText !== segment.text

  // Reset local edit state when entering edit mode
  /* eslint-disable react-hooks/set-state-in-effect -- initialize edit fields when edit mode starts */
  useEffect(() => {
    if (isEditing) {
      setEditText(segment.text)
      setEditSpeakerId(segment.speaker_id)
      if (editField === 'text') {
        // Focus textarea after render
        setTimeout(() => textareaRef.current?.focus(), 0)
      }
    }
  }, [isEditing, segment.text, segment.speaker_id, editField])
  /* eslint-enable react-hooks/set-state-in-effect */

  // Click-outside detection for text editing
  useEffect(() => {
    if (!isEditing || editField !== 'text') return

    const handleClickOutside = (e: MouseEvent) => {
      if (editContainerRef.current && !editContainerRef.current.contains(e.target as Node)) {
        if (hasTextChanges) {
          // Absorb the click and keep textarea focused for Enter/Escape
          e.stopPropagation()
          e.preventDefault()
          textareaRef.current?.focus()
        } else {
          onCancelEdit?.()
        }
      }
    }

    // Use capture phase to intercept before other handlers
    // Small delay to avoid catching the initial double-click that opened the edit
    const timer = setTimeout(() => {
      document.addEventListener('mousedown', handleClickOutside, true)
    }, 0)

    return () => {
      clearTimeout(timer)
      document.removeEventListener('mousedown', handleClickOutside, true)
    }
  }, [isEditing, editField, hasTextChanges, onCancelEdit])

  const codeIdToShortcutLabel = useCodeShortcutLabels(codes)
  const updateSpeakerMutation = useMutation({
    mutationFn: (isFacilitator: boolean) =>
      segmentsApi.updateSpeakerRole(conversationId, segment.id, isFacilitator),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['segments', conversationId] })
      // #1333 — a speaker's role decides which turns are reliability units (and
      // which frequencies count them), so the figures move with it — and which
      // ratings reach a participant's score, so the rating figures and the
      // participant table's "out of date" marker move too (the server marks it).
      if (projectId) {
        invalidateDerivedCounts(queryClient, projectId)
        invalidateAfterRating(queryClient, projectId)
      }
    },
  })

  const updateSpeakerColorMutation = useMutation({
    mutationFn: (color: string | null) =>
      speakersApi.updateColor(projectId!, segment.speaker_id!, color),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['segments', conversationId] })
      queryClient.invalidateQueries({ queryKey: ['speakers', projectId] })
    },
  })

  // Render text with sub-segment excerpt highlights.
  //
  // #1324: quotes may OVERLAP and NEST, so the passage is drawn as RUNS from a
  // boundary sweep (`lib/quote-runs.ts`) — every character exactly once, each run
  // tinted by how many quotes cover it. One element per quote drew shared words twice,
  // and `charOffsetInElement` reads this element's rendered text.
  //
  // 🔴 Nothing but the passage's own characters may sit inside the
  // `[data-segment-id]` element. The note tooltip is therefore PORTALLED: the shared
  // `TooltipContent` renders in place, so an open tooltip put its note preview —
  // twice, with Radix's visually-hidden copy — into this element's text, and a
  // selection made while it was open (or fading out) resolved to other words.
  const renderTextWithExcerpts = (text: string, excerpts: SegmentExcerptInfo[]) => {
    const runs = quoteRuns(text, excerpts)
    if (!runs.some(r => r.quoteIds.length > 0)) return text

    const byId = new Map(excerpts.map(e => [e.id, e]))
    return (
      <>
        {runs.map((run, i) => {
          const words = sliceByCodePoints(text, run.start, run.end)
          if (run.quoteIds.length === 0) {
            return <React.Fragment key={`t${run.start}`}>{words}</React.Fragment>
          }
          // Round and pad only a highlight's OUTER edges, so a single quote looks as
          // it always did and a nested one shows no seam between its runs.
          const opensHighlight = i === 0 || runs[i - 1].quoteIds.length === 0
          const closesHighlight = i === runs.length - 1 || runs[i + 1].quoteIds.length === 0
          const markEl = (
            <mark
              key={`q${run.start}`}
              data-quote-ids={run.quoteIds.join(' ')}
              className={cn(
                quoteRunClass(run.quoteIds.length),
                opensHighlight && 'rounded-l-sm pl-px',
                closesHighlight && 'rounded-r-sm pr-px',
              )}
            >
              {words}
            </mark>
          )
          const covering = run.quoteIds
            .map(id => byId.get(id))
            .filter((e): e is SegmentExcerptInfo => e !== undefined)
          const noted = covering.filter(e => e.has_note && e.note_preview)
          // One quote: the tooltip it always had, its note if it has one. Two or more: every
          // covering quote BY ITS WORDS — crossing and nested pairs draw the same
          // tints, so the words are what tell the researcher which quotes these are.
          if (covering.length < 2 && noted.length === 0) return markEl
          return (
            <Tooltip key={`q${run.start}`}>
              <TooltipTrigger asChild>{markEl}</TooltipTrigger>
              <TooltipPortal>
                <TooltipContent side="top" className="max-w-xs space-y-1">
                  {covering.length > 1 && (
                    <p className="text-xs font-medium">{covering.length} quotes overlap here</p>
                  )}
                  {covering.map(e => (covering.length > 1 || e.has_note) && (
                    <p key={e.id} className="text-xs flex items-start gap-1.5">
                      {e.has_note && e.note_preview && (
                        <Paperclip className="w-3 h-3 mt-0.5 flex-shrink-0 text-amber-500" />
                      )}
                      <span>
                        {covering.length > 1 && `“${quoteLabel(text, e.start_offset!, e.end_offset!)}”`}
                        {covering.length > 1 && e.has_note && e.note_preview && ' — '}
                        {e.has_note && e.note_preview}
                      </span>
                    </p>
                  ))}
                </TooltipContent>
              </TooltipPortal>
            </Tooltip>
          )
        })}
      </>
    )
  }

  // Visual treatment based on speaker role and coding status
  const hasCustomColor = !!segment.speaker_color
  const getBackgroundClass = () => {
    if (isSelected) return SELECTED_TINT
    // Custom hex color → use inline style instead of Tailwind token
    if (hasCustomColor) {
      return isUncoded ? 'ring-1 ring-inset ring-orange-200 dark:ring-orange-800' : ''
    }
    // Use speaker color based on color_index
    const speakerBg = getSpeakerBgColor(segment.speaker_color_index || 0, segment.is_facilitator)
    // For uncoded participant segments, add a subtle indicator (#1077 c: the
    // workbench's decision — see `isUncoded`).
    if (isUncoded) {
      return `${speakerBg} ring-1 ring-inset ring-orange-200 dark:ring-orange-800`
    }
    return speakerBg
  }

  // Inline style for custom speaker color row backgrounds
  const customRowStyle = useMemo(() => {
    if (!hasCustomColor || isSelected) return undefined
    return {
      backgroundColor: hexToRowBg(segment.speaker_color!, isDark),
    } as React.CSSProperties
  }, [hasCustomColor, segment.speaker_color, isSelected, isDark])

  const getTextClass = () => {
    if (segment.is_facilitator) return 'text-mm-text-secondary'
    return 'text-mm-text'
  }

  // Get code info for tooltip
  const getCodeInfo = (codeId: number) => {
    const code = codeMap?.get(codeId)
    if (!code) return { name: 'Unknown', description: '', color: '#6b7280' }
    return { name: code.name, description: code.description || '', color: getCodeColor(code) }
  }

  return (
    <TooltipProvider delayDuration={300}>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            id={`segment-${segment.id}`}
            className={cn(
              'px-4 py-2 h-full cursor-pointer transition-colors group/row relative',
              isSelected
                ? 'hover:bg-mm-blue/20'
                : hasCustomColor
                  ? ''
                  : getSpeakerHoverColor(segment.speaker_color_index || 0, segment.is_facilitator),
              getBackgroundClass(),
              groupPosition && 'border-l-[3px] border-teal-400 dark:border-teal-600',
              isSelected && 'border-l-[3px] border-[hsl(var(--mm-blue)/0.7)]',
            )}
            style={customRowStyle}
            onMouseEnter={hasCustomColor && !isSelected ? (e) => {
              (e.currentTarget as HTMLElement).style.backgroundColor = hexToRowHoverBg(segment.speaker_color!, isDark)
            } : undefined}
            onMouseLeave={hasCustomColor && !isSelected ? (e) => {
              (e.currentTarget as HTMLElement).style.backgroundColor = hexToRowBg(segment.speaker_color!, isDark)
            } : undefined}
            // #436: option role makes aria-selected valid (the listbox is the
            // Virtuoso List in TranscriptPanel; Item wrappers are role=presentation
            // so the listbox→option ownership survives the virtualization layer).
            role="option"
            aria-selected={isSelected}
            aria-description={groupAriaLabel}
            // #751: the virtualised listbox's real length (lib/listbox-aria.ts).
            {...optionPositionAria(positionInSet, setSize)}
            onContextMenu={(e) => {
              const rect = e.currentTarget.getBoundingClientRect()
              lastCoordsRef.current = {
                x: e.clientX,
                y: e.clientY,
                anchorRect: { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right },
              }
              if (!isSelected) onRightClickSelect?.()
            }}
            onMouseDown={(e) => {
              // Don't handle row selection while editing
              if (isEditing) return
              // Handle selection on mousedown instead of click
              // This fires before blur events can interfere
              if (e.button === 0) { // Left click only
                onClick(e)
              }
            }}
          >
            {/* Group bracket tooltip trigger (Phase 8) */}
            {groupPosition && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <div className="absolute left-0 top-0 bottom-0 w-2 cursor-default" aria-label="Segment group" role="img" />
                </TooltipTrigger>
                <TooltipContent side="right">
                  <p className="text-xs">Grouped for coding (g to ungroup)</p>
                </TooltipContent>
              </Tooltip>
            )}
            <div className="flex items-start gap-3">
              {/* Quote/Excerpt gutter */}
              {/* #785 — three things, all of them the same control's business.
                *
                * (a) `tabIndex` follows selection. This leaked ONE stop on EVERY
                *     row, and with the note badges beside it a segment cost 1+N.
                *     Ungated it is the row's only tab stop, so a keyboard tour of
                *     a transcript was a tour of quote buttons.
                * (b) The name says the ACTION and WHICH ROW. Twenty identical
                *     "No excerpts" announcements name nothing (#559); `tabIndex`
                *     does not remove it from the accessibility tree, so a
                *     browse-mode reader still meets all of them.
                * (c) The pressed STATE is `aria-pressed`, not words in the name.
                *     A toggle's state belongs there — it announces the change
                *     without re-reading the whole name, which is the mechanism
                *     #770 is about.
                *
                * ⚠️ The two excerpt reads below are DIFFERENT FACTS and must not
                * be re-merged (#790). The amber fill is shape-AGNOSTIC — "does
                * this segment carry any quote", the display question. The pressed
                * state is shape-EXACT via `isWholeExcerpt`, because that is what
                * this button's toggle creates and deletes. They were one
                * expression, so a segment with only a char-range quote announced
                * "Has excerpts" while pressing it ADDED a whole-segment one — and
                * the context menu one screen down, firing the SAME handler, had
                * the shape-exact test all along. */}
              <button
                className={cn(
                  'w-5 flex-shrink-0 pt-0.5 focus:outline-none transition-colors',
                  segment.excerpts.length > 0
                    ? 'text-amber-400'
                    : 'text-mm-text-faint hover:text-amber-400 opacity-0 group-hover/row:opacity-100 focus:opacity-100'
                )}
                onClick={(e) => {
                  e.stopPropagation()
                  onToggleQuote?.(segment.id)
                }}
                onMouseDown={(e) => e.stopPropagation()}
                tabIndex={isSelected ? undefined : -1}
                title={segment.excerpts.some(isWholeExcerpt) ? 'Unquote segment' : 'Quote segment'}
                aria-label={`Quote segment ${positionInSet}`}
                aria-pressed={segment.excerpts.some(isWholeExcerpt)}
              >
                <Quote className={cn('w-4 h-4', segment.excerpts.length > 0 && 'fill-amber-400')} />
              </button>

              {/* Timestamp */}
              {showTimestamps && (
                <div className="w-16 flex-shrink-0 text-xs text-mm-text-muted font-mono pt-0.5">
                  {formatTimestamp(segment.start_time)}
                </div>
              )}

              {/* Speaker */}
              <div className="w-28 flex-shrink-0 flex items-center gap-1.5">
                {isEditing && editField === 'speaker' ? (
                  <Select
                    value={String(editSpeakerId || '')}
                    onValueChange={(value) => {
                      if (value === NEW_SPEAKER) {
                        newSpeakerFromList.request()
                        return
                      }
                      const newSpeakerId = parseInt(value)
                      setEditSpeakerId(newSpeakerId)
                      onSaveEdit?.(segment.id, { speaker_id: newSpeakerId })
                    }}
                    open={true}
                    onOpenChange={(open) => {
                      if (!open) onCancelEdit?.()
                    }}
                  >
                    <SelectTrigger
                      ref={newSpeakerFromList.triggerRef}
                      aria-label="Speaker"
                      className="h-7 text-xs w-full"
                      onKeyDown={(e) => {
                        e.stopPropagation()
                        if (e.key === 'Escape') {
                          e.preventDefault()
                          onCancelEdit?.()
                        } else if (e.key === 'Tab' && e.shiftKey) {
                          e.preventDefault()
                          onStartEdit?.(segment.id, 'text')
                        }
                      }}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent onCloseAutoFocus={newSpeakerFromList.onCloseAutoFocus}>
                      {speakers.map((speaker) => (
                        <SelectItem key={speaker.id} value={String(speaker.id)}>
                          <span className={cn(
                            speaker.is_facilitator ? 'text-purple-700' : 'text-orange-700'
                          )}>
                            {speaker.name}
                          </span>
                        </SelectItem>
                      ))}
                      {onNewSpeaker && (
                        <>
                          {speakers.length > 0 && <SelectSeparator />}
                          <SelectItem value={NEW_SPEAKER} className="font-medium">
                            <span className="flex items-center gap-1">
                              <Plus className="w-3 h-3" />
                              New speaker…
                            </span>
                          </SelectItem>
                        </>
                      )}
                    </SelectContent>
                  </Select>
                ) : (
                  <>
                    {/* Initials badge */}
                    <span
                      className={cn(
                        'w-6 h-6 rounded-full text-xs font-semibold flex items-center justify-center ring-1 flex-shrink-0',
                        segment.speaker_color ? 'ring-black/10 dark:ring-white/20' : getInitialsBadgeColors(segment.is_facilitator)
                      )}
                      style={segment.speaker_color ? { backgroundColor: segment.speaker_color, color: getContrastColor(segment.speaker_color) } : undefined}
                      title={segment.speaker_name || 'Unknown'}
                    >
                      {getSpeakerInitials(segment.speaker_name)}
                    </span>
                    {/* Speaker name - click to edit */}
                    <span
                      className={cn(
                        'text-sm font-medium truncate cursor-pointer hover:underline',
                        segment.is_facilitator ? 'text-mm-text-muted' : 'text-mm-text'
                      )}
                      title={`${segment.speaker_name || 'Unknown'} (click to change)`}
                      onClick={(e) => {
                        e.stopPropagation()
                        onStartEdit?.(segment.id, 'speaker')
                      }}
                    >
                      {segment.speaker_name || 'Unknown'}
                    </span>
                  </>
                )}
              </div>

              {/* Text */}
              {isEditing && editField === 'text' ? (
                <div className="flex-1" ref={editContainerRef}>
                  <textarea
                    ref={textareaRef}
                    aria-label="Edit segment text"
                    className="w-full text-sm leading-relaxed border rounded px-2 py-1 focus:outline-none focus:ring-1 focus:ring-emerald-500 resize-none"
                    value={editText}
                    rows={Math.max(2, Math.ceil(editText.length / 80))}
                    onChange={(e) => setEditText(e.target.value)}
                    onKeyDown={(e) => {
                      e.stopPropagation()
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault()
                        if (editText.trim() && editText !== segment.text) {
                          onSaveEdit?.(segment.id, { text: editText.trim() })
                        } else {
                          onCancelEdit?.()
                        }
                      } else if (e.key === 'Escape') {
                        e.preventDefault()
                        onCancelEdit?.()
                      } else if (e.key === 'Tab' && !e.shiftKey) {
                        e.preventDefault()
                        // Save text if changed, then switch to speaker edit
                        if (editText.trim() && editText !== segment.text) {
                          onSaveEdit?.(segment.id, { text: editText.trim() })
                        }
                        onStartEdit?.(segment.id, 'speaker')
                      }
                    }}
                    onMouseDown={(e) => e.stopPropagation()}
                  />
                  {hasTextChanges && (
                    <div className="mt-1 text-xs bg-amber-50 border border-amber-200 rounded px-2 py-1 text-amber-700">
                      Save changes? <kbd className="px-1 py-0.5 bg-amber-100 rounded text-[11px] font-mono">Enter</kbd> to save · <kbd className="px-1 py-0.5 bg-amber-100 rounded text-[11px] font-mono">Esc</kbd> to discard
                    </div>
                  )}
                </div>
              ) : (
                <div
                  data-segment-id={segment.id}
                  className={cn('flex-1 text-sm leading-relaxed cursor-text', getTextClass())}
                  onDoubleClick={(e) => {
                    e.stopPropagation()
                    onStartEdit?.(segment.id, 'text')
                  }}
                >
                  {textSelection && textSelection.start < textSelection.end && searchHighlight
                    ? <>
                        {highlightText(sliceByCodePoints(segment.text, 0, textSelection.start), searchHighlight)}
                        <mark className="bg-mm-blue/30 text-foreground rounded-sm px-px">
                          {highlightText(sliceByCodePoints(segment.text, textSelection.start, textSelection.end), searchHighlight)}
                        </mark>
                        {highlightText(sliceByCodePoints(segment.text, textSelection.end, codePointLength(segment.text)), searchHighlight)}
                      </>
                    : searchHighlight
                      ? highlightText(segment.text, searchHighlight)
                      : textSelection && textSelection.start < textSelection.end
                        ? <>
                            {sliceByCodePoints(segment.text, 0, textSelection.start)}
                            <mark className="bg-mm-blue/30 text-foreground rounded-sm px-px">{sliceByCodePoints(segment.text, textSelection.start, textSelection.end)}</mark>
                            {sliceByCodePoints(segment.text, textSelection.end, codePointLength(segment.text))}
                          </>
                        : renderTextWithExcerpts(segment.text, segment.excerpts)}
                </div>
              )}

              {/* Codes column (#739: Codes -> Notes on every coding surface) */}
              {showCodes && <div data-col="codes" className="w-[160px] flex-shrink-0 flex items-center">
                {onCodeChange && allCodes && codeMap && projectId ? (
                  <InlineCodeActions
                    tabbable={isSelected}
                    projectId={projectId}
                    itemType="segment"
                    itemId={segment.id}
                    appliedCodeIds={segment.applied_codes}
                    codeMap={codeMap}
                    allCodes={allCodes}
                    codesStatus={codesStatus}
                    // #1592: a remove only on the active coder's own chip.
                    viewer={{ coderId: activeCoderId ?? null }}
                    onCodeChange={onCodeChange}
                    onFocusCode={onFocusCode}
                    coderMap={coderMap}
                    appliedCodeDetails={segment.applied_code_details}
                    hiddenCoderIds={hiddenCoderIds}
                    // #875 — the host owns both gestures, so the `×` captures the
                    // rating and is undoable with Ctrl+Z like every sibling door,
                    // and the `+ Add code` apply opens the rating strip (#868 e).
                    onRemoveCode={onChipRemove ? (codeId) => onChipRemove(segment.id, codeId) : undefined}
                    onApplyCode={onChipApply ? (codeId) => onChipApply(segment.id, codeId) : undefined}
                  />
                ) : (
                  <div className="flex flex-wrap gap-1">
                    {/* Read-only fallback: distinct codes only (the bare array is
                        per-coder; dedupe to avoid duplicate keys/chips — #441). */}
                    {[...new Set(segment.applied_codes)].map((codeId) => {
                      const codeInfo = getCodeInfo(codeId)
                      return (
                        <span
                          key={codeId}
                          className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-medium text-white truncate max-w-[60px]"
                          style={{ backgroundColor: codeInfo.color || '#6b7280' }}
                          title={codeInfo.name}
                        >
                          {codeInfo.name}
                        </span>
                      )
                    })}
                  </div>
                )}
              </div>}

              {/* Notes column — the narrow indicator sits at the row end (#739) */}
              {showNotes && <div data-col="notes" className="w-[40px] flex-shrink-0 flex flex-col items-center justify-center gap-0.5">
                {segment.attached_notes && segment.attached_notes.length > 0 && segment.attached_notes.map(note => (
                  <Tooltip key={note.id}>
                    <TooltipTrigger asChild>
                      <button
                        className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-400 text-[10px] font-medium hover:bg-amber-200 dark:hover:bg-amber-800/50 transition-colors focus:outline-none focus:ring-2 focus:ring-amber-500 focus:ring-offset-1"
                        onClick={(e) => {
                          e.stopPropagation()
                          onNoteClick?.(note.id)
                        }}
                        /* #785: a note badge is a row control like any other — a
                         * segment with three notes was three more stops on a row
                         * the researcher had not selected, and the name said which
                         * NOTE but never which segment. The Observations clip row
                         * has carried both of these since #771/#747; this is the
                         * surface that never got them, which is also the one where
                         * the row count is largest. */
                        tabIndex={isSelected ? undefined : -1}
                        aria-label={`Note ${note.sequence_number} on segment ${positionInSet}`}
                      >
                        {note.sequence_number}
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="top" className="max-w-xs">
                      Note {note.sequence_number} — click to view
                    </TooltipContent>
                  </Tooltip>
                ))}
              </div>}
            </div>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent onCloseAutoFocus={keyboardToOpenScale}>
          {/* ── Primary coding actions ── */}
          {onContextCodeApply && (
            <ContextMenuSub>
              {/* #1904 — the shared verbs are `lib/row-menu-vocabulary.ts`'s, in its order. */}
              <ContextMenuSubTrigger>{ROW_MENU.applyCode}</ContextMenuSubTrigger>
              <ContextMenuSubContent className="max-h-64 overflow-y-auto w-52">
                {onContextCreateCode && (
                  <>
                    <ContextMenuItem onClick={() => onContextCreateCode(lastCoordsRef.current)}>
                      New Code...
                    </ContextMenuItem>
                    <ContextMenuSeparator />
                  </>
                )}
                {codes.filter(c => c.is_active).map(code => {
                  const isApplied = isCodeAppliedByActiveCoder(segment.applied_code_details, segment.applied_codes, code.id, activeCoderId ?? null)
                  const label = codeIdToShortcutLabel.get(code.id) ?? ''
                  return (
                    <ContextMenuItem
                      key={code.id}
                      onClick={() => onContextCodeApply(segment.id, code.id)}
                    >
                      <span className="flex items-center gap-2 flex-1 min-w-0">
                        {isApplied && <Check className="w-3 h-3 text-green-600 flex-shrink-0" />}
                        <span
                          className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                          style={{ backgroundColor: getCodeColor(code) }}
                        />
                        <span className={cn('truncate', isApplied && 'font-bold')}>{code.name}</span>
                      </span>
                      {label && (
                        <span className="text-xs text-mm-text-faint ml-2 font-mono flex-shrink-0">{label}</span>
                      )}
                    </ContextMenuItem>
                  )
                })}
              </ContextMenuSubContent>
            </ContextMenuSub>
          )}
          {onContextCreateNote && (
            <ContextMenuItem onClick={() => onContextCreateNote(segment.id, lastCoordsRef.current)}>
              {ROW_MENU.addNote}
            </ContextMenuItem>
          )}
          {/* #868 (e/f) — the pointer route to re-rating. One item per code THIS
              coder has applied that declares a scale; `ratableCodes` already
              excludes a colleague's application and an inactive code, both of
              which the server would refuse. Absent when there is nothing to
              rate, rather than a permanently dead item. */}
          {onRateCode && ratableCodesFor?.(segment.id).map(code => (
            <ContextMenuItem key={`rate-${code.id}`} onClick={() => onRateCode(segment.id, code)}>
              Rate &ldquo;{code.name}&rdquo;… <span className="text-xs text-mm-text-faint ml-2 font-mono">r</span>
            </ContextMenuItem>
          ))}
          {/* Quote/Excerpt actions */}
          {textSelection && textSelection.start < textSelection.end && onSaveExcerpt && (
            <ContextMenuItem onClick={() => onSaveExcerpt(segment.id, textSelection.start, textSelection.end)}>
              {/* #1904 — was *Save Excerpt*: the one quoting item not saying "Quote". */}
              {ROW_MENU.quoteSelectedText}
            </ContextMenuItem>
          )}
          {onToggleQuote && !(textSelection && textSelection.start < textSelection.end) && (
            <ContextMenuItem onClick={() => onToggleQuote(segment.id)}>
              {segment.excerpts.some(e => e.start_offset === null) ? ROW_MENU.unquote : ROW_MENU.quote}
            </ContextMenuItem>
          )}
          {onDeleteExcerpt && segment.excerpts.filter(e => e.start_offset !== null).length > 0 && (
            <>
              <ContextMenuSeparator />
              {/* #1324: in passage order, outer before inner, each named by its head
                  AND tail — nested quotes share a start, and a first-30 label named
                  two different quotes identically. The Add Note list below takes the
                  same order. */}
              {segment.excerpts
                .filter(e => e.start_offset !== null)
                .sort(compareQuotesInPassageOrder)
                .map(e => {
                  return (
                    <ContextMenuItem key={e.id} onClick={() => onDeleteExcerpt(e.id)}>
                      Remove Excerpt: &ldquo;{quoteLabel(segment.text, e.start_offset!, e.end_offset!)}&rdquo;
                    </ContextMenuItem>
                  )
                })}
            </>
          )}
          {onAddNoteToExcerpt && segment.excerpts.filter(e => !e.has_note).length > 0 && (
            <>
              {segment.excerpts
                .filter(e => !e.has_note)
                .sort(compareQuotesInPassageOrder)
                .map(e => {
                  if (e.start_offset !== null && e.end_offset !== null) {
                    return (
                      <ContextMenuItem key={`note-${e.id}`} onClick={() => onAddNoteToExcerpt(e.id, segment.id)}>
                        Add Note to Excerpt: &ldquo;{quoteLabel(segment.text, e.start_offset, e.end_offset)}&rdquo;
                      </ContextMenuItem>
                    )
                  }
                  return (
                    <ContextMenuItem key={`note-${e.id}`} onClick={() => onAddNoteToExcerpt(e.id, segment.id)}>
                      Add Note to Quoted Segment
                    </ContextMenuItem>
                  )
                })}
            </>
          )}
          <ContextMenuSeparator />
          {/* ── Structural operations ── */}
          {onSplitAtSelection && (
            <ContextMenuItem onClick={onSplitAtSelection}>
              Split at Selection
            </ContextMenuItem>
          )}
          {canMergeWithPrev && onMergeWithPrev && (
            <ContextMenuItem onClick={onMergeWithPrev}>
              {ROW_MENU.mergeWithPrevious}
            </ContextMenuItem>
          )}
          {canMergeWithNext && onMergeWithNext && (
            <ContextMenuItem onClick={onMergeWithNext}>
              {ROW_MENU.mergeWithNext}
            </ContextMenuItem>
          )}
          {canMergeSelected && selectedCount > 1 && onMergeSelected && (
            <ContextMenuItem onClick={onMergeSelected}>
              {mergeSelectedLabel(selectedCount, 'segments')}
            </ContextMenuItem>
          )}
          {segment.is_merged && onUnmerge && (
            <ContextMenuItem onClick={() => setShowUnmergeDialog(true)}>
              Unmerge
            </ContextMenuItem>
          )}
          {segment.is_split && onUnsplit && (
            <ContextMenuItem onClick={() => setShowUnsplitDialog(true)}>
              Rejoin
            </ContextMenuItem>
          )}
          {canGroupSelected && selectedCount > 1 && onGroupSelected && (
            <ContextMenuItem onClick={onGroupSelected}>
              Group Selected ({selectedCount} segments)
            </ContextMenuItem>
          )}
          {isGrouped && onUngroup && (
            <ContextMenuItem onClick={onUngroup}>
              Ungroup
            </ContextMenuItem>
          )}
          <ContextMenuSeparator />
          {/* ── Speaker ── */}
          {projectId && !segment.is_facilitator && (
            <AboutSpeakerItem projectId={projectId} speakerId={segment.speaker_id} speakers={speakers} />
          )}
          <ContextMenuItem
            onClick={() => updateSpeakerMutation.mutate(!segment.is_facilitator)}
          >
            Mark as {segment.is_facilitator ? 'Participant' : 'Facilitator'}
          </ContextMenuItem>
          {projectId && segment.speaker_id && (
            <ContextMenuSub>
              <ContextMenuSubTrigger>
                <span className="flex items-center gap-2">
                  <span
                    className="w-3 h-3 rounded-full border border-mm-border-medium"
                    style={{ backgroundColor: segment.speaker_color || undefined }}
                  />
                  Set Speaker Color
                </span>
              </ContextMenuSubTrigger>
              <ContextMenuSubContent className="p-2 w-auto">
                <ColorSwatchPicker
                  value={segment.speaker_color || ''}
                  onChange={(color) => updateSpeakerColorMutation.mutate(color)}
                />
                {segment.speaker_color && (
                  <button
                    className="mt-2 text-xs text-mm-text-muted hover:text-mm-text w-full text-center"
                    onClick={() => updateSpeakerColorMutation.mutate(null)}
                  >
                    Reset to default
                  </button>
                )}
              </ContextMenuSubContent>
            </ContextMenuSub>
          )}
          <ContextMenuSeparator />
          {/* ── Clipboard ── */}
          {textSelection && textSelection.start < textSelection.end && (
            <>
              <ContextMenuItem
                onClick={() => {
                  navigator.clipboard.writeText(sliceByCodePoints(segment.text, textSelection.start, textSelection.end))
                }}
              >
                Copy Selected Text
              </ContextMenuItem>
              <ContextMenuItem
                onClick={() => {
                  const selected = sliceByCodePoints(segment.text, textSelection.start, textSelection.end)
                  const quote = `"${selected}" - ${segment.speaker_name || 'Unknown'}`
                  navigator.clipboard.writeText(quote)
                }}
              >
                Copy Selected as Quote
              </ContextMenuItem>
              <ContextMenuSeparator />
            </>
          )}
          <ContextMenuItem
            onClick={() => {
              navigator.clipboard.writeText(segment.text)
            }}
          >
            {ROW_MENU.copyText}
          </ContextMenuItem>
          <ContextMenuItem
            onClick={() => {
              const quote = `"${segment.text}" - ${segment.speaker_name || 'Unknown'}`
              navigator.clipboard.writeText(quote)
            }}
          >
            {ROW_MENU.copyAsQuote}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>

      {/* Unmerge confirmation dialog */}
      <AlertDialog open={showUnmergeDialog} onOpenChange={setShowUnmergeDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Unmerge Segment</AlertDialogTitle>
            <AlertDialogDescription className="space-y-2">
              <p>{UNMERGE_SAYS.keeps}</p>
              <p className="font-medium text-mm-text">{UNMERGE_SAYS.removes}</p>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                onUnmerge?.()
                setShowUnmergeDialog(false)
              }}
            >
              Unmerge
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {/* Rejoin/unsplit confirmation dialog */}
      <AlertDialog open={showUnsplitDialog} onOpenChange={setShowUnsplitDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Rejoin Segment</AlertDialogTitle>
            <AlertDialogDescription className="space-y-2">
              <p>{REJOIN_SAYS.keeps}</p>
              <p className="font-medium text-mm-text">{REJOIN_SAYS.removes}</p>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                onUnsplit?.()
                setShowUnsplitDialog(false)
              }}
            >
              Rejoin
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </TooltipProvider>
  )
}

export default React.memo(SegmentRow, (prevProps, nextProps) => {
  // Return true if props are equal (skip re-render)
  return (
    prevProps.segment === nextProps.segment &&
    prevProps.isSelected === nextProps.isSelected &&
    prevProps.onClick === nextProps.onClick &&
    prevProps.conversationId === nextProps.conversationId &&
    prevProps.codes === nextProps.codes &&
    prevProps.canMergeWithPrev === nextProps.canMergeWithPrev &&
    prevProps.canMergeWithNext === nextProps.canMergeWithNext &&
    prevProps.canMergeSelected === nextProps.canMergeSelected &&
    prevProps.selectedCount === nextProps.selectedCount &&
    prevProps.onMergeWithPrev === nextProps.onMergeWithPrev &&
    prevProps.onMergeWithNext === nextProps.onMergeWithNext &&
    prevProps.onMergeSelected === nextProps.onMergeSelected &&
    prevProps.onUnmerge === nextProps.onUnmerge &&
    prevProps.onNoteClick === nextProps.onNoteClick &&
    prevProps.isEditing === nextProps.isEditing &&
    prevProps.editField === nextProps.editField &&
    prevProps.onStartEdit === nextProps.onStartEdit &&
    prevProps.onCancelEdit === nextProps.onCancelEdit &&
    prevProps.onSaveEdit === nextProps.onSaveEdit &&
    prevProps.onNewSpeaker === nextProps.onNewSpeaker &&
    prevProps.speakers === nextProps.speakers &&
    prevProps.onToggleQuote === nextProps.onToggleQuote &&
    prevProps.onSaveExcerpt === nextProps.onSaveExcerpt &&
    prevProps.onDeleteExcerpt === nextProps.onDeleteExcerpt &&
    prevProps.onAddNoteToExcerpt === nextProps.onAddNoteToExcerpt &&
    prevProps.searchHighlight === nextProps.searchHighlight &&
    prevProps.groupPosition === nextProps.groupPosition &&
    prevProps.canGroupSelected === nextProps.canGroupSelected &&
    prevProps.isGrouped === nextProps.isGrouped &&
    prevProps.groupAriaLabel === nextProps.groupAriaLabel &&
    !!prevProps.onGroupSelected === !!nextProps.onGroupSelected &&
    !!prevProps.onUngroup === !!nextProps.onUngroup &&
    prevProps.onContextCodeApply === nextProps.onContextCodeApply &&
    prevProps.onContextCreateCode === nextProps.onContextCreateCode &&
    prevProps.onContextCreateNote === nextProps.onContextCreateNote &&
    !!prevProps.onRightClickSelect === !!nextProps.onRightClickSelect &&
    !!prevProps.onSplitAtSelection === !!nextProps.onSplitAtSelection &&
    !!prevProps.onUnsplit === !!nextProps.onUnsplit &&
    prevProps.textSelection?.start === nextProps.textSelection?.start &&
    prevProps.textSelection?.end === nextProps.textSelection?.end &&
    prevProps.showTimestamps === nextProps.showTimestamps &&
    prevProps.showNotes === nextProps.showNotes &&
    prevProps.showCodes === nextProps.showCodes &&
    prevProps.allCodes === nextProps.allCodes &&
    // #961 — `allCodes` keeps ONE memoised `[]` from loading through a failure,
    // so the status is the only prop that says the list changed state.
    prevProps.codesStatus === nextProps.codesStatus &&
    prevProps.codeMap === nextProps.codeMap &&
    prevProps.onCodeChange === nextProps.onCodeChange &&
    prevProps.onFocusCode === nextProps.onFocusCode &&
    prevProps.onChipRemove === nextProps.onChipRemove &&
    prevProps.onChipApply === nextProps.onChipApply &&
    prevProps.onRateCode === nextProps.onRateCode &&
    prevProps.ratableCodesFor === nextProps.ratableCodesFor &&
    prevProps.coderMap === nextProps.coderMap &&
    prevProps.hiddenCoderIds === nextProps.hiddenCoderIds &&
    prevProps.activeCoderId === nextProps.activeCoderId &&
    prevProps.projectId === nextProps.projectId
  )
})
