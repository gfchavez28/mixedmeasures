import { useState, useMemo } from 'react'
import { useQuery, useInfiniteQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import {
  ChevronRight,
  ArrowLeft,
  ExternalLink,
  FileText,
  MessageSquare,
  Search,
  Video,
  X,
} from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import {
  segmentsApi,
  textCodingApi,
  documentsApi,
  observationsApi,
  TEXT_PAGE_SIZE,
  type Code,
  type ConversationOption,
  type TextColumnInfo,
  type DocumentListItem,
  type Observation,
} from '@/lib/api'
import { formatTimecode } from '@/lib/utils'
import { getSpeakerInitials } from '@/lib/conversation-import-utils'
import { getUnfocusedStyle } from '@/lib/utils'
import CodeChip from './CodeChip'
import InlineCodeActions from './InlineCodeActions'
import type { ListLoad, ListStatus } from '@/lib/list-status'
import { LoadState } from '@/components/LoadStatus'
import { useListLoad } from '@/hooks/useListLoad'
import { useMainContentLanding } from '@/hooks/useMainContentLanding'
import { highlightText } from './highlight-text'
import BlindScopeNotice from './BlindScopeNotice'
import { distinctVisibleCodeIds, type CodeApplicationIdentity } from '@/lib/coding-progress'
import type { CoderLens } from '@/lib/coder-color'

/**
 * #1531 D102 (1.5.9) — the codes a passage shows here. While blind mode withholds, only those
 * its lens shows — the page passes the viewer's OWN, an allow-list (#1541; a coding with no
 * coder id at all also shows, `isCoderVisible`'s rule); otherwise `asBefore`, the list exactly
 * as it was. Every reader's chips AND its focus dimming go
 * through it: a colleague's code must not light a passage up either. Measured before (the review
 * kit, 2026-11-05c): blind Alice's *By Source* view drew *Bob theme* on T1 and T3, each with a
 * "Remove code Bob theme" button. Unlike the *By Code* lists (D102's server flag), every payload
 * here names each application's coder, so the client lens can narrow it.
 */
/** #1758 (AL-17) — By Source with no code ticked in the Lens. */
export const BY_SOURCE_NO_CODES_TICKED = 'No codes are ticked in the Lens. Tick codes to show them on these passages.'

function shownCodeIds(
  details: readonly CodeApplicationIdentity[], lens: CoderLens | null, asBefore: number[],
  lensCodeIds: ReadonlySet<number>,
): number[] {
  const shown = lens ? distinctVisibleCodeIds(details, lens) : asBefore
  // #1758 (AL-17): and only the codes ticked in the Lens — the Content tab's rule (nothing
  // ticked shows nothing, as *By Code* lists nothing). The chips and the focus dimming follow
  // it; a passage's add list still reads every application (`viewer.applications`, #1592).
  return shown.filter(id => lensCodeIds.has(id))
}

interface ContentBySourceProps {
  projectId: number
  codes: Code[]
  allCodes?: Code[]
  codesStatus: ListStatus
  /**
   * #963 Tier 2 — whether the four source lists are an answer. REQUIRED, for
   * the same reason as `SourceSelector`'s: the page gate covers conversations
   * and not the other three, so this list said *"No sources available with
   * current filters."* — naming the FILTERS as the cause — while the lists it
   * filters were still loading.
   */
  sourcesLoad: ListLoad
  conversations: ConversationOption[]
  textColumns: TextColumnInfo[]
  documents?: DocumentListItem[]
  observations?: Observation[]
  selectedSourceId: string | null // 'c:123', 'cc:456', or 'd:789'
  onSourceSelect: (source: string | null) => void
  onCodeClick?: (codeId: number) => void
  source: 'all' | 'conversations' | 'text'
  excludeFacilitator?: boolean
  focusedCodeId?: number | null
  onFocusCode?: (codeId: number) => void
  onCodeChange?: () => void
  /**
   * #1531 D102 — blind mode's lens while it WITHHOLDS (the act — never keyed on the claim
   * `blind`), else `null`: every coder's chips, as before. REQUIRED, so a new mount has to
   * decide. #1541: pass the viewer's own (`onlyCoders([self])`), never `useBlindMode().blindLens`
   * — that hide set names only the ACTIVE roster, so an archived colleague's chips showed.
   */
  coderLens: CoderLens | null
  /**
   * #1758 (AL-17) — the codes ticked in the Lens: a passage's chips (and the focus dimming) show
   * only these, as *By Code* lists only these. REQUIRED, so a mount decides it; the page passes
   * its selection (empty = none, the Content tab's rule).
   */
  lensCodeIds: ReadonlySet<number>
  /**
   * #1592 — the viewer's coder id (`useAuth().user.id`). REQUIRED: a chip here shows a
   * distinct code, so its *Remove code* acts only when the viewer applied that code (the
   * door deletes the caller's application alone) — each payload names every code's
   * coder, so the readers can tell. `null` (not known) offers no remove.
   */
  viewerId: number | null
  /** The claim (`useBlindMode().blind`): drives the one notice. */
  blind: boolean
  /** Reveal colleagues' work (confirmed + logged by `BlindModeToggle`). */
  onReveal?: (surface?: string) => void
}

function parseSourceId(raw: string | null): { type: 'conversation' | 'comment_column' | 'document' | 'observation'; id: number } | null {
  if (!raw) return null
  if (raw.startsWith('c:')) return { type: 'conversation', id: Number(raw.slice(2)) }
  if (raw.startsWith('cc:')) return { type: 'comment_column', id: Number(raw.slice(3)) }
  if (raw.startsWith('d:')) return { type: 'document', id: Number(raw.slice(2)) }
  if (raw.startsWith('o:')) return { type: 'observation', id: Number(raw.slice(2)) }
  return null
}

export default function ContentBySource({
  projectId,
  codes,
  allCodes,
  codesStatus,
  sourcesLoad,
  conversations,
  textColumns,
  documents = [],
  observations = [],
  selectedSourceId,
  onSourceSelect,
  onCodeClick,
  source,
  excludeFacilitator,
  focusedCodeId,
  onFocusCode,
  onCodeChange,
  coderLens,
  lensCodeIds,
  viewerId,
  blind,
  onReveal,
}: ContentBySourceProps) {
  const [search, setSearch] = useState('')
  const parsedSource = useMemo(() => parseSourceId(selectedSourceId), [selectedSourceId])

  const codeMap = useMemo(() => {
    const m = new Map<number, Code>()
    for (const c of codes) m.set(c.id, c)
    return m
  }, [codes])

  // Group comment columns by dataset for the source list
  const textColumnsByDataset = useMemo(() => {
    const groups = new Map<string, { datasetName: string; columns: TextColumnInfo[] }>()
    for (const col of textColumns) {
      const key = col.dataset_name
      if (!groups.has(key)) groups.set(key, { datasetName: key, columns: [] })
      groups.get(key)!.columns.push(col)
    }
    return Array.from(groups.values())
  }, [textColumns])

  if (!parsedSource) {
    // Show source list for selection
    return (
      <div className="max-w-lg">
        <h3 className="text-sm font-semibold text-mm-text-secondary mb-3">Select a source to browse its content</h3>
        <div className="border rounded-lg divide-y bg-mm-surface">
          {/* Conversations section */}
          {source !== 'text' && conversations.length > 0 && (
            <div>
              <div className="px-3 py-1.5 bg-mm-bg text-xs font-medium text-mm-text-muted">
                Conversations ({conversations.length})
              </div>
              {conversations.map(conv => (
                <button
                  key={conv.id}
                  className="w-full flex items-center gap-2.5 px-3 py-2 text-left hover:bg-mm-surface-hover transition-colors"
                  onClick={() => onSourceSelect(`c:${conv.id}`)}
                >
                  <span className="text-sm flex-1 truncate">{conv.name}</span>
                  <ChevronRight className="w-3.5 h-3.5 text-mm-text-faint" />
                </button>
              ))}
            </div>
          )}

          {/* Comment columns section */}
          {source !== 'conversations' && textColumnsByDataset.length > 0 && (
            <>
              {textColumnsByDataset.map(group => (
                <div key={group.datasetName}>
                  <div className="px-3 py-1.5 bg-mm-bg text-xs font-medium text-mm-text-muted">
                    {group.datasetName} ({group.columns.length} column{group.columns.length !== 1 ? 's' : ''})
                  </div>
                  {group.columns.map(col => (
                    <button
                      key={col.column_id}
                      className="w-full flex items-center gap-2.5 px-3 py-2 text-left hover:bg-mm-surface-hover transition-colors"
                      onClick={() => onSourceSelect(`cc:${col.column_id}`)}
                    >
                      <MessageSquare className="w-3.5 h-3.5 text-mm-text-faint flex-shrink-0" />
                      <span className="text-sm flex-1 truncate">
                        {col.column_name || col.column_text.slice(0, 60)}
                      </span>
                      <span className="text-xs text-mm-text-faint tabular-nums">
                        {col.coded_count} coded
                      </span>
                      <ChevronRight className="w-3.5 h-3.5 text-mm-text-faint" />
                    </button>
                  ))}
                </div>
              ))}
            </>
          )}

          {/* Documents section */}
          {source !== 'text' && documents.length > 0 && (
            <div>
              <div className="px-3 py-1.5 bg-mm-bg text-xs font-medium text-mm-text-muted">
                Documents ({documents.length})
              </div>
              {documents.map(doc => (
                <button
                  key={doc.id}
                  className="w-full flex items-center gap-2.5 px-3 py-2 text-left hover:bg-mm-surface-hover transition-colors"
                  onClick={() => onSourceSelect(`d:${doc.id}`)}
                >
                  <FileText className="w-3.5 h-3.5 text-mm-text-faint flex-shrink-0" />
                  <span className="text-sm flex-1 truncate">{doc.name}</span>
                  <ChevronRight className="w-3.5 h-3.5 text-mm-text-faint" />
                </button>
              ))}
            </div>
          )}

          {/* Observations section (D25 — clips browse like documents) */}
          {source !== 'text' && observations.length > 0 && (
            <div>
              <div className="px-3 py-1.5 bg-mm-bg text-xs font-medium text-mm-text-muted">
                Observations ({observations.length})
              </div>
              {observations.map(obs => (
                <button
                  key={obs.id}
                  className="w-full flex items-center gap-2.5 px-3 py-2 text-left hover:bg-mm-surface-hover transition-colors"
                  onClick={() => onSourceSelect(`o:${obs.id}`)}
                >
                  <Video className="w-3.5 h-3.5 text-mm-text-faint flex-shrink-0" />
                  <span className="text-sm flex-1 truncate">{obs.name}</span>
                  <span className="text-xs text-mm-text-faint tabular-nums">
                    {obs.segment_count} clip{obs.segment_count !== 1 ? 's' : ''}
                  </span>
                  <ChevronRight className="w-3.5 h-3.5 text-mm-text-faint" />
                </button>
              ))}
            </div>
          )}

          {/* Empty state — #963: an unanswered list is not a filtered-out one,
              and this copy blames the filters. */}
          {sourcesLoad.status !== 'ready' ? (
            <LoadState
              load={sourcesLoad}
              loadingLabel="Loading sources…"
              failedTitle="Your sources could not be loaded"
            />
          ) : null}
          {sourcesLoad.status === 'ready' &&
           ((source === 'conversations' && conversations.length === 0 && documents.length === 0) ||
            (source === 'text' && textColumns.length === 0) ||
            (source === 'all' && conversations.length === 0 && textColumns.length === 0 && documents.length === 0)) && (
            <div className="px-3 py-8 text-center text-mm-text-muted text-sm">
              No sources available with current filters.
            </div>
          )}
        </div>
      </div>
    )
  }

  // Source is selected — show content
  return (
    <div className="space-y-4">
      {/* Back link */}
      <div className="flex items-center gap-3">
        <button
          className="inline-flex items-center gap-1 text-sm text-mm-text-muted hover:text-mm-text"
          onClick={() => { onSourceSelect(null); setSearch('') }}
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          All sources
        </button>
        <div className="relative ml-auto">
          <Search className="absolute left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-mm-text-muted" />
          <Input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search content…"
            className="pl-8 h-8 text-sm w-48"
          />
          {search && (
            <button
              className="absolute right-2 top-1/2 -translate-y-1/2 text-mm-text-muted hover:text-mm-text"
              onClick={() => setSearch('')}
              aria-label="Clear search"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* #517's rule: a blind-scoped surface says so. The chips are the viewer's own; the
          readers' "N coded" counts are source counts, which include every coder (#454). */}
      <BlindScopeNotice blind={blind} onReveal={onReveal}>
        Blind mode is on — each passage shows only your own codes. The coded counts include every coder.
      </BlindScopeNotice>

      {/* #1758 (AL-17): with nothing ticked no passage shows a code — say why, or the source
          reads as uncoded beside its own "N coded". */}
      {lensCodeIds.size === 0 && (
        <p className="text-xs text-mm-text-muted">{BY_SOURCE_NO_CODES_TICKED}</p>
      )}

      {parsedSource.type === 'conversation' ? (
        <ConversationReader
          projectId={projectId}
          conversationId={parsedSource.id}
          conversationName={conversations.find(c => c.id === parsedSource.id)?.name ?? 'Conversation'}
          codeMap={codeMap}
          allCodes={allCodes ?? codes}
          codesStatus={codesStatus}
          onCodeClick={onCodeClick}
          excludeFacilitator={excludeFacilitator}
          search={search}
          focusedCodeId={focusedCodeId}
          onFocusCode={onFocusCode}
          onCodeChange={onCodeChange}
          coderLens={coderLens}
          lensCodeIds={lensCodeIds}
          viewerId={viewerId}
        />
      ) : parsedSource.type === 'document' ? (
        <DocumentReader
          projectId={projectId}
          documentId={parsedSource.id}
          documentName={documents.find(d => d.id === parsedSource.id)?.name ?? 'Document'}
          codeMap={codeMap}
          allCodes={allCodes ?? codes}
          codesStatus={codesStatus}
          onCodeClick={onCodeClick}
          search={search}
          focusedCodeId={focusedCodeId}
          onFocusCode={onFocusCode}
          onCodeChange={onCodeChange}
          coderLens={coderLens}
          lensCodeIds={lensCodeIds}
          viewerId={viewerId}
        />
      ) : parsedSource.type === 'observation' ? (
        <ObservationReader
          projectId={projectId}
          observationId={parsedSource.id}
          observationName={observations.find(o => o.id === parsedSource.id)?.name ?? 'Observation'}
          codeMap={codeMap}
          allCodes={allCodes ?? codes}
          codesStatus={codesStatus}
          onCodeClick={onCodeClick}
          search={search}
          focusedCodeId={focusedCodeId}
          onFocusCode={onFocusCode}
          onCodeChange={onCodeChange}
          coderLens={coderLens}
          lensCodeIds={lensCodeIds}
          viewerId={viewerId}
        />
      ) : (
        <CommentColumnReader
          projectId={projectId}
          columnId={parsedSource.id}
          columnInfo={textColumns.find(c => c.column_id === parsedSource.id)}
          codeMap={codeMap}
          allCodes={allCodes ?? codes}
          codesStatus={codesStatus}
          onCodeClick={onCodeClick}
          search={search}
          focusedCodeId={focusedCodeId}
          onFocusCode={onFocusCode}
          onCodeChange={onCodeChange}
          coderLens={coderLens}
          lensCodeIds={lensCodeIds}
          viewerId={viewerId}
        />
      )}
    </div>
  )
}


// ── Conversation Reader ──────────────────────────────────────────────────

function ConversationReader({
  projectId,
  conversationId,
  conversationName,
  codeMap,
  allCodes,
  codesStatus,
  onCodeClick,
  excludeFacilitator,
  search,
  focusedCodeId,
  onFocusCode,
  onCodeChange,
  coderLens,
  lensCodeIds,
  viewerId,
}: {
  projectId: number
  conversationId: number
  conversationName: string
  codeMap: Map<number, Code>
  allCodes: Code[]
  codesStatus: ListStatus
  onCodeClick?: (codeId: number) => void
  excludeFacilitator?: boolean
  search?: string
  focusedCodeId?: number | null
  onFocusCode?: (codeId: number) => void
  onCodeChange?: () => void
  coderLens: CoderLens | null
  lensCodeIds: ReadonlySet<number>
  viewerId: number | null
}) {
  const segmentsQuery = useQuery({
    queryKey: ['conversation-segments-readonly', projectId, conversationId],
    queryFn: () => segmentsApi.list(conversationId),
    enabled: !!conversationId,
  })
  const data = segmentsQuery.data
  /**
   * #963 Tier 3 — the four readers on this tab each WAITED for their request
   * and each answered a settled failure with the bare *"No data available."*,
   * which says nothing about what went wrong and reads as a fact about the
   * source. One load per reader: they are four different requests, and only
   * one reader is on screen at a time (a source is selected), so there is no
   * duplicate-notice question here.
   */
  const segmentsLoad = useListLoad(segmentsQuery)
  const landingRef = useMainContentLanding()

  if (segmentsLoad.status !== 'ready' || !data) {
    return (
      <LoadState
        load={segmentsLoad}
        loadingLabel="Loading conversation…"
        failedTitle="This conversation could not be loaded."
        landingRef={landingRef}
      />
    )
  }

  const searchLower = (search ?? '').toLowerCase()
  let segments = excludeFacilitator ? data.segments.filter(s => !s.is_facilitator) : data.segments
  const totalCount = segments.length
  if (searchLower) segments = segments.filter(s => s.text.toLowerCase().includes(searchLower))

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-lg font-semibold">{conversationName}</h3>
        <Link
          to={`/projects/${projectId}/conversations/${conversationId}`}
          className="text-sm text-mm-blue-text hover:underline flex items-center gap-1"
        >
          <ExternalLink className="w-3.5 h-3.5" />
          Open in workspace
        </Link>
      </div>

      {searchLower && segments.length === 0 && (
        <div className="text-center py-8 text-mm-text-muted text-sm">No segments match your search.</div>
      )}

      <div className="border rounded-lg overflow-hidden divide-y divide-mm-border-subtle bg-mm-surface">
        {segments.map((seg, idx) => {
          const shown = shownCodeIds(seg.applied_code_details, coderLens, seg.applied_codes, lensCodeIds)
          const isFocused = focusedCodeId == null || shown.includes(focusedCodeId)
          return (
          <div
            key={seg.id}
            className={`flex items-start gap-3 px-4 py-3 ${
              seg.is_facilitator ? 'bg-mm-bg/50' : ''
            }`}
            style={getUnfocusedStyle(isFocused)}
          >
            {/* Gutter number */}
            <span className="text-[11px] text-mm-text-faint tabular-nums w-6 text-right flex-shrink-0 pt-0.5">
              {idx + 1}
            </span>

            {/* Speaker avatar */}
            <span
              className={`w-6 h-6 rounded-full text-[11px] font-semibold flex items-center justify-center ring-1 flex-shrink-0 mt-0.5 ${
                seg.is_facilitator
                  ? 'bg-purple-200 dark:bg-purple-900/50 text-purple-800 dark:text-purple-300 ring-purple-300 dark:ring-purple-700 opacity-60'
                  : 'bg-orange-200 dark:bg-orange-900/50 text-orange-800 dark:text-orange-300 ring-orange-300 dark:ring-orange-700'
              }`}
              title={seg.speaker_name || 'Unknown'}
            >
              {getSpeakerInitials(seg.speaker_name)}
            </span>

            {/* Content */}
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 mb-0.5">
                <span className={`text-xs font-medium ${seg.is_facilitator ? 'text-mm-text-faint' : 'text-mm-text-secondary'}`}>
                  {seg.speaker_name || 'Unknown'}
                </span>
                {seg.is_facilitator && (
                  <span className="text-[10px] text-purple-500 dark:text-purple-400 font-medium">Facilitator</span>
                )}
              </div>
              <p className={`text-sm ${seg.is_facilitator ? 'text-mm-text-muted' : 'text-mm-text'}`}>
                {searchLower ? highlightText(seg.text, search ?? '') : seg.text}
              </p>
              {(shown.length > 0 || onCodeChange) && (
                <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                  {onCodeChange ? (
                    <InlineCodeActions
                      projectId={projectId}
                      itemType="segment"
                      itemId={seg.id}
                      appliedCodeIds={shown}
                      codeMap={codeMap}
                      allCodes={allCodes}
                      codesStatus={codesStatus}
                      // #1592: a remove only where the viewer applied the code.
                      viewer={{ coderId: viewerId, applications: seg.applied_code_details }}
                      onCodeChange={onCodeChange}
                      onFocusCode={onFocusCode ?? onCodeClick}
                    />
                  ) : (
                    // Distinct codes only (read-only, no attribution): the bare
                    // array is per-coder, so dedupe to avoid duplicate keys/chips (#441).
                    [...new Set(shown)].map(cid => {
                      const code = codeMap.get(cid)
                      if (!code) return null
                      return (
                        <CodeChip
                          key={cid}
                          code={code}
                          size="xs"
                          onClick={onFocusCode ?? onCodeClick}
                        />
                      )
                    })
                  )}
                </div>
              )}
            </div>
          </div>
          )
        })}
      </div>

      <p className="text-xs text-mm-text-faint mt-2">
        {searchLower ? `${segments.length} match${segments.length !== 1 ? 'es' : ''} of ` : ''}
        {totalCount} segment{totalCount !== 1 ? 's' : ''}
        {' \u00B7 '}
        {data.coded_count ?? 0} coded
      </p>
    </div>
  )
}


// ── Document Reader ─────────────────────────────────────────────────────

function DocumentReader({
  projectId,
  documentId,
  documentName,
  codeMap,
  allCodes,
  codesStatus,
  onCodeClick,
  search,
  focusedCodeId,
  onFocusCode,
  onCodeChange,
  coderLens,
  lensCodeIds,
  viewerId,
}: {
  projectId: number
  documentId: number
  documentName: string
  codeMap: Map<number, Code>
  allCodes: Code[]
  codesStatus: ListStatus
  onCodeClick?: (codeId: number) => void
  search?: string
  focusedCodeId?: number | null
  onFocusCode?: (codeId: number) => void
  onCodeChange?: () => void
  coderLens: CoderLens | null
  lensCodeIds: ReadonlySet<number>
  viewerId: number | null
}) {
  const documentQuery = useQuery({
    queryKey: ['document-segments-readonly', projectId, documentId],
    queryFn: () => documentsApi.getDetail(projectId, documentId),
    enabled: !!documentId,
  })
  const data = documentQuery.data

  const documentLoad = useListLoad(documentQuery)
  const landingRef = useMainContentLanding()

  if (documentLoad.status !== 'ready' || !data) {
    return (
      <LoadState
        load={documentLoad}
        loadingLabel="Loading document…"
        failedTitle="This document could not be loaded."
        landingRef={landingRef}
      />
    )
  }

  const searchLower = (search ?? '').toLowerCase()
  const allSegments = data.segments.filter(s => !s.merged_into_id && !s.split_into_id)
  const totalCount = allSegments.length
  const segments = searchLower ? allSegments.filter(s => s.text.toLowerCase().includes(searchLower)) : allSegments
  // #1077 (a) — the SERVER's count, never `codes.length > 0` here. That test
  // counted a model's labels, universal-only markers (#400) and every coder at
  // once, so a document a model labelled read as coded on this tab while the
  // gauges said it was not. `coded_segment_count` is `coding_counts`' people-only
  // figure on the same payload — the conversation reader beside this one already
  // reads its own (`coded_count`, #1029).
  const codedCount = data.coded_segment_count

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-lg font-semibold">{documentName}</h3>
        <Link
          to={`/projects/${projectId}/documents/${documentId}`}
          className="text-sm text-mm-blue-text hover:underline flex items-center gap-1"
        >
          <ExternalLink className="w-3.5 h-3.5" />
          Open in workspace
        </Link>
      </div>

      {searchLower && segments.length === 0 && (
        <div className="text-center py-8 text-mm-text-muted text-sm">No segments match your search.</div>
      )}

      <div className="border rounded-lg overflow-hidden divide-y divide-mm-border-subtle bg-mm-surface">
        {segments.map((seg) => {
          // Distinct codes (per-coder rows collapse): one chip per code (#441).
          const appliedCodeIds = shownCodeIds(
            seg.codes.map(c => ({ code_id: c.id, user_id: c.user_id })), coderLens,
            [...new Set(seg.codes.map(c => c.id))], lensCodeIds,
          )
          const isFocused = focusedCodeId == null || appliedCodeIds.includes(focusedCodeId)
          return (
            <div
              key={seg.id}
              className="flex items-start gap-3 px-4 py-3"
              style={getUnfocusedStyle(isFocused)}
            >
              <span className="text-[11px] text-mm-text-faint tabular-nums w-6 text-right flex-shrink-0 pt-0.5">
                {seg.heading_level ? `H${seg.heading_level}` : `\u00B6${seg.sequence_order + 1}`}
              </span>
              <div className="flex-1 min-w-0">
                <p className={`text-sm text-mm-text ${seg.heading_level ? 'font-semibold' : ''}`}>
                  {searchLower ? highlightText(seg.text, search ?? '') : seg.text}
                </p>
                {(appliedCodeIds.length > 0 || onCodeChange) && (
                  <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                    {onCodeChange ? (
                      <InlineCodeActions
                        projectId={projectId}
                        itemType="segment"
                        itemId={seg.id}
                        appliedCodeIds={appliedCodeIds}
                        codeMap={codeMap}
                        allCodes={allCodes}
                        codesStatus={codesStatus}
                        // #1592: a remove only where the viewer applied the code.
                        viewer={{ coderId: viewerId, applications: seg.codes.map(c => ({ code_id: c.id, user_id: c.user_id })) }}
                        onCodeChange={onCodeChange}
                        onFocusCode={onFocusCode ?? onCodeClick}
                      />
                    ) : (
                      appliedCodeIds.map(cid => {
                        const code = codeMap.get(cid)
                        if (!code) return null
                        return (
                          <CodeChip
                            key={cid}
                            code={code}
                            size="xs"
                            onClick={onFocusCode ?? onCodeClick}
                          />
                        )
                      })
                    )}
                  </div>
                )}
              </div>
            </div>
          )
        })}
      </div>

      <p className="text-xs text-mm-text-faint mt-2">
        {searchLower ? `${segments.length} match${segments.length !== 1 ? 'es' : ''} of ` : ''}
        {totalCount} segment{totalCount !== 1 ? 's' : ''}
        {' \u00B7 '}
        {codedCount} coded
      </p>
    </div>
  )
}


// ── Comment Column Reader ────────────────────────────────────────────────

function CommentColumnReader({
  projectId,
  columnId,
  columnInfo,
  codeMap,
  allCodes,
  codesStatus,
  onCodeClick,
  search,
  focusedCodeId,
  onFocusCode,
  onCodeChange,
  coderLens,
  lensCodeIds,
  viewerId,
}: {
  projectId: number
  columnId: number
  columnInfo?: TextColumnInfo
  codeMap: Map<number, Code>
  allCodes: Code[]
  codesStatus: ListStatus
  onCodeClick?: (codeId: number) => void
  search?: string
  focusedCodeId?: number | null
  onFocusCode?: (codeId: number) => void
  onCodeChange?: () => void
  coderLens: CoderLens | null
  lensCodeIds: ReadonlySet<number>
  viewerId: number | null
}) {
  /**
   * #844 — the second caller of the texts endpoint, and it had TWO problems
   * with one fix.
   *
   * It fetched every text for the column (37.8 MB on a 75,699-record survey,
   * measured), and it filtered `search` CLIENT-SIDE over that whole set. Paging
   * the endpoint without moving the search to the server would have quietly
   * turned this pane's search into "search the first page" — a filter that
   * silently under-reports is worse than no filter, because it looks like it
   * worked. The endpoint has always supported `search`; this now uses it.
   *
   * ⚠️ `search` therefore belongs in the QUERY KEY. Leaving it out serves the
   * previous term's results for the new term.
   */
  const textsQuery = useInfiniteQuery({
    queryKey: ['text-column-readonly', projectId, columnId, search ?? ''],
    queryFn: ({ pageParam }) => textCodingApi.list(projectId, {
      column_ids: String(columnId),
      search: search || undefined,
      limit: TEXT_PAGE_SIZE,
      offset: pageParam,
    }),
    initialPageParam: 0,
    getNextPageParam: (last, all) =>
      last.has_more ? all.reduce((n, p) => n + p.texts.length, 0) : undefined,
    enabled: !!columnId,
  })

  /**
   * ⚠️ An INFINITE query: `data` is `{pages: [...]}`, so `listStatus`'s
   * `data !== undefined` test reads it exactly as it reads a flat one — and a
   * failed `fetchNextPage` leaves the earlier pages in hand, which is why this
   * reader never claimed "No data available." after a Load more. Only the FIRST
   * page's failure reaches here.
   */
  const { data, fetchNextPage, hasNextPage, isFetchingNextPage } = textsQuery
  const textsLoad = useListLoad(textsQuery)
  const landingRef = useMainContentLanding()

  if (textsLoad.status !== 'ready' || !data) {
    return (
      <LoadState
        load={textsLoad}
        loadingLabel="Loading texts…"
        failedTitle="These texts could not be loaded."
        landingRef={landingRef}
      />
    )
  }

  const columnLabel = columnInfo
    ? (columnInfo.column_name || columnInfo.column_text.slice(0, 60))
    : 'Text Column'
  const datasetLabel = columnInfo?.dataset_name ?? ''

  const searchLower = (search ?? '').toLowerCase()
  const comments = data.pages.flatMap(p => p.texts)
  const totalTexts = data.pages[0]?.total_texts ?? 0

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <div>
          <h3 className="text-lg font-semibold">{columnLabel}</h3>
          {datasetLabel && (
            <p className="text-sm text-mm-text-muted">{datasetLabel}</p>
          )}
        </div>
        <Link
          to={`/projects/${projectId}/datasets/text-coding`}
          className="text-sm text-mm-blue-text hover:underline flex items-center gap-1"
        >
          <ExternalLink className="w-3.5 h-3.5" />
          Open in Text Coding
        </Link>
      </div>

      <div className="space-y-2">
        {comments.length === 0 ? (
          <div className="text-center py-8 text-mm-text-muted">
            {searchLower ? 'No comments match your search.' : 'No comments in this column.'}
          </div>
        ) : (
          comments.map(comment => {
            const shown = shownCodeIds(comment.applied_code_details ?? [], coderLens, comment.applied_code_ids ?? [], lensCodeIds)
            const isFocused = focusedCodeId == null || shown.includes(focusedCodeId)
            return (
            <div
              key={comment.dataset_value_id}
              className="border rounded-lg overflow-hidden bg-mm-surface"
              style={{
                opacity: isFocused ? undefined : 0.35,
                filter: isFocused ? undefined : 'saturate(0.3)',
                transition: 'opacity 200ms, filter 200ms',
              }}
            >
              <div className="flex items-start gap-2 py-2.5 px-3 group">
                <MessageSquare className="w-4 h-4 text-mm-text-faint flex-shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 mb-0.5">
                    <span className="text-xs font-medium text-mm-text-secondary">
                      {comment.row_identifier || comment.participant_name || `Row ${comment.dataset_row_id}`}
                    </span>
                  </div>
                  <p className="text-sm text-mm-text">
                    {searchLower && comment.value_text ? highlightText(comment.value_text, search ?? '') : (comment.value_text || '\u2013')}
                  </p>
                  {(shown.length > 0 || onCodeChange) && (
                    <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                      {onCodeChange ? (
                        <InlineCodeActions
                          projectId={projectId}
                          itemType="text"
                          itemId={comment.dataset_value_id}
                          appliedCodeIds={shown}
                          codeMap={codeMap}
                          allCodes={allCodes}
                          codesStatus={codesStatus}
                          // #1592: a remove only where the viewer applied the code.
                          viewer={{ coderId: viewerId, applications: comment.applied_code_details ?? [] }}
                          onCodeChange={onCodeChange}
                          onFocusCode={onFocusCode ?? onCodeClick}
                        />
                      ) : (
                        shown.map((cid: number) => {
                          const code = codeMap.get(cid)
                          if (!code) return null
                          return (
                            <CodeChip
                              key={cid}
                              code={code}
                              size="xs"
                              onClick={onFocusCode ?? onCodeClick}
                            />
                          )
                        })
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
            )
          })
        )}
      </div>

      {/* #844: the counts describe the SELECTION (the server's `total_texts`),
          while `comments.length` is what has been loaded. With the search now
          server-side, a match count is the server's too \u2014 the old
          `comments.length` of a client-filtered array would have counted only
          the loaded page. */}
      <div className="flex items-center gap-3 mt-2">
        <p className="text-xs text-mm-text-faint" aria-live="polite">
          {searchLower
            ? `${totalTexts.toLocaleString()} match${totalTexts !== 1 ? 'es' : ''}`
            : `${totalTexts.toLocaleString()} comment${totalTexts !== 1 ? 's' : ''}`}
          {hasNextPage && ` \u00B7 ${comments.length.toLocaleString()} shown`}
          {columnInfo && ` \u00B7 ${columnInfo.coded_count} coded`}
        </p>
        {hasNextPage && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => void fetchNextPage()}
            disabled={isFetchingNextPage}
            aria-label={`Load more comments \u2014 ${(totalTexts - comments.length).toLocaleString()} remaining`}
          >
            {isFetchingNextPage ? 'Loading\u2026' : 'Load more'}
          </Button>
        )}
      </div>
    </div>
  )
}

// ── Observation Reader (D25 — clips browse like a document's paragraphs) ──

function ObservationReader({
  projectId,
  observationId,
  observationName,
  codeMap,
  allCodes,
  codesStatus,
  onCodeClick,
  search,
  focusedCodeId,
  onFocusCode,
  onCodeChange,
  coderLens,
  lensCodeIds,
  viewerId,
}: {
  projectId: number
  observationId: number
  observationName: string
  codeMap: Map<number, Code>
  allCodes: Code[]
  codesStatus: ListStatus
  onCodeClick?: (codeId: number) => void
  search?: string
  focusedCodeId?: number | null
  onFocusCode?: (codeId: number) => void
  onCodeChange?: () => void
  coderLens: CoderLens | null
  lensCodeIds: ReadonlySet<number>
  viewerId: number | null
}) {
  const clipsQuery = useQuery({
    queryKey: ['observation-segments', projectId, observationId],
    queryFn: () => observationsApi.listSegments(projectId, observationId),
    enabled: !!observationId,
  })
  const data = clipsQuery.data

  const clipsLoad = useListLoad(clipsQuery)
  const landingRef = useMainContentLanding()

  if (clipsLoad.status !== 'ready' || !data) {
    return (
      <LoadState
        load={clipsLoad}
        loadingLabel="Loading observation…"
        failedTitle="This observation could not be loaded."
        landingRef={landingRef}
      />
    )
  }

  const searchLower = (search ?? '').toLowerCase()
  const clips = searchLower ? data.filter(c => c.text.toLowerCase().includes(searchLower)) : data

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-lg font-semibold">{observationName}</h3>
        <Link
          to={`/projects/${projectId}/observations/${observationId}`}
          className="text-sm text-mm-blue-text hover:underline flex items-center gap-1"
        >
          <ExternalLink className="w-3.5 h-3.5" />
          Open in workspace
        </Link>
      </div>

      {searchLower && clips.length === 0 && (
        <div className="text-center py-8 text-mm-text-muted text-sm">No clips match your search.</div>
      )}

      <div className="border rounded-lg overflow-hidden divide-y divide-mm-border-subtle bg-mm-surface">
        {clips.map((clip) => {
          // Distinct codes (per-coder rows collapse): one chip per code (#441).
          const appliedCodeIds = shownCodeIds(clip.applied_code_details, coderLens, [...new Set(clip.applied_codes)], lensCodeIds)
          const isFocused = focusedCodeId == null || appliedCodeIds.includes(focusedCodeId)
          const timecode = clip.start_time === clip.end_time
            ? formatTimecode(clip.start_time)
            : `${formatTimecode(clip.start_time)}–${formatTimecode(clip.end_time)}`
          return (
            <div
              key={clip.id}
              className="flex items-start gap-3 px-4 py-3"
              style={getUnfocusedStyle(isFocused)}
            >
              <span className="text-[11px] text-mm-text-faint tabular-nums flex-shrink-0 pt-0.5 w-24">
                {timecode}
              </span>
              <div className="flex-1 min-w-0">
                <p className={`text-sm ${clip.text ? 'text-mm-text' : 'italic text-mm-text-faint'}`}>
                  {clip.text
                    ? (searchLower ? highlightText(clip.text, search ?? '') : clip.text)
                    : 'Unlabeled clip'}
                </p>
                {(appliedCodeIds.length > 0 || onCodeChange) && (
                  <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                    {onCodeChange ? (
                      <InlineCodeActions
                        projectId={projectId}
                        itemType="segment"
                        itemId={clip.id}
                        appliedCodeIds={appliedCodeIds}
                        codeMap={codeMap}
                        allCodes={allCodes}
                        codesStatus={codesStatus}
                        // #1592: a remove only where the viewer applied the code.
                        viewer={{ coderId: viewerId, applications: clip.applied_code_details }}
                        onCodeChange={onCodeChange}
                        onFocusCode={onFocusCode ?? onCodeClick}
                      />
                    ) : (
                      appliedCodeIds.map(cid => {
                        const code = codeMap.get(cid)
                        if (!code) return null
                        return (
                          <CodeChip key={cid} code={code} size="xs" onClick={onCodeClick} />
                        )
                      })
                    )}
                  </div>
                )}
              </div>
              <Link
                to={`/projects/${projectId}/observations/${observationId}?clip=${clip.id}`}
                className="text-xs text-mm-blue-text hover:underline flex-shrink-0 pt-0.5"
                title="Open this clip in the observation workspace"
              >
                View
              </Link>
            </div>
          )
        })}
      </div>
    </div>
  )
}
