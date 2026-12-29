import { useId, useState } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { PASSAGE_LINK } from '@/components/participant-page/passage-link'
import { LoadFailedNotice, LoadingNotice } from '@/components/LoadStatus'
import { useListLoad } from '@/hooks/useListLoad'
import { auditTrailApi, type AuditTrailFilters, type AuditTrailLine } from '@/lib/api'
import { sentenceText, trailSentence, type SentencePart } from '@/lib/audit-trail-sentences'
import { clock, thingPath } from '@/lib/audit-trail-view'

function Parts({ parts, line, projectId }: { parts: SentencePart[]; line: AuditTrailLine; projectId: number }) {
  return parts.map((part, i) => {
    if (typeof part === 'string') return part
    if ('name' in part) return <strong key={i} className="font-semibold">{part.name}</strong>
    const to = thingPath(projectId, part.thing, line)
    return to
      ? <Link key={i} to={to} className={PASSAGE_LINK}>{part.thing.name}</Link>
      : <strong key={i} className="font-semibold">{part.thing.name}</strong>
  })
}

/** Who did it. Null is the app itself; an id with no name is somebody this install no longer has. */
function who(line: AuditTrailLine, selfId: number | null): string {
  if (line.user_id === null) return 'The app'
  return line.user_id === selfId ? 'You' : line.user_name ?? 'Unknown person'
}

interface TrailRowProps {
  line: AuditTrailLine
  projectId: number
  selfId: number | null
  /** What the page was read with: a run is opened under the same (D424 rides here too). */
  filters: AuditTrailFilters
}

export default function TrailRow({ line, projectId, selfId, filters }: TrailRowProps) {
  const [open, setOpen] = useState(false)
  const runId = useId()
  const { parts, notes } = trailSentence(line)
  const folded = line.count > 1

  return (
    <li className="border-t border-mm-border-subtle first:border-t-0 px-3.5 py-2 text-sm">
      <div className="grid gap-x-3 sm:grid-cols-[8rem_7rem_minmax(0,1fr)]">
        <span className="text-mm-text-secondary tabular-nums">{clock(line)}</span>
        <span className="font-semibold text-mm-text [overflow-wrap:anywhere]">{who(line, selfId)}</span>
        <div className="min-w-0 text-mm-text [overflow-wrap:anywhere]">
          <Parts parts={parts} line={line} projectId={projectId} />
          {folded && (
            <>
              {' '}
              <button
                type="button"
                onClick={() => setOpen(was => !was)}
                aria-expanded={open}
                aria-controls={open ? runId : undefined}
                // Every run's button says the same two words, so the name goes on to say of what.
                aria-label={`${open ? 'Hide each' : 'Show each'}: ${sentenceText(parts)}`}
                // 24 px to press, in a 20 px line.
                className={`${PASSAGE_LINK} -my-0.5 ml-1 py-0.5`}
              >
                {open ? 'Hide each' : 'Show each'}
              </button>
            </>
          )}
          {notes.map(note => <p key={note} className="mt-0.5 text-xs text-mm-text-secondary">{note}</p>)}
          {open && <Run id={runId} line={line} projectId={projectId} filters={filters} />}
        </div>
      </div>
    </li>
  )
}

/** The entries of one run. Who and which day are the line's own, so each says when and what. */
function Run({ id, line, projectId, filters }: { id: string; line: AuditTrailLine; projectId: number; filters: AuditTrailFilters }) {
  const query = useInfiniteQuery({
    queryKey: ['audit-trail', projectId, 'run', line.newest_id, line.oldest_id, filters],
    queryFn: ({ pageParam }) => auditTrailApi.run(projectId, line, { ...filters, before: pageParam }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: last => last.next_before ?? undefined,
  })
  const load = useListLoad(query)
  const entries = query.data?.pages.flatMap(page => page.lines) ?? []

  return (
    <div id={id} className="mt-1.5 border-l-2 border-mm-border-subtle pl-3">
      {load.status === 'ready' ? (
        <>
          <ul>
            {entries.map(entry => {
              const { parts, notes } = trailSentence(entry)
              return (
                <li key={entry.newest_id} className="py-0.5">
                  <span className="mr-2 text-mm-text-secondary tabular-nums">{clock(entry)}</span>
                  <Parts parts={parts} line={entry} projectId={projectId} />
                  {notes.length > 0 && <span className="text-xs text-mm-text-secondary"> {notes.join(' ')}</span>}
                </li>
              )
            })}
          </ul>
          {query.hasNextPage && (
            <button
              type="button"
              className={`${PASSAGE_LINK} min-h-6`}
              aria-disabled={query.isFetchingNextPage || undefined}
              aria-label={`Show more: ${sentenceText(trailSentence(line).parts)}`}
              onClick={() => { if (!query.isFetchingNextPage) void query.fetchNextPage() }}
            >
              {query.isFetchingNextPage ? 'Loading…' : 'Show more'}
            </button>
          )}
          {query.isFetchNextPageError && !query.isFetchingNextPage && (
            <p role="alert" className="text-xs text-mm-text-secondary">The rest could not be loaded. Press Show more to try again.</p>
          )}
        </>
      ) : load.status === 'failed' || load.retrying ? (
        <LoadFailedNotice title="These entries could not be loaded." load={load} size="panel" />
      ) : (
        <LoadingNotice label="Loading the entries…" size="panel" />
      )}
    </div>
  )
}
