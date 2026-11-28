import { useState, useMemo, useCallback, useRef, useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router'
import { toast } from 'sonner'
import {
  ArrowRight, ChevronRight, ChevronDown, FileText, MessageSquare,
  TableProperties, Video
} from 'lucide-react'
import { allNotesApi, notesApi } from '@/lib/api'
import { useListLoad } from '@/hooks/useListLoad'
import { LoadState } from '@/components/LoadStatus'
import {
  formatDate,
  ENTITY_TYPE_COLORS,
} from '@/lib/memo-constants'
import { useTheme } from '@/lib/theme-context'
import { getUnfocusedStyle } from '@/lib/utils'
import { MODE_DISABLED_CLASS } from '@/lib/mode-disabled'
import { restoredNoteMessage } from '@/lib/note-restore-message'

type SourceFilter = 'all' | 'conversations' | 'documents' | 'observations' | 'text'

const SOURCE_FILTER_COLORS: Record<SourceFilter, { active: string; inactive: string }> = {
  all:           { active: 'bg-mm-text text-mm-bg', inactive: 'bg-mm-bg text-mm-text-muted hover:bg-mm-surface-hover' },
  conversations: { active: 'bg-teal-600 text-white dark:bg-teal-500 dark:text-white', inactive: 'bg-teal-50 text-teal-700 hover:bg-teal-100 dark:bg-teal-900/20 dark:text-teal-300 dark:hover:bg-teal-900/30' },
  documents:     { active: 'bg-indigo-600 text-white dark:bg-indigo-500 dark:text-white', inactive: 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-900/20 dark:text-indigo-300 dark:hover:bg-indigo-900/30' },
  text:          { active: 'bg-sky-600 text-white dark:bg-sky-500 dark:text-white', inactive: 'bg-sky-50 text-sky-700 hover:bg-sky-100 dark:bg-sky-900/20 dark:text-sky-300 dark:hover:bg-sky-900/30' },
  // Rose — see the note beside `observation` in memo-constants.ts. Teal is taken
  // by conversations in this palette.
  observations:  { active: 'bg-rose-600 text-white dark:bg-rose-500 dark:text-white', inactive: 'bg-rose-50 text-rose-700 hover:bg-rose-100 dark:bg-rose-900/20 dark:text-rose-300 dark:hover:bg-rose-900/30' },
}

const SOURCE_FILTERS: { value: SourceFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'conversations', label: 'Conversations' },
  { value: 'documents', label: 'Documents' },
  { value: 'observations', label: 'Observations' },
  { value: 'text', label: 'Text' },
]

/** #1761 LP-6 — what a source chip's empty state names ("No notes on documents"). */
const SOURCE_FILTER_NOUN: Record<Exclude<SourceFilter, 'all'>, string> = {
  conversations: 'conversations',
  documents: 'documents',
  observations: 'observations',
  text: 'text responses',
}

// --- Flat note type ---

interface FlatNote {
  id: number
  content: string
  sequenceNumber: number
  createdAt: string
  sourceType: 'conversation' | 'document' | 'observation' | 'comment'
  sourceId: number
  sourceName: string
  speakerName?: string
  contextText?: string
  conversationId?: number
  segmentId?: number | null
  /** #1761 LP-7 — shown only while *Archived* is on; the card is marked and offers Restore. */
  isArchived: boolean
  /**
   * #1761 LP-12 — what the name chip focuses: the SPEAKER (a conversation turn's) or
   * the text response's RECORD (`dataset_row`, which memos can be on too). It used to
   * focus the whole conversation under a label that named the speaker.
   */
  focusTarget?: { type: 'speaker' | 'dataset_row'; id: number }
}

/**
 * Whether a note is inside the page's ONE focus (`MemosNotesPage`), which the memo
 * pane shares. A name-chip focus (LP-12) matches the notes of that speaker or record;
 * every other focus is a source kind, or one source.
 */
function noteMatchesFocus(note: FlatNote, focusedType?: string | null, focusedEntityId?: number | null): boolean {
  if (!focusedType) return true
  if (focusedType === 'speaker' || focusedType === 'dataset_row') {
    // No id: the memo pane's TYPE chip (*Focus on Row memos*) — every note on a record.
    return note.focusTarget?.type === focusedType
      && (focusedEntityId == null || note.focusTarget.id === focusedEntityId)
  }
  return focusedEntityId != null
    ? note.sourceType === focusedType && note.sourceId === focusedEntityId
    : note.sourceType === focusedType
}

interface SourceGroup {
  key: string
  label: string
  sourceType: 'conversation' | 'document' | 'observation' | 'comment'
  sourceId: number
  notes: FlatNote[]
}

// --- Component ---

interface AllNotesPanelProps {
  projectId: number
  search?: string
  focusedType?: string | null
  focusedEntityId?: number | null
  onFocus?: (type: string, entityId: number | null, label: string, color: string) => void
}

export default function AllNotesPanel({ projectId, search = '', focusedType, focusedEntityId, onFocus }: AllNotesPanelProps) {
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all')
  const [showArchived, setShowArchived] = useState(false)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [expandedNotes, setExpandedNotes] = useState<Set<number>>(new Set())
  const announceRef = useRef<HTMLDivElement>(null)
  const allChipRef = useRef<HTMLButtonElement>(null)

  // Debounce the external search prop
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 300)
    return () => clearTimeout(timer)
  }, [search])

  const notesQuery = useQuery({
    queryKey: ['all-notes', projectId, debouncedSearch, showArchived],
    queryFn: () => allNotesApi.list(projectId, debouncedSearch || undefined, showArchived),
  })
  const data = notesQuery.data
/**
 * #963 Tier 2 — a count and an empty state are claims about an ANSWERED list.
 *
 * This panel had an `isLoading` arm, so the filed entry recorded it as
 * loading-only. Two things were wrong with that: the arm was a bare spinner
 * with no accessible text (a reader met an empty list region), and
 * `isLoading` is `isPending && isFetching`, so it is FALSE once a failure has
 * settled — the empty state then made its claim permanently, with nothing
 * saying the request had failed. The header count was outside the arm
 * altogether and read 0 throughout.
 */
  const notesLoad = useListLoad(notesQuery)
  const notesKnown = notesLoad.status === 'ready'

  const conversations = useMemo(() => data?.conversations ?? [], [data?.conversations])
  const comments = useMemo(() => data?.texts ?? [], [data?.texts])
  const documents = useMemo(() => data?.documents ?? [], [data?.documents])
  const observations = useMemo(() => data?.observations ?? [], [data?.observations])

  // Filter by source type
  const filteredConversations = useMemo(
    () => sourceFilter === 'all' || sourceFilter === 'conversations' ? conversations : [],
    [sourceFilter, conversations],
  )
  const filteredDocuments = useMemo(
    () => sourceFilter === 'all' || sourceFilter === 'documents' ? documents : [],
    [sourceFilter, documents],
  )
  const filteredObservations = useMemo(
    () => sourceFilter === 'all' || sourceFilter === 'observations' ? observations : [],
    [sourceFilter, observations],
  )
  const filteredComments = useMemo(
    () => sourceFilter === 'all' || sourceFilter === 'text' ? comments : [],
    [sourceFilter, comments],
  )

  // Build flat source groups
  const sourceGroups = useMemo<SourceGroup[]>(() => {
    const groups: SourceGroup[] = []

    for (const conv of filteredConversations) {
      const notes: FlatNote[] = []
      for (const note of conv.general_notes) {
        notes.push({
          id: note.id,
          content: note.content,
          sequenceNumber: note.sequence_number,
          createdAt: note.created_at,
          sourceType: 'conversation',
          sourceId: conv.conversation_id,
          sourceName: conv.conversation_name,
          contextText: note.segment_text ?? undefined,
          conversationId: conv.conversation_id,
          segmentId: note.segment_id,
          isArchived: note.is_archived,
        })
      }
      for (const speaker of conv.speakers) {
        for (const note of speaker.notes) {
          notes.push({
            id: note.id,
            content: note.content,
            sequenceNumber: note.sequence_number,
            createdAt: note.created_at,
            sourceType: 'conversation',
            sourceId: conv.conversation_id,
            sourceName: conv.conversation_name,
            speakerName: speaker.speaker_name,
            contextText: note.segment_text ?? undefined,
            conversationId: conv.conversation_id,
            segmentId: note.segment_id,
            isArchived: note.is_archived,
            focusTarget: speaker.speaker_id != null ? { type: 'speaker', id: speaker.speaker_id } : undefined,
          })
        }
      }
      if (notes.length > 0) {
        groups.push({
          key: `conv-${conv.conversation_id}`,
          label: conv.conversation_name,
          sourceType: 'conversation',
          sourceId: conv.conversation_id,
          notes,
        })
      }
    }

    for (const doc of filteredDocuments) {
      const notes: FlatNote[] = doc.notes.map(note => ({
        id: note.id,
        content: note.content,
        sequenceNumber: note.sequence_number,
        createdAt: note.created_at,
        sourceType: 'document' as const,
        sourceId: doc.document_id,
        sourceName: doc.document_name,
        contextText: note.segment_text ?? undefined,
        segmentId: note.segment_id,
        isArchived: note.is_archived,
      }))
      if (notes.length > 0) {
        groups.push({
          key: `doc-${doc.document_id}`,
          label: doc.document_name,
          sourceType: 'document',
          sourceId: doc.document_id,
          notes,
        })
      }
    }

    for (const obs of filteredObservations) {
      const notes: FlatNote[] = obs.notes.map(note => ({
        id: note.id,
        content: note.content,
        sequenceNumber: note.sequence_number,
        createdAt: note.created_at,
        sourceType: 'observation' as const,
        sourceId: obs.observation_id,
        sourceName: obs.observation_name,
        // A clip's label may legitimately be '' — leave the context block off
        // rather than rendering an empty quote.
        contextText: note.segment_text || undefined,
        segmentId: note.segment_id,
        isArchived: note.is_archived,
      }))
      if (notes.length > 0) {
        groups.push({
          key: `obs-${obs.observation_id}`,
          label: obs.observation_name,
          sourceType: 'observation',
          sourceId: obs.observation_id,
          notes,
        })
      }
    }

    for (const col of filteredComments) {
      const notes: FlatNote[] = []
      for (const r of col.rows) {
        for (const note of r.notes) {
          notes.push({
            id: note.id,
            content: note.content,
            sequenceNumber: note.sequence_number,
            createdAt: note.created_at,
            sourceType: 'comment',
            sourceId: col.column_id,
            sourceName: col.column_name || col.column_text,
            speakerName: r.row_label,
            contextText: note.source_text ?? undefined,
            isArchived: note.is_archived,
            focusTarget: { type: 'dataset_row', id: r.dataset_row_id },
          })
        }
      }
      if (notes.length > 0) {
        groups.push({
          key: `col-${col.column_id}`,
          label: col.column_name || col.column_text,
          sourceType: 'comment',
          sourceId: col.column_id,
          notes,
        })
      }
    }

    return groups
  }, [filteredConversations, filteredDocuments, filteredObservations, filteredComments])

  const totalCount = useMemo(() => sourceGroups.reduce((s, g) => s + g.notes.length, 0), [sourceGroups])

  /**
   * #1761 LP-6 / LP-7 — the answered list across EVERY kind, whatever chip is
   * pressed: a chip with nothing under it said "No notes yet" while notes existed
   * under All, and *Archived* pressed with nothing archived changed nothing at all.
   */
  const unfiltered = useMemo(() => {
    const all = [
      ...conversations.flatMap(c => [...c.general_notes, ...c.speakers.flatMap(s => s.notes)]),
      ...documents.flatMap(d => d.notes),
      ...observations.flatMap(o => o.notes),
      ...comments.flatMap(col => col.rows.flatMap(r => r.notes)),
    ]
    return { total: all.length, archived: all.filter(n => n.is_archived).length }
  }, [conversations, documents, observations, comments])

  // #1761 LP-7 — said through the always-mounted live region below: a status element
  // mounted already holding its text is not reliably announced.
  const noArchivedLine = showArchived && notesKnown && unfiltered.archived === 0
    ? (debouncedSearch ? 'No archived notes match your search' : 'No archived notes')
    : null
  useEffect(() => {
    if (noArchivedLine && announceRef.current) announceRef.current.textContent = noArchivedLine
  }, [noArchivedLine])

  // Announce search results
  useEffect(() => {
    // #963 — "0 notes found" while the search is still running is a wrong
    // answer said out loud, which is worse than saying nothing: the reader
    // hears it and stops waiting.
    if (debouncedSearch && notesKnown && announceRef.current) {
      announceRef.current.textContent = `${totalCount} note${totalCount !== 1 ? 's' : ''} found`
    }
  }, [debouncedSearch, totalCount, notesKnown])

  // Auto-expand all groups when searching
  useEffect(() => {
    if (debouncedSearch) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- expand groups to show search matches
      setExpanded(new Set(sourceGroups.map(g => g.key)))
    }
  }, [debouncedSearch, sourceGroups])

  const toggleExpand = useCallback((key: string) => {
    setExpanded(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])

  const toggleNoteExpand = useCallback((noteId: number) => {
    setExpandedNotes(prev => {
      const next = new Set(prev)
      if (next.has(noteId)) next.delete(noteId)
      else next.add(noteId)
      return next
    })
  }, [])

  return (
    <div className="flex flex-col h-full">
      {/* Header with source filter + count */}
      <div className="flex items-center gap-2 px-4 py-2 border-b border-mm-border-subtle bg-mm-bg flex-shrink-0">
        <FileText className="h-3.5 w-3.5 text-mm-text-muted flex-shrink-0" />
        <span className="text-xs font-semibold text-mm-text-muted uppercase tracking-wider">Notes</span>
        {notesKnown && (
          <span className="text-xs text-mm-text-muted bg-mm-surface rounded-full px-2 py-0.5">
            {totalCount}
          </span>
        )}
        <button
          onClick={() => setShowArchived(prev => !prev)}
          className={`text-[11px] px-2 py-0.5 rounded-full transition-colors ${showArchived ? 'bg-mm-bg text-mm-text' : 'text-mm-text-faint hover:text-mm-text-muted'}`}
          aria-pressed={showArchived}
          aria-label="Show archived notes"
        >
          {showArchived ? 'Hide archived' : 'Archived'}
        </button>
        <div className="flex items-center gap-1 ml-auto">
          {SOURCE_FILTERS.map(sf => {
            const colors = SOURCE_FILTER_COLORS[sf.value]
            return (
            <button
              key={sf.value}
              ref={sf.value === 'all' ? allChipRef : undefined}
              onClick={() => setSourceFilter(sf.value)}
              className={`px-2.5 py-1 text-xs font-medium rounded-full whitespace-nowrap transition-colors ${
                sourceFilter === sf.value ? colors.active : colors.inactive
              }`}
              aria-pressed={sourceFilter === sf.value}
            >
              {sf.label}
            </button>
            )
          })}
        </div>
      </div>

      {/* Announcements */}
      <div ref={announceRef} aria-live="polite" className="sr-only" />

      {/* #1761 LP-7: pressed with nothing archived, the toggle changed nothing. Its own
          line, not the header's: at 640 px the header row has no room — inline, it
          took three lines, and unwrapped it pushed the *Text* chip past the edge. */}
      {noArchivedLine && (
        <p className="px-4 pt-2 text-xs text-mm-text-muted flex-shrink-0">{noArchivedLine}</p>
      )}

      {/* Grouped flat list */}
      <div className="flex-1 overflow-y-auto" role="list" aria-label="Notes">
        {/* Each NoteSourceGroup renders role="listitem" — a role="list" whose
            children carry no listitem role announces as a list of 0 items. */}
        {!notesKnown ? (
          <LoadState
            load={notesLoad}
            loadingLabel="Loading notes…"
            failedTitle="Your notes could not be loaded"
            size="panel"
          />
        ) : totalCount === 0 && sourceFilter !== 'all' && unfiltered.total > 0 ? (
          // #1761 LP-6: the chip's kind has none, but other kinds do — say so, and the way back.
          <div className="flex flex-col items-center justify-center py-12 px-4 text-center">
            <FileText className="h-8 w-8 text-mm-text-muted/40 mb-2" />
            <p className="text-sm text-mm-text-muted">
              {debouncedSearch
                ? `No notes on ${SOURCE_FILTER_NOUN[sourceFilter]} match your search`
                : `No notes on ${SOURCE_FILTER_NOUN[sourceFilter]}`}
            </p>
            <button
              type="button"
              // The press unmounts this button, so focus goes to the chip it chose.
              onClick={() => { setSourceFilter('all'); allChipRef.current?.focus() }}
              className="text-xs text-mm-blue-text hover:underline mt-1"
            >
              Show all {unfiltered.total.toLocaleString()} note{unfiltered.total !== 1 ? 's' : ''}
            </button>
          </div>
        ) : totalCount === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 px-4 text-center">
            <FileText className="h-8 w-8 text-mm-text-muted/40 mb-2" />
            <p className="text-sm text-mm-text-muted">
              {debouncedSearch ? 'No notes match your search' : 'No notes yet'}
            </p>
            <p className="text-xs text-mm-text-muted/70 mt-1">
              Notes are created in conversations, documents, observations, and the Text Coding tab
            </p>
          </div>
        ) : (
          sourceGroups.map(group => (
            <NoteSourceGroup
              key={group.key}
              group={group}
              projectId={projectId}
              isExpanded={expanded.has(group.key)}
              expandedNotes={expandedNotes}
              onToggle={() => toggleExpand(group.key)}
              onToggleNote={toggleNoteExpand}
              focusedType={focusedType}
              focusedEntityId={focusedEntityId}
              onFocus={onFocus}
            />
          ))
        )}
      </div>
    </div>
  )
}

// --- Source group with collapsible header ---

function NoteSourceGroup({
  group,
  projectId,
  isExpanded,
  expandedNotes,
  onToggle,
  onToggleNote,
  focusedType,
  focusedEntityId,
  onFocus,
}: {
  group: SourceGroup
  projectId: number
  isExpanded: boolean
  expandedNotes: Set<number>
  onToggle: () => void
  onToggleNote: (id: number) => void
  focusedType?: string | null
  focusedEntityId?: number | null
  onFocus?: (type: string, entityId: number | null, label: string, color: string) => void
}) {
  const { isDark } = useTheme()
  const Icon = group.sourceType === 'conversation' ? MessageSquare
    : group.sourceType === 'document' ? FileText
    : group.sourceType === 'observation' ? Video
    : TableProperties
  const sourceColor = group.sourceType === 'conversation'
    ? (isDark ? '#14b8a6' : '#0d9488')
    : group.sourceType === 'document'
      ? (isDark ? '#818cf8' : '#4f46e5')
      : group.sourceType === 'observation'
        ? (isDark ? '#fb7185' : '#e11d48')
        : (isDark ? '#38bdf8' : '#0284c7')

  // #1761 LP-9 — the HEADER dims too: groups start collapsed, so a focus that dimmed
  // only cards changed nothing on screen until a group was opened.
  const groupInFocus = group.notes.some(n => noteMatchesFocus(n, focusedType, focusedEntityId))

  return (
    <div role="listitem">
      {/* Collapsible group header */}
      <button
        className="w-full flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-mm-text hover:bg-mm-surface-hover transition-colors"
        style={getUnfocusedStyle(groupInFocus)}
        onClick={onToggle}
        aria-expanded={isExpanded}
      >
        {isExpanded
          ? <ChevronDown className="h-3.5 w-3.5 text-mm-text-muted flex-shrink-0" />
          : <ChevronRight className="h-3.5 w-3.5 text-mm-text-muted flex-shrink-0" />
        }
        <Icon className="h-3.5 w-3.5 text-mm-text-muted flex-shrink-0" />
        <span className="truncate">{group.label}</span>
        <span className="text-xs text-mm-text-muted ml-auto flex-shrink-0">
          {group.notes.length} note{group.notes.length !== 1 ? 's' : ''}
        </span>
      </button>

      {/* Note cards */}
      {isExpanded && (
        <div className="px-3 pb-2 space-y-1.5">
          {group.notes.map(note => (
            <NoteCard
              key={note.id}
              note={note}
              projectId={projectId}
              sourceColor={sourceColor}
              isContentExpanded={expandedNotes.has(note.id)}
              onToggleContent={() => onToggleNote(note.id)}
              focusedType={focusedType}
              focusedEntityId={focusedEntityId}
              onFocus={onFocus}
            />
          ))}
        </div>
      )}
    </div>
  )
}

// --- Individual note card (unified template) ---

function NoteCard({
  note,
  projectId,
  sourceColor,
  isContentExpanded,
  onToggleContent,
  focusedType,
  focusedEntityId,
  onFocus,
}: {
  note: FlatNote
  projectId: number
  sourceColor: string
  isContentExpanded: boolean
  onToggleContent: () => void
  focusedType?: string | null
  focusedEntityId?: number | null
  onFocus?: (type: string, entityId: number | null, label: string, color: string) => void
}) {
  const typeLabel = note.sourceType === 'conversation' ? 'Conversation'
    : note.sourceType === 'document' ? 'Document'
    : note.sourceType === 'observation' ? 'Observation'
    : 'Text'
  const colors = ENTITY_TYPE_COLORS[note.sourceType] ?? ENTITY_TYPE_COLORS.project
  const url = note.sourceType === 'conversation'
    ? `/projects/${projectId}/conversations/${note.conversationId}${note.segmentId ? `?segment=${note.segmentId}` : ''}`
    : note.sourceType === 'document'
      ? `/projects/${projectId}/documents/${note.sourceId}`
      : note.sourceType === 'observation'
        // `?clip=` is the workbench's deep-link param (slab 4e) — it selects the
        // clip paused rather than seeking playback.
        ? `/projects/${projectId}/observations/${note.sourceId}${note.segmentId ? `?clip=${note.segmentId}` : ''}`
        : `/projects/${projectId}/datasets/text-coding`

  const openInLabel = note.sourceType === 'conversation' ? 'conversation'
    : note.sourceType === 'document' ? 'document'
    : note.sourceType === 'observation' ? 'observation'
    : 'text coding'

  const isFocusMatch = noteMatchesFocus(note, focusedType, focusedEntityId)

  /**
   * #1761 LP-7 — the way back for an archived note. `notesApi.restore` existed with no
   * caller, and the server ignored its `is_archived` until this fix. The source's own
   * notes list left the note out while archived, so it is refreshed too.
   */
  const queryClient = useQueryClient()
  const openLinkRef = useRef<HTMLAnchorElement>(null)
  const restoredRef = useRef(false)
  const restore = useMutation({
    mutationFn: () => notesApi.restore(projectId, note.id),
    onSuccess: async (restored) => {
      restoredRef.current = true
      // The source's notes list, AND what draws a note's badge or count on that
      // source — the same keys creating a note there refreshes (review of #1761).
      const sourceKeys = note.sourceType === 'conversation'
        ? [['notes', note.conversationId], ['segments', note.conversationId]]
        : note.sourceType === 'document'
          ? [['document-notes', projectId, note.sourceId], ['document', projectId, note.sourceId]]
          : note.sourceType === 'observation'
            ? [['observation-notes', projectId, note.sourceId], ['observation-segments', projectId, note.sourceId]]
            : [['text-notes'], ['text-data', projectId]]
      for (const queryKey of [...sourceKeys, ['project-summary', projectId]]) {
        queryClient.invalidateQueries({ queryKey })
      }
      await queryClient.invalidateQueries({ queryKey: ['all-notes', projectId] })
      toast.success(restoredNoteMessage(restored.passage_hidden))
    },
    onError: () => toast.error('The note could not be restored.'),
  })
  // Restore unmounts its own button once the list says the note is active again, so
  // focus goes to the card's other control rather than to <body>.
  useEffect(() => {
    if (!restoredRef.current || note.isArchived) return
    restoredRef.current = false
    if (!document.activeElement || document.activeElement === document.body) openLinkRef.current?.focus()
  }, [note.isArchived])

  return (
    <div
      className="group rounded-md border border-mm-border-subtle bg-mm-bg p-3"
      style={getUnfocusedStyle(isFocusMatch)}
    >
      {/* Meta row: type chip + ID + speaker + date */}
      <div className="flex items-center gap-2 mb-1">
        {/* #1842 (c) — named by its act, as the name chip beside it is (#1761): it was named
            by its content alone (*"Conversation"*), the act only in its `title`. The hover
            words sit on an `aria-hidden` child (#1287's shape), so they are not read again as
            the description. */}
        <span
          role="button"
          tabIndex={0}
          aria-label={`Focus on ${typeLabel} notes`}
          // A second press clears the focus (`handleFocus` toggles), so the state rides here, as
          // on the name chip beside it (the review's find).
          aria-pressed={focusedType === note.sourceType && focusedEntityId == null}
          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium ${colors.bg} ${colors.text} hover:ring-1 hover:ring-current/30 transition-shadow cursor-pointer`}
          onClick={() => onFocus?.(note.sourceType, null, typeLabel, sourceColor)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              onFocus?.(note.sourceType, null, typeLabel, sourceColor)
            }
          }}
        >
          <span aria-hidden="true" title={`Focus on ${typeLabel} notes`}>{typeLabel}</span>
        </span>
        <span className="text-[10px] text-mm-text-muted">
          N-{note.sequenceNumber}
        </span>
        {note.isArchived && (
          <span className="text-[10px] font-medium text-mm-text-muted border border-mm-border-subtle rounded px-1">
            Archived
          </span>
        )}
        {note.speakerName && (onFocus && note.focusTarget ? (
          // #1761 LP-12: the chip names a speaker (or a text response's record), so it
          // focuses THAT — it used to focus the whole conversation. A real button, so
          // it needs no key handler of its own.
          <button
            type="button"
            className="text-[10px] text-mm-text-muted truncate max-w-[120px] hover:underline cursor-pointer rounded-sm focus-visible:ring-2 focus-visible:ring-ring outline-none"
            aria-pressed={focusedType === note.focusTarget.type && focusedEntityId === note.focusTarget.id}
            aria-label={`Focus on notes about ${note.speakerName}`}
            onClick={() => onFocus(note.focusTarget!.type, note.focusTarget!.id, note.speakerName!, sourceColor)}
          >
            {/* #1841 (c) — the hover words on an `aria-hidden` child (#1287's shape): as the
                button's own `title` they were its description too, the name said twice. */}
            <span aria-hidden="true" title={`Focus on notes about ${note.speakerName}`}>{note.speakerName}</span>
          </button>
        ) : (
          <span className="text-[10px] text-mm-text-muted truncate max-w-[120px]">{note.speakerName}</span>
        ))}
        <span className="text-[10px] text-mm-text-muted ml-auto flex-shrink-0">
          {formatDate(note.createdAt)}
        </span>
      </div>

      {/* Content — always dark */}
      <p className={`text-xs text-mm-text whitespace-pre-wrap ${!isContentExpanded ? 'line-clamp-2' : ''}`}>
        {note.content}
      </p>
      {note.content.length > 120 && (
        <button
          onClick={onToggleContent}
          className="text-[10px] text-mm-blue-text hover:underline mt-0.5"
        >
          {isContentExpanded ? 'Show less' : 'Show more'}
        </button>
      )}

      {/* Context block — associated segment/comment */}
      {note.contextText && (
        <div className={`mt-1.5 pl-2 border-l-2 ${note.sourceType === 'conversation' ? 'border-teal-300 dark:border-teal-700' : note.sourceType === 'document' ? 'border-indigo-300 dark:border-indigo-700' : note.sourceType === 'observation' ? 'border-rose-300 dark:border-rose-700' : 'border-sky-300 dark:border-sky-700'}`}>
          <p className="text-[11px] text-mm-text-secondary italic line-clamp-2">
            {note.contextText}
          </p>
        </div>
      )}

      {/* Navigate link — visible on hover; an archived note's Restore beside it */}
      <div className="flex items-center justify-end gap-2 mt-1">
        {note.isArchived && (
          <button
            type="button"
            className={`mr-auto text-[11px] font-medium text-mm-blue-text hover:underline rounded-sm focus-visible:ring-2 focus-visible:ring-ring outline-none ${MODE_DISABLED_CLASS}`}
            aria-disabled={restore.isPending || undefined}
            aria-busy={restore.isPending || undefined}
            aria-label={`Restore note N-${note.sequenceNumber}`}
            onClick={() => { if (!restore.isPending) restore.mutate() }}
          >
            Restore
          </button>
        )}
        {/* #1625 (D238/D239): navigates in place — the packaged app opens no new
            window, so `target="_blank"` here did nothing. The arrow is not the
            "leaves the app" glyph, because the link no longer does. */}
        <Link
          ref={openLinkRef}
          to={url}
          // Reveal on ANY focus, not just `:focus-visible`: opacity-0 alone left
          // this control focusable but INVISIBLE (WCAG 2.4.7). `:focus-visible`
          // is a browser heuristic that deliberately does NOT match programmatic
          // focus — verified live — so focus management or a screen reader's
          // cursor landing here would still find nothing. The usual reason to
          // prefer `:focus-visible` (no ring on mouse click) does not apply to a
          // hidden control: a mouse user hovered it to click it, so it was
          // already visible.
          className="opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity rounded-sm"
          aria-label={`Open this note's ${openInLabel}`}
        >
          <ArrowRight className="h-3 w-3 text-mm-text-muted hover:text-mm-blue-text" aria-hidden="true" />
        </Link>
      </div>
    </div>
  )
}
