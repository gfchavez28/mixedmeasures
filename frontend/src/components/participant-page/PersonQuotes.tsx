import { useRef, useState } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { excerptsApi, type QuotedExcerptItem, type QuotedExcerptsParams } from '@/lib/api'
import { LoadState } from '@/components/LoadStatus'
import { useBlindScope } from '@/hooks/useBlindScope'
import { useListLoad } from '@/hooks/useListLoad'
import { quotedExcerptsQueryKey } from '@/lib/quoted-excerpts-key'
import { FOCUS_RING } from '@/lib/selection'
import { PASSAGE_LINK } from './passage-link'

const FIRST = 5

/** Where a quote is, and the way there. A clip has no participant, so none reaches this page. */
function placeOf(projectId: number, q: QuotedExcerptItem): { source: string; at: string; to: string } {
  const n = q.sequence_order === null ? null : q.sequence_order + 1
  if (q.document_id !== null) {
    return {
      source: q.document_name ?? q.source_name, at: n === null ? 'open' : `segment ${n}`,
      to: `/projects/${projectId}/documents/${q.document_id}?segment=${q.segment_id}`,
    }
  }
  if (q.conversation_id !== null) {
    return {
      source: q.source_name, at: n === null ? 'open' : `turn ${n}`,
      to: `/projects/${projectId}/conversations/${q.conversation_id}?segment=${q.segment_id}`,
    }
  }
  return {
    source: q.dataset_name ?? q.source_name, at: q.column_name ?? 'open',
    to: `/projects/${projectId}/datasets/text-coding?columns=${q.column_id}`,
  }
}

/** Row 63 — the quotes taken from what this person said. */
export function PersonQuotes({ projectId, participantId }: { projectId: number; participantId: number }) {
  const { coderScope, scopeReady } = useBlindScope(projectId)
  // D99: every quote stays while blind (a quote records no author). The scope narrows the codes
  // sent beside each one, which this list does not show but would still receive.
  const params: QuotedExcerptsParams = {
    participant_ids: String(participantId), ...(coderScope ? { coder_ids: coderScope } : {}),
  }
  const query = useQuery({
    queryKey: quotedExcerptsQueryKey(projectId, params),
    queryFn: () => excerptsApi.listQuoted(projectId, params),
    enabled: scopeReady,
  })
  const load = useListLoad(query)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const [showAll, setShowAll] = useState(false)
  const quotes = query.data?.excerpts

  return (
    <div className="p-4">
      <div className="flex items-baseline gap-3">
        <h3 ref={headingRef} tabIndex={-1} className={`text-sm font-semibold text-mm-text rounded-sm ${FOCUS_RING}`}>
          Quotes
        </h3>
        {quotes && quotes.length > 0 && (
          <span className="text-xs text-mm-text-muted">{quotes.length.toLocaleString()}</span>
        )}
      </div>
      {!quotes ? (
        <LoadState load={load} size="panel" landingRef={headingRef} loadingLabel="Loading their quotes…"
          failedTitle="Their quotes could not be loaded." />
      ) : quotes.length === 0 ? (
        <p className="mt-1.5 text-sm text-mm-text-muted">No quotes from them yet.</p>
      ) : (
        <>
          <ul className="mt-2 space-y-2.5">
            {(showAll ? quotes : quotes.slice(0, FIRST)).map(q => {
              const { source, at, to } = placeOf(projectId, q)
              return (
                <li key={q.excerpt_id} className="border-l-[3px] border-mm-green pl-3 text-sm text-mm-text">
                  <span className="[overflow-wrap:anywhere]">{q.text}</span>
                  <span className="mt-0.5 block text-xs text-mm-text-muted">
                    {source}, <Link to={to} className={PASSAGE_LINK}>{at}</Link>
                  </span>
                </li>
              )
            })}
          </ul>
          {quotes.length > FIRST && (
            <button type="button" aria-expanded={showAll} onClick={() => setShowAll(v => !v)}
              className={`mt-2 min-h-6 text-xs ${PASSAGE_LINK}`}>
              {showAll ? `Show the first ${FIRST}` : `Show all ${quotes.length.toLocaleString()}`}
            </button>
          )}
        </>
      )}
    </div>
  )
}
