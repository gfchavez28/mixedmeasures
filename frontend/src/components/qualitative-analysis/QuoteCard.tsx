import { Fragment, memo, useCallback, useMemo, type JSX, type KeyboardEvent, type Ref } from 'react'
import { Link, useNavigate } from 'react-router'
import type { DraggableAttributes } from '@dnd-kit/core'
import { Copy, ExternalLink, Quote, GripVertical } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import CodeChip from '@/components/qualitative-analysis/CodeChip'
import InlineCodeActions from '@/components/qualitative-analysis/InlineCodeActions'
import { type Code, type QuotedExcerptItem } from '@/lib/api'
import type { ListStatus } from '@/lib/list-status'
import { formatTimecode } from '@/lib/utils'
import { isTimeExcerpt } from '@/lib/excerpt-shape'
import type { QuoteDensity } from '@/lib/qual-analysis-types'
import SendToCanvasMenu from '@/components/canvas/SendToCanvasMenu'
import { sliceByCodePoints, codePointLength } from '@/lib/text-offsets'
import { aboutPerson, personPagePath } from '@/lib/person-page'
import { FOCUS_RING } from '@/lib/selection'
import { PASSAGE_LINK } from '@/components/participant-page/passage-link'

interface QuoteCardProps {
  excerpt: QuotedExcerptItem
  projectId: number
  density: QuoteDensity
  showNotes: boolean
  showCodes: boolean
  showSpeaker: boolean
  showSource?: boolean
  onUnquote: (excerptId: number) => void
  onCopy: (excerpt: QuotedExcerptItem) => void
  allCodes?: Code[]
  codesStatus?: ListStatus
  onCodeChange?: () => void
  onFocusCode?: (codeId: number) => void
  onSendToCanvas?: (canvasId: number, canvasName: string) => void
  onSendToNewCanvas?: (canvasName: string) => void
  /** #1592 — the viewer: a chip offers *Remove code* only where the viewer holds that code on
   *  this quote (`excerpt.applied_code_details` says who applied each). REQUIRED. */
  viewerId: number | null
  // DnD props (from useSortable)
  isDraggable?: boolean
  dragHandleRef?: Ref<HTMLButtonElement>
  dragHandleAttributes?: DraggableAttributes
  // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
  dragHandleListeners?: Record<string, Function>
  isDragging?: boolean
}

/** The CLIP's own span as `m:ss.d–m:ss.d`, or a single timecode for a point
 * event (D7). Empty when the clip carries no times (it always should). */
function clipRangeLabel(e: QuotedExcerptItem): string {
  const s = e.segment_start_time
  const end = e.segment_end_time
  if (s === null) return ''
  if (end === null || end === s) return formatTimecode(s)
  return `${formatTimecode(s)}–${formatTimecode(end)}`
}

/** What a clip card SHOWS as its quote text. A clip's `text` is its label, and
 * labels are routinely empty — which rendered a pair of empty quote marks and,
 * worse, an accessible name of exactly "Quoted excerpt: ". ContentBySource has
 * carried an 'Unlabeled clip' fallback all along; this is the same rule. */
function clipQuoteText(e: QuotedExcerptItem): string {
  if (e.text.trim()) return e.text
  const range = clipRangeLabel(e)
  return range ? `Unlabeled clip (${range})` : 'Unlabeled clip'
}

/** One part of a quote's attribution. `person` marks the name that opens their page (D422). */
interface AttributionPart { text: string; person?: true }

function attributionParts(e: QuotedExcerptItem, showSpeaker: boolean, showSource: boolean): AttributionPart[] {
  const parts: AttributionPart[] = []
  const add = (text: string) => { parts.push({ text }) }
  const addPerson = (text: string) => { parts.push({ text, person: true }) }
  if (e.source_type === 'segment') {
    if (e.document_id) {
      // Document segment — no speaker info
      if (showSource && e.document_name) add(e.document_name)
      if (e.sequence_order !== null) add(`\u00B6${e.sequence_order + 1}`)
      return parts
    }
    if (e.observation_id) {
      // A clip, so the unit word is "Clip" (the NAMING LAW) and the timecode is
      // real data rather than the ` · {timecode}` suffix source_name used to
      // carry. The RANGE shown is the CLIP's — a whole-clip quote has no range
      // of its own, and for a sub-clip quote the card states its range
      // separately rather than overloading the attribution line.
      if (showSource) add(e.source_name)
      const range = clipRangeLabel(e)
      if (range) add(range)
      if (e.sequence_order !== null) add(`Clip ${e.sequence_order + 1}`)
      return parts
    }
    if (showSpeaker && e.speaker_name) addPerson(e.speaker_name)
    if (showSource) add(e.source_name)
    if (e.sequence_order !== null) add(`Seg ${e.sequence_order + 1}`)
    return parts
  }
  if (showSource && e.source_name) add(e.source_name)
  if (showSpeaker && e.participant_name) addPerson(e.participant_name)
  return parts
}

function formatAttribution(e: QuotedExcerptItem, showSpeaker: boolean, showSource: boolean = true): string {
  return attributionParts(e, showSpeaker, showSource).map(p => p.text).join(', ')
}

/** Whose page the name opens: nobody for a speaker without a participant, or an interviewer. */
const personQuoted = (e: QuotedExcerptItem): number | null =>
  e.speaker_is_facilitator ? null : e.participant_id

// eslint-disable-next-line react-refresh/only-export-components
export { formatAttribution }

function renderQuoteText(
  excerpt: QuotedExcerptItem,
  density: QuoteDensity,
): JSX.Element {
  const isFull = density === 'full'

  // Preceding segment context (full density, segment excerpts only)
  const contextBlock = isFull && excerpt.source_type === 'segment' && excerpt.context_before ? (
    <p className="text-xs text-mm-text-muted leading-relaxed mb-2 pb-2 border-b border-mm-border-subtle italic">
      {excerpt.context_before_speaker && (
        <span className="font-medium not-italic">{excerpt.context_before_speaker}: </span>
      )}
      {excerpt.context_before}
    </p>
  ) : null

  if (isFull && excerpt.is_sub_segment && excerpt.full_segment_text && excerpt.start_offset !== null && excerpt.end_offset !== null) {
    const before = sliceByCodePoints(excerpt.full_segment_text, 0, excerpt.start_offset)
    const highlighted = sliceByCodePoints(excerpt.full_segment_text, excerpt.start_offset, excerpt.end_offset)
    const after = sliceByCodePoints(excerpt.full_segment_text, excerpt.end_offset, codePointLength(excerpt.full_segment_text))
    return (
      <>
        {contextBlock}
        <p className="text-sm text-mm-text leading-relaxed">
          {'\u201C'}{before}<mark className="bg-yellow-200/40 dark:bg-yellow-500/20 text-inherit rounded-sm">{highlighted}</mark>{after}{'\u201D'}
        </p>
      </>
    )
  }
  if (excerpt.observation_id) {
    // A clip has no text to quote \u2014 its label is a name, not words that were
    // said \u2014 so the card states the label (or an honest placeholder) and, for
    // a sub-clip quote, WHICH MOMENT was marked. Quote marks are dropped:
    // wrapping a label in them claims someone uttered it.
    return (
      <>
        <p className="text-sm text-mm-text leading-relaxed">
          {clipQuoteText(excerpt)}
        </p>
        {isTimeExcerpt(excerpt) && excerpt.start_time !== null && (
          <p className="text-xs text-mm-text-muted tabular-nums mt-1">
            Quoted {formatTimecode(excerpt.start_time)}
            {excerpt.end_time !== null && excerpt.end_time !== excerpt.start_time
              ? `\u2013${formatTimecode(excerpt.end_time)}` : ''}
          </p>
        )}
      </>
    )
  }

  return (
    <>
      {contextBlock}
      <p className="text-sm text-mm-text leading-relaxed">
        {'\u201C'}{excerpt.text}{'\u201D'}
      </p>
    </>
  )
}

const QuoteCard = memo(function QuoteCard({
  excerpt,
  projectId,
  density,
  showNotes,
  showCodes,
  showSpeaker,
  showSource = true,
  onUnquote,
  onCopy,
  allCodes,
  codesStatus,
  onCodeChange,
  onFocusCode,
  onSendToCanvas,
  onSendToNewCanvas,
  viewerId,
  isDraggable = false,
  dragHandleRef,
  dragHandleAttributes,
  dragHandleListeners,
  isDragging = false,
}: QuoteCardProps) {
  const navigate = useNavigate()

  const handleNavigate = useCallback(() => {
    if (excerpt.source_type === 'segment' && excerpt.document_id) {
      navigate(`/projects/${projectId}/documents/${excerpt.document_id}?segment=${excerpt.segment_id}`)
    } else if (excerpt.source_type === 'segment' && excerpt.conversation_id) {
      navigate(`/projects/${projectId}/conversations/${excerpt.conversation_id}?segment=${excerpt.segment_id}`)
    } else if (excerpt.source_type === 'segment' && excerpt.observation_id) {
      // Without this arm every clip quote's "Go to source" was a SILENT no-op —
      // a clip has neither conversation_id nor document_id, so all three
      // branches fell through and navigate() was never called. Three
      // affordances route through here: the toolbar button, the context-menu
      // item, and the Enter key. `&t=` lands on the quote's own start when it
      // has one; a whole-clip quote falls back to the clip's start.
      const t = excerpt.start_time ?? excerpt.segment_start_time
      const at = t !== null ? `&t=${t}` : ''
      navigate(`/projects/${projectId}/observations/${excerpt.observation_id}?clip=${excerpt.segment_id}${at}`)
    } else if (excerpt.source_type === 'text' && excerpt.column_id) {
      navigate(`/projects/${projectId}/datasets/text-coding?columns=${excerpt.column_id}`)
    }
  }, [navigate, projectId, excerpt])

  const handleKeyDown = useCallback((e: KeyboardEvent<HTMLDivElement>) => {
    // Enter on the CARD goes to its source. On a link or a button inside it, Enter is that
    // control's own: cancelled here, it opened the source instead of what was pressed.
    if (e.key === 'Enter' && e.target === e.currentTarget) {
      e.preventDefault()
      handleNavigate()
    }
  }, [handleNavigate])

  // Derive itemType/itemId for InlineCodeActions
  const itemType = excerpt.source_type === 'segment' ? 'segment' as const : 'text' as const
  const itemId = excerpt.source_type === 'segment' ? excerpt.segment_id! : excerpt.dataset_value_id!

  const codeMap = useMemo(() => {
    const m = new Map<number, Code>()
    for (const c of (allCodes ?? [])) m.set(c.id, c)
    return m
  }, [allCodes])

  const attribution = attributionParts(excerpt, showSpeaker, showSource)
  const quotedId = personQuoted(excerpt)
  // Routed through clipQuoteText so an unlabeled clip announces "Unlabeled
  // clip (1:05.0–1:12.4)" instead of the bare "Quoted excerpt: " it used to.
  const quoted = excerpt.observation_id ? clipQuoteText(excerpt) : excerpt.text
  const quotedWords = `${quoted.slice(0, 60)}${quoted.length > 60 ? '...' : ''}`

  const cardContent = (
    <div
      className={`group rounded-lg border border-mm-border-subtle bg-mm-surface p-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring${isDragging ? ' opacity-50' : ''}`}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      role="article"
      aria-label={`Quoted excerpt: ${quotedWords}`}
      aria-roledescription={isDraggable ? 'sortable quote' : undefined}
    >
      {/* Drag handle + Quote text */}
      <div className="flex gap-2">
        {isDraggable && (
          // #2269: a Tab stop, with dnd-kit's own ARIA on it, so the keyboard drag its description
          // explains can be started. `tabIndex={-1}` here left no way to it.
          <button
            type="button"
            ref={dragHandleRef}
            {...dragHandleAttributes}
            {...(dragHandleListeners ?? {})}
            className={`flex-shrink-0 mt-0.5 w-5 h-5 flex items-center justify-center rounded text-mm-text-muted opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity cursor-grab active:cursor-grabbing hover:text-mm-text ${FOCUS_RING}`}
            aria-label={`Drag to reorder: ${quotedWords}`}
          >
            <GripVertical className="w-3.5 h-3.5" />
          </button>
        )}
        <div className="flex-1 min-w-0">
          {renderQuoteText(excerpt, density)}
        </div>
      </div>

      {/* Attribution */}
      {attribution.length > 0 && (
        <p className="text-xs text-mm-text-muted mt-2">
          {'— '}
          {attribution.map((part, i) => (
            <Fragment key={i}>
              {i > 0 && ', '}
              {part.person && quotedId !== null ? (
                <Link
                  to={personPagePath(projectId, quotedId)}
                  className={PASSAGE_LINK}
                  title={aboutPerson(excerpt.participant_name ?? part.text)}
                >
                  {part.text}
                </Link>
              ) : part.text}
            </Fragment>
          ))}
        </p>
      )}

      {/* Excerpt note */}
      {density === 'full' && showNotes && excerpt.excerpt_note && (
        <p className="text-xs text-mm-text-secondary mt-2 italic border-l-2 border-mm-border-subtle pl-2">
          {excerpt.excerpt_note}
        </p>
      )}

      {/* Code chips with inline add/remove — delegates to InlineCodeActions */}
      {showCodes && (
        <div className="mt-2">
          {onCodeChange && allCodes && codesStatus ? (
            <InlineCodeActions
              projectId={projectId}
              itemType={itemType}
              itemId={itemId}
              appliedCodeIds={excerpt.applied_code_ids}
              codeMap={codeMap}
              allCodes={allCodes}
              codesStatus={codesStatus}
              // #1592: a remove only where the viewer holds the code — the board names
              // who applied each (`applied_code_details`, the scope's own while blind).
              viewer={{ coderId: viewerId, applications: excerpt.applied_code_details }}
              onCodeChange={onCodeChange}
              onFocusCode={onFocusCode}
            />
          ) : (
            <div className="flex flex-wrap items-center gap-1">
              {/* One chip per CODE: `applied_codes` holds one per application, so two coders in
                  scope with the same code drew it twice on one React key (#441). Reachable since
                  #1758, which makes a card read-only outside the viewer's own coding. */}
              {[...new Map(excerpt.applied_codes.map(c => [c.id, c] as const)).values()].map(c => (
                <CodeChip key={c.id} code={c} size="xs" onClick={onFocusCode} />
              ))}
            </div>
          )}
        </div>
      )}

      {/* Action buttons */}
      <div className="flex items-center gap-1 mt-3 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity [@media(hover:none)]:opacity-100">
        <Button
          variant="ghost"
          size="sm"
          className="h-7 w-7 p-0"
          onClick={() => onCopy(excerpt)}
          title="Copy quote"
        >
          <Copy className="w-3.5 h-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 w-7 p-0"
          onClick={handleNavigate}
          title="Go to source"
        >
          <ExternalLink className="w-3.5 h-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 w-7 p-0 text-amber-500 hover:text-amber-600"
          onClick={() => onUnquote(excerpt.excerpt_id)}
          title="Remove quote"
        >
          <Quote className="w-3.5 h-3.5 fill-current" />
        </Button>
      </div>
    </div>
  )

  if (onSendToCanvas) {
    return (
      <ContextMenu>
        <ContextMenuTrigger asChild>
          {cardContent}
        </ContextMenuTrigger>
        <ContextMenuContent>
          <SendToCanvasMenu
            projectId={projectId}
            onSend={(canvasId, canvasName) => onSendToCanvas(canvasId, canvasName)}
            onSendNew={(name) => onSendToNewCanvas?.(name)}
          />
          <ContextMenuSeparator />
          <ContextMenuItem onClick={() => onCopy(excerpt)}>
            <Copy className="w-3 h-3 mr-2" /> Copy quote
          </ContextMenuItem>
          <ContextMenuItem onClick={handleNavigate}>
            <ExternalLink className="w-3 h-3 mr-2" /> Go to source
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem className="text-amber-600" onClick={() => onUnquote(excerpt.excerpt_id)}>
            <Quote className="w-3 h-3 mr-2 fill-current" /> Remove quote
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    )
  }

  return cardContent
})

export default QuoteCard
