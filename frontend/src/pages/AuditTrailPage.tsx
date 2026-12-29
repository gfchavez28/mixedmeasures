/**
 * The audit trail (ROADMAP row 65, D423–D427): what was done in this project, by whom and when.
 *
 * Read-only. What a line may name is the server's (`services/audit_trail_page.py`); what it says is
 * `lib/audit-trail-sentences.ts`; the address, days and links are `lib/audit-trail-view.ts`.
 *
 * 🔴 While colleagues' work is hidden the page asks for the viewer's own entries only, whatever the
 * address says, and asks for nothing until that is known (D424, `useBlindScope`).
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import DateBox from '@/components/audit-trail/DateBox'
import TrailRow from '@/components/audit-trail/TrailRow'
import { LoadFailedNotice, LoadingNotice } from '@/components/LoadStatus'
import BlindScopeNotice from '@/components/qualitative-analysis/BlindScopeNotice'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useBlindScope } from '@/hooks/useBlindScope'
import { useComposableSearchParams } from '@/hooks/useComposableSearchParams'
import { useListLoad } from '@/hooks/useListLoad'
import { useMainContentLanding } from '@/hooks/useMainContentLanding'
import { useProjectLayout } from '@/layouts/ProjectLayout'
import { AUDIT_TRAIL_KINDS, auditTrailApi } from '@/lib/api'
import { byDay, choicesInUrl, dayHeading, KIND_LABELS, startInWords, trailFilters, TRAIL_PARAMS } from '@/lib/audit-trail-view'
import { useAuth } from '@/lib/auth-context'

const ALL = 'all'
/** A date box drawn as the menus beside it are (`ui/select.tsx`). */
const CONTROL = 'flex h-8 items-center gap-1.5 rounded-md border border-input px-3 text-xs text-mm-text-secondary shadow-xs'

export default function AuditTrailPage() {
  const { projectId } = useProjectLayout()
  const { user } = useAuth()
  const selfId = user?.id ?? null
  const { coderScope, scopeReady, blind, toggleReveal } = useBlindScope(projectId)
  const [params, setParams] = useComposableSearchParams()
  const landing = useMainContentLanding()

  const choices = choicesInUrl(params)
  const filters = trailFilters(choices, coderScope)
  const narrowed = Boolean(filters.kind || filters.date_from || filters.date_to || (choices.who !== null && !coderScope))
  const choose = (key: string, value: string) => setParams(prev => {
    if (value) prev.set(key, value)
    else prev.delete(key)
    return prev
  }, { replace: true })

  const query = useInfiniteQuery({
    queryKey: ['audit-trail', projectId, 'page', filters],
    queryFn: ({ pageParam }) => auditTrailApi.page(projectId, { ...filters, before: pageParam }),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: last => last.next_before ?? undefined,
    enabled: scopeReady,
    // Every act in the app adds an entry and none of them refreshes this list, so arriving reads it
    // again. Not on focus: that would re-read every page loaded.
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
  })
  const people = useQuery({
    queryKey: ['audit-trail', projectId, 'people'],
    queryFn: () => auditTrailApi.people(projectId, {}),
    enabled: scopeReady && !coderScope,
  })

  const load = useListLoad(query)
  const pages = query.data?.pages
  const lines = useMemo(() => pages?.flatMap(page => page.lines) ?? [], [pages])
  const start = pages?.[pages.length - 1].start ?? null
  // One clock for the page: two readings either side of midnight would head one list with two Todays.
  const [now] = useState(() => new Date())

  // The last *Show earlier* takes its own button away. Focus goes to what stands in its place.
  const endRef = useRef<HTMLParagraphElement>(null)
  const pressed = useRef(false)
  const more = query.hasNextPage
  useEffect(() => {
    if (more || !pressed.current) return
    pressed.current = false
    endRef.current?.focus()
  }, [more])

  const whoKnown = choices.who === null || people.data?.some(person => person.id === choices.who)

  return (
    // `relative`: the sr-only line below is absolute, and with no box of its own it lengthened the document.
    <div className="relative max-w-4xl mx-auto px-3.5 py-3.5">
      <h1 className="text-lg font-bold text-mm-text">Audit Trail</h1>
      <p className="mt-0.5 mb-3 text-sm text-mm-text-secondary">
        What was done in this project, by whom and when. It cannot say why: write your reasons in a memo.
      </p>

      <BlindScopeNotice blind={blind} onReveal={toggleReveal} surface="audit-trail" className="mb-3">
        Colleagues’ work is hidden, so this lists only what you did.
      </BlindScopeNotice>

      <div role="group" aria-label="Filters" className="mb-3 flex flex-wrap items-center gap-2">
        {scopeReady && !coderScope && (
          <Select value={choices.who === null ? ALL : String(choices.who)} onValueChange={v => choose(TRAIL_PARAMS.who, v === ALL ? '' : v)}>
            <SelectTrigger aria-label="Who" className="h-8 w-auto max-w-60 gap-1.5 text-xs">
              <span className="text-mm-text-secondary">Who:</span> <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>Everyone</SelectItem>
              {people.data?.map(person => (
                <SelectItem key={person.id} value={String(person.id)}>{person.id === selfId ? `${person.name} (you)` : person.name}</SelectItem>
              ))}
              {/* A link can name somebody with nothing here; the control says so rather than standing empty. */}
              {!whoKnown && <SelectItem value={String(choices.who)}>{people.data ? 'Somebody else' : '…'}</SelectItem>}
            </SelectContent>
          </Select>
        )}
        <Select value={choices.what ?? ALL} onValueChange={v => choose(TRAIL_PARAMS.what, v === ALL ? '' : v)}>
          <SelectTrigger aria-label="What" className="h-8 w-auto max-w-72 gap-1.5 text-xs">
            <span className="text-mm-text-secondary">What:</span> <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>Everything</SelectItem>
            {AUDIT_TRAIL_KINDS.map(kind => <SelectItem key={kind} value={kind}>{KIND_LABELS[kind]}</SelectItem>)}
          </SelectContent>
        </Select>
        {([['From', TRAIL_PARAMS.from, choices.from], ['To', TRAIL_PARAMS.to, choices.to]] as const).map(([label, key, value]) => (
          <label key={key} className={CONTROL}>
            {label}:
            <DateBox value={value ?? ''} onDate={date => choose(key, date)} />
          </label>
        ))}
      </div>

      {load.status === 'failed' || load.retrying ? (
        <LoadFailedNotice title="The audit trail could not be loaded." load={load} landingRef={landing} />
      ) : load.status === 'loading' ? (
        <LoadingNotice label="Loading the audit trail…" />
      ) : (
        <>
          {lines.length === 0 && (
            <div className="rounded-lg border border-mm-surface-border bg-mm-surface px-4 py-6 text-center text-sm text-mm-text-secondary">
              {narrowed ? 'Nothing recorded matches these filters.'
                : coderScope ? 'Nothing you did is recorded in this project yet.'
                : 'Nothing is recorded in this project yet.'}
              {narrowed && (
                <div className="mt-2">
                  <Button variant="outline" size="sm" onClick={() => {
                    setParams(prev => {
                      Object.values(TRAIL_PARAMS).forEach(key => prev.delete(key))
                      return prev
                    }, { replace: true })
                    landing.current?.focus()
                  }}>
                    Clear filters
                  </Button>
                </div>
              )}
            </div>
          )}
          {byDay(lines).map(({ key, day, lines: ofDay }) => (
            <section key={key} aria-labelledby={`trail-${key}`} className="mb-3">
              <h2 id={`trail-${key}`} className="mb-1.5 text-sm font-semibold text-mm-text">{dayHeading(day, now)}</h2>
              <ul className="rounded-lg border border-mm-surface-border bg-mm-surface">
                {ofDay.map(line => (
                  <TrailRow key={line.newest_id} line={line} projectId={projectId} selfId={selfId} filters={filters} />
                ))}
              </ul>
            </section>
          ))}
          {more && (
            <Button
              variant="outline"
              size="sm"
              aria-disabled={query.isFetchingNextPage || undefined}
              onClick={() => {
                if (query.isFetchingNextPage) return
                pressed.current = true
                void query.fetchNextPage()
              }}
            >
              {query.isFetchingNextPage ? 'Loading…' : 'Show earlier'}
            </Button>
          )}
          {query.isFetchNextPageError && !query.isFetchingNextPage && (
            <p role="alert" className="mt-1.5 text-xs text-mm-text-secondary">
              The earlier entries could not be loaded. Press Show earlier to try again.
            </p>
          )}
          {!more && start && (
            <p ref={endRef} tabIndex={-1} className="px-0.5 py-1 text-xs text-mm-text-secondary outline-none">
              {startInWords(start, now)}
            </p>
          )}
          <p className="sr-only" role="status">{`${lines.length} ${lines.length === 1 ? 'line' : 'lines'} shown`}</p>
        </>
      )}
    </div>
  )
}
