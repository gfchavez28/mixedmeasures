import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation } from 'react-router'
import { Gauge } from 'lucide-react'
import { toast } from 'sonner'

import { LoadFailedNotice, LoadingNotice } from '@/components/LoadStatus'
import { NothingToRate } from '@/components/ratings/NothingToRate'
import RatingControls, { RATING_PANEL_ID, RATING_TAB_PREFIX } from '@/components/ratings/RatingControls'
import RatingList from '@/components/ratings/RatingList'
import RatingWalk from '@/components/ratings/RatingWalk'
import type { SavedRating, SaveRating } from '@/components/ratings/rating-save'
import { searchBoxReducer } from '@/hooks/useCodebookState'
import { useComposableSearchParams, type ComposableSetSearchParams } from '@/hooks/useComposableSearchParams'
import { useListLoad } from '@/hooks/useListLoad'
import { useMainContentLanding } from '@/hooks/useMainContentLanding'
import { useProjectLayout } from '@/layouts/ProjectLayout'
import { codingApi, codesApi } from '@/lib/api'
import type { RatingQueueEntry, RatingView } from '@/lib/api/coding'
import { saveFailureMessage } from '@/lib/api/error-utils'
import { useAuth } from '@/lib/auth-context'
import { invalidateAfterRating } from '@/lib/coding-cache'
import { listStatus } from '@/lib/list-status'
import { filterKey, ratingChoices, ratingFilter, RATING_PARAMS, type RatingFilter } from '@/lib/rating-choices'
import { commitRating, entryKey } from '@/lib/rating-commit'
import { nothingToRateReason } from '@/lib/rating-queue-empty'
import { afterSave, takeAnswer, viewCounts, type RatingAnswer, type RatingTally } from '@/lib/rating-tally'

/**
 * The Ratings page (#35 variant B; the three views, #1949): everything this coder has coded with a rating
 * scale. *Unrated* is walked one entry at a time (`RatingWalk`); *Rated* and *All* are lists whose
 * entries open in place (`RatingList`). This file holds what they share: the question asked, the counts,
 * and the one road a rating is saved by.
 *
 * 🔴 **No colleague's rating, anywhere** (the developer, 2026-09-12). The queue is own-applications-only
 * at the server, so the page is blind by construction: there is no reveal to gate, and nothing here
 * consults `useBlindMode`. Seeing someone else's rating before giving yours destroys the independence a
 * reliability coefficient needs.
 */

/** How many entries one answer brings. */
const PAGE = 50
/** A pause in typing that asks the search. */
const SEARCH_PAUSE_MS = 300

const NO_CHOICES = new URLSearchParams()

/**
 * 🔴 **#1693 — a coder switch is a new page.** Everything the page holds is ONE coder's: the lists, what
 * this pass saved, a save still out. The key throws all of it away at once, so state added later is
 * covered. **The address is thrown away with it:** it outlives the key, and the last coder's code may be one
 * this coder never used. Until it has been cleared it is not read, or the new coder's page would open on it.
 */
export default function RatingSweep() {
  const { projectId } = useProjectLayout()
  const { user } = useAuth()
  const coderId = user?.id ?? null
  const location = useLocation()
  const [params, setParams] = useComposableSearchParams()

  const [owner, setOwner] = useState<{ coderId: number | null; left: string | null }>({ coderId, left: null })
  if (owner.coderId !== coderId) {
    setOwner({ coderId, left: owner.coderId === null ? null : location.key })
  }
  const lastCoders = owner.left === location.key && params.size > 0
  useEffect(() => {
    if (lastCoders) setParams(new URLSearchParams(), { replace: true })
  }, [lastCoders, setParams])

  return (
    <CoderSweep
      key={`${projectId}:${coderId}`}
      projectId={projectId}
      coderId={coderId}
      params={lastCoders ? NO_CHOICES : params}
      setParams={setParams}
    />
  )
}

function CoderSweep({ projectId, coderId, params, setParams }: {
  projectId: number
  coderId: number | null
  params: URLSearchParams
  setParams: ComposableSetSearchParams
}) {
  const queryClient = useQueryClient()
  const landing = useMainContentLanding()

  // "Last viewed" on the Analysis page, as the other four pages it opens do.
  useEffect(() => {
    localStorage.setItem(`mm-last-analysis-${projectId}`, 'ratings')
  }, [projectId])

  // ── What is asked for: the address ─────────────────────────────────────────

  const location = useLocation()
  const choices = useMemo(() => ratingChoices(params), [params])
  /**
   * D428 — an address that names no view is the page being opened: on *Unrated* while something waits,
   * otherwise on *All*. Decided once, for that address: rating the last one does not turn the page.
   */
  const [opened, setOpened] = useState<{ at: string; view: RatingView } | null>(null)
  const view = choices.view ?? (opened?.at === location.key ? opened.view : null)
  const filter = useMemo(() => ratingFilter(choices, view), [choices, view])
  const here = useMemo(() => filterKey(filter), [filter])

  /** The box keeps its own text and the address follows it (`url-state.md` §2). */
  const [box, dispatchBox] = useReducer(searchBoxReducer, { text: choices.search, writes: [] })
  const [seenAt, setSeenAt] = useState(location.key)
  if (location.key !== seenAt) {
    setSeenAt(location.key)
    dispatchBox({ type: 'location', urlSearch: choices.search })
  }

  /**
   * The one writer of the address. Every write carries the view the page is on, so an address without one
   * is always a page being opened, and the search as it stands in the box, so a view or a code chosen
   * within the pause does not put back the words before it.
   */
  const choose = useCallback((next: Partial<{ view: RatingView; codeId: number | null; search: string; secondLook: boolean }>) => {
    setParams(prev => {
      const put = (key: string, value: string | null) => { if (value) prev.set(key, value); else prev.delete(key) }
      const to = next.view ?? view
      if (to) put(RATING_PARAMS.view, to)
      if (next.codeId !== undefined) put(RATING_PARAMS.code, next.codeId === null ? null : String(next.codeId))
      put(RATING_PARAMS.search, next.search ?? box.text)
      // Another view is another list: it opens whole.
      if (next.view !== undefined) put(RATING_PARAMS.secondLook, null)
      if (next.secondLook !== undefined) put(RATING_PARAMS.secondLook, next.secondLook ? '1' : null)
      return prev
    }, { replace: true })
  }, [setParams, view, box.text])

  useEffect(() => {
    if (box.text === choices.search) return
    const timer = setTimeout(() => choose({}), SEARCH_PAUSE_MS)
    return () => clearTimeout(timer)
  }, [box.text, choices.search, choose])

  // ── The answer ─────────────────────────────────────────────────────────────

  const ask = useCallback(async (asked: RatingFilter, after?: string, signal?: AbortSignal): Promise<RatingAnswer> => {
    const at = performance.now()
    const answer = await codingApi.getRatingQueue(projectId, {
      view: asked.view,
      codeId: asked.codeId ?? undefined,
      search: asked.search || undefined,
      secondLook: asked.secondLook || undefined,
      after,
      limit: PAGE,
    }, signal)
    return { ...answer, asked: at, codeId: asked.codeId, search: asked.search }
  }, [projectId])

  // 🔴 #1693 — the queue is the CODER's own, so the coder is in its key: without it a switch was answered
  // from the previous coder's cache.
  const query = useQuery({
    queryKey: ['rating-queue', projectId, coderId, filter.view, filter.codeId, filter.search, filter.secondLook],
    queryFn: ({ signal }) => ask(filter, undefined, signal),
    // The lists are read when they are opened. Behind the walk a re-read keeps the count true (#1456).
    refetchOnWindowFocus: filter.view === 'unrated',
  })
  const load = useListLoad(query)
  /**
   * ⚠️ **Never a STALE cached answer that is being re-read** (#1456): a rating given anywhere marks this
   * query, and a walk or a list taken from the cache would show it as it was, for as long as it stands.
   */
  const answer = query.data && !(query.isFetching && query.isStale) ? query.data : undefined

  const [lastTally, setTally] = useState<RatingTally | null>(null)
  const tally = answer ? takeAnswer(lastTally, answer) : lastTally
  if (tally !== lastTally) setTally(tally)
  const countsKnown = tally !== null && tally.search === filter.search
  const perCode = tally?.perCode ?? []
  const counts = viewCounts(perCode, filter.codeId)
  const everyCode = viewCounts(perCode, null)
  const secondLooks = countsKnown && tally.codeId === filter.codeId ? tally.secondLooks[filter.view] : undefined

  if (view === null && answer) setOpened({ at: location.key, view: counts.unrated > 0 ? 'unrated' : 'all' })

  // #1905 — the codes list says why there is nothing at all. The workbenches' key, so a visit after coding
  // reads it from the cache.
  const codesQuery = useQuery({ queryKey: ['codes', projectId], queryFn: () => codesApi.list(projectId) })
  const codeList = codesQuery.data?.codes
  const codes = codeList ?? []
  /** Each code's scale as it is now: a snapshot may stand for as long as it is read (`onLiveScale`). */
  const scales = useMemo(() => new Map((codeList ?? []).flatMap(c => (c.magnitude_scale ? [[c.id, c.magnitude_scale] as const] : []))), [codeList])
  const codebookHref = `/projects/${projectId}/analysis/codebook`
  const nothing = countsKnown && !filter.search && everyCode.all === 0
    ? <NothingToRate reason={nothingToRateReason(listStatus(codesQuery), codes)} codebookHref={codebookHref} />
    : null

  // ── Saving ─────────────────────────────────────────────────────────────────

  /**
   * What this pass has saved. Kept across a change of view, code or search on purpose: it is keyed per
   * ENTRY, and *rated in this pass* is the pass's.
   */
  const [saved, setSaved] = useState<Record<string, SavedRating>>({})
  /**
   * 🔴 #1481 — one rating at a time. Two keys in quick succession were two writes and two steps, so the
   * second entry was never shown. A ref, because `isPending` reaches a handler only after a render.
   */
  const savingRef = useRef(false)
  const isSaving = useCallback(() => savingRef.current, [])
  /** The question on screen NOW, for a save that lands late. */
  const hereRef = useRef(here)
  useLayoutEffect(() => { hereRef.current = here })

  interface Save {
    entry: RatingQueueEntry
    value: number | null
    wasRated: boolean
    hadSecondLook: boolean
    done: () => void
    began: number
    from: string
  }
  const { mutate, isPending } = useMutation({
    mutationFn: ({ entry, value }: Save) => commitRating(projectId, entry, value),
    onSettled: () => { savingRef.current = false },
    onSuccess: (_res, { entry, value, wasRated, hadSecondLook, done, began, from }) => {
      const key = entryKey(entry)
      const at = performance.now()
      setSaved(s => ({ ...s, [key]: { value, codeId: entry.code_id, at, wasWaiting: s[key]?.wasWaiting ?? !wasRated } }))
      // #1425 — what a rating moves elsewhere: the rating α, the grid, the consensus count, the participant
      // table's marker, and the four workbench lists (all inactive here). The queue is marked, not refetched.
      invalidateAfterRating(queryClient, projectId, { lists: true })

      // 🔴 A question asked WHILE this was being saved may have been answered before it or after it, and the
      // page cannot tell. Ask again; the walk and the lists are snapshots and stay put. ⚠️ Cancelled first:
      // a first answer still on its way is joined by an invalidation, never replaced.
      const queue = { queryKey: ['rating-queue', projectId] }
      const overlapped = hereRef.current !== from || queryClient.getQueryCache().findAll(queue).some(q =>
        q.state.fetchStatus === 'fetching' || ((q.state.data as RatingAnswer | undefined)?.asked ?? 0) >= began)
      if (overlapped) void queryClient.cancelQueries(queue).then(() => queryClient.invalidateQueries(queue))
      else {
        setTally(t => t && afterSave(t, { codeId: entry.code_id, wasRated, isRated: value !== null, hadSecondLook }))
      }
      done()
    },
    // The server's own reason: "Restore it before rating it" is the only useful sentence there is (#871).
    onError: err => { toast.error(saveFailureMessage(err)) },
  })
  const save = useCallback<SaveRating>((entry, value, now, done) => {
    if (savingRef.current) return false
    savingRef.current = true
    mutate({
      entry, value, wasRated: now.rated, hadSecondLook: now.secondLook, done, began: performance.now(), from: here,
    })
    return true
  }, [mutate, here])

  const { refetch } = query
  const loadNext = useCallback(async () => {
    const pressed = performance.now()
    const result = await refetch()
    // ⚠️ `refetch()` answers with the query's CURRENT result, which may be the old one (a request replaced
    // by an invalidation): only an answer asked since the press is a next batch.
    return result.status === 'success' && result.data.asked >= pressed ? result.data : null
  }, [refetch])
  const fetchAfter = (after: string) => ask(filter, after)

  // ── Who has the keyboard ───────────────────────────────────────────────────

  /**
   * 🔴 **D133 and D430.** The scale takes the keyboard as it appears, so digits rate at once: after a rating,
   * a skip, a code chosen, a view clicked. But a search brings up another entry while it is being typed, and
   * *3 years* would rate it 3. So while the keyboard is in the row of controls the scale leaves it there,
   * unless what the coder did in that row hands it over.
   */
  const controlsRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const handedOver = useRef(false)
  const onHandOver = useCallback((hands: boolean) => { handedOver.current = hands }, [])
  const scaleTakesKeyboard = useCallback(() => {
    const active = document.activeElement
    const elsewhere = active !== null
      && (controlsRef.current?.contains(active) || active.closest('[role=listbox], [role=dialog], [role=menu]') !== null)
    const takes = handedOver.current || !elsewhere
    handedOver.current = false
    return takes
  }, [])
  const scaleHasKeyboard = useCallback(() =>
    document.activeElement?.closest('[data-testid="magnitude-strip"]') != null, [])

  const searchNow = () => {
    if (box.text !== choices.search) choose({})
    // The same question: the entry on screen is its answer, and the scale is there already. Otherwise the
    // scale takes the keyboard when the new answer brings it.
    if (box.text.trim() === filter.search) {
      panelRef.current?.querySelector<HTMLElement>(
        '[data-testid="magnitude-strip"] [role="radiogroup"], [data-testid="magnitude-strip"] input')?.focus()
    }
  }

  // ── The page ───────────────────────────────────────────────────────────────

  const ratedInPass = useMemo(() => Object.values(saved).filter(s =>
    s.wasWaiting && s.value !== null && (filter.codeId === null || s.codeId === filter.codeId)).length,
  [saved, filter.codeId])
  /**
   * ⚠️ *Rated in this pass* only without a search: the page does not know which of them it would find, and
   * two quantities of different scope must not meet in one sentence (#979).
   */
  const progress = !countsKnown || view !== 'unrated' ? ''
    : `${counts.unrated > 0 ? `${counts.unrated.toLocaleString()} waiting` : 'Nothing waiting'}${
      ratedInPass > 0 && !filter.search ? ` · ${ratedInPass.toLocaleString()} rated in this pass` : ''}`

  const failed = load.status === 'failed' || load.retrying
  const show = (next: RatingView) => { handedOver.current = true; choose({ view: next }) }

  return (
    // 🔴 **The content column is bounded (#980).** Unconstrained, the strip takes the whole window: 1816px at
    // 1920, an instrument whose two ends cannot be read in one gaze. The strip's other mounts sit inside a
    // workbench column, so the bound belongs HERE. `max-w-4xl` matches `MergeProject`.
    <div className="flex flex-col gap-3 p-4 md:p-6 [@media(max-height:480px)]:gap-1.5 [@media(max-height:480px)]:p-2.5 w-full max-w-4xl mx-auto">
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h1 className="text-lg font-semibold text-mm-text flex items-center gap-2 [@media(max-height:480px)]:text-base">
          <Gauge className="w-4 h-4 text-mm-blue" aria-hidden="true" />
          Ratings
        </h1>
        {/* What is left, not a percentage: that would need a denominator that means something only at the end. */}
        <p className="text-xs text-mm-text-secondary" aria-live="polite">{progress}</p>
      </header>

      <RatingControls
        ref={controlsRef}
        view={filter.view}
        onView={next => choose({ view: next })}
        codeId={filter.codeId}
        codeName={codes.find(c => c.id === filter.codeId)?.name ?? null}
        onCode={next => choose({ codeId: next })}
        perCode={perCode}
        countsKnown={countsKnown}
        search={box.text}
        onSearch={text => dispatchBox({ type: 'typed', value: text })}
        onSearchNow={searchNow}
        onHandOver={onHandOver}
        onScale={scaleHasKeyboard}
      />

      <div ref={panelRef} id={RATING_PANEL_ID} role="tabpanel" aria-labelledby={`${RATING_TAB_PREFIX}-${filter.view}`}>
        {failed ? (
          <LoadFailedNotice title="Your ratings could not be loaded." load={load} landingRef={landing} />
        ) : (
          <Panel key={here} answer={answer} label={filter.search ? 'Searching…' : 'Loading your ratings…'}>
            {taken => (view === null ? null : view === 'unrated' ? (
              <RatingWalk
                answer={taken}
                filter={filter}
                scales={scales}
                waiting={counts.unrated}
                elsewhere={everyCode.unrated - counts.unrated}
                saved={saved}
                saving={isPending}
                isSaving={isSaving}
                save={save}
                keyboard={scaleTakesKeyboard}
                loadNext={loadNext}
                loadingNext={query.isFetching}
                onSeeRatings={() => show('rated')}
                nothing={nothing}
              />
            ) : (
              <RatingList
                answer={taken}
                filter={filter}
                scales={scales}
                projectId={projectId}
                saved={saved}
                saving={isPending}
                isSaving={isSaving}
                save={save}
                fetchAfter={fetchAfter}
                secondLooks={secondLooks}
                onSecondLook={only => choose({ secondLook: only })}
                onView={show}
                onClearSearch={() => { dispatchBox({ type: 'typed', value: '' }); choose({ search: '' }) }}
                onAllCodes={() => choose({ codeId: null })}
                notRatable={tally?.notRatable ?? []}
                codebookHref={codebookHref}
                nothing={nothing}
              />
            ))}
          </Panel>
        )}
      </div>
    </div>
  )
}

/**
 * Holds the FIRST answer to one question, so what is drawn from it is a snapshot, and says that it is
 * looking until there is one: never *none* (`list-load-state.md` §1). Keyed on the question by its caller,
 * which is what makes a late answer to another one harmless (#1480).
 */
function Panel({ answer, label, children }: {
  answer: RatingAnswer | undefined
  label: string
  children: (taken: RatingAnswer) => React.ReactNode
}) {
  const [taken, setTaken] = useState<RatingAnswer | null>(null)
  if (taken === null && answer) setTaken(answer)
  return taken ? children(taken) : <LoadingNotice label={label} />
}
