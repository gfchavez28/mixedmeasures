/**
 * The Data grid's LIST: which records it shows, in which order (#1627, D436–D445): sorted, searched and
 * filtered.
 *
 * 🔴 **Made once, then held (D441).** The server makes a list of record ids; the page asks for them 200
 * at a time (`DatasetView`), and every refetch the app does refreshes those 200 and moves nothing. The
 * list is asked for again when the question changes, on *Update*, and when the page is opened: no
 * `invalidateQueries` in the app may reach it, so its key does not begin with `dataset`
 * (`participant-link-cache.ts` invalidates every key that does).
 *
 * The question is in the address (`lib/record-view.ts`). What is DRAWN is `held`, the last list that
 * arrived: while another is being made the old one stays on screen, with its own sort and its own page.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { DATASET_PAGE_SIZE, datasetsApi, isNotFoundAnswer, retryUnanswered } from '@/lib/api'
import { useComposableSearchParams } from '@/hooks/useComposableSearchParams'
import { useListLoad } from '@/hooks/useListLoad'
import {
  EVERY_RECORD, LONGEST_QUESTION, changeFilter, filterParams, putRecordView, recordView, recordViewKey,
  type FilterOf, type RecordView,
} from '@/lib/record-view'

/**
 * The words are the same whether the variable was deleted or is one a blind viewer may not see (D445):
 * the server answers the two alike, and this must not tell them apart either.
 */
export const SORT_GONE = 'The variable these records were sorted by is not in this dataset. They are in their original order.'
export const FILTER_GONE = 'A variable these records were filtered by is not in this dataset. That filter was removed.'
export const QUESTION_TOO_LONG = 'That is more than the grid can filter by at once. Remove a value or a filter first.'

/** The variables a refused list names as not in this dataset (`_listed_columns`). */
function variablesNotHere(error: unknown): number[] {
  if (!isNotFoundAnswer(error)) return []
  const detail = (error as { response?: { data?: { detail?: { variables?: unknown } } } }).response?.data?.detail
  return Array.isArray(detail?.variables) ? detail.variables : []
}

const uses = (view: RecordView, variable: number) =>
  view.sort === variable || view.filters.some(filter => filter.of === variable)

interface HeldList {
  view: RecordView
  /** null: every record, in the dataset's own order, which needs no list. */
  rowIds: number[] | null
  /** When it was asked for. A change saved after that is not known to be in it. */
  asked: number
}

const EVERY: HeldList = { view: EVERY_RECORD, rowIds: null, asked: 0 }

const lastPage = (records: number) => Math.max(0, Math.ceil(records / DATASET_PAGE_SIZE) - 1) * DATASET_PAGE_SIZE

export function useRecordList({ projectId, datasetId, coderScope, enabled }: {
  projectId: number
  datasetId: number
  coderScope: string | undefined
  enabled: boolean
}) {
  const queryClient = useQueryClient()
  const [params, setParams] = useComposableSearchParams()
  const asked = useMemo(() => recordView(params), [params])
  const askedKey = recordViewKey(asked)
  const words = asked.find.trim()
  const filters = useMemo(() => filterParams(asked.filters), [asked.filters])
  const scope = coderScope ?? 'every-coder'
  /** *Update*: the same question, asked again. */
  const [update, setUpdate] = useState(0)

  const query = useQuery<HeldList>({
    queryKey: ['record-list', projectId, datasetId, asked.sort, asked.descending, words, filters, update, scope],
    queryFn: async ({ signal }) => {
      const at = performance.now()
      const question = { ...asked, find: words }, view = { ...question, filters }
      const rowIds = await datasetsApi.recordList(projectId, datasetId, view, coderScope, signal)
      return { view: question, rowIds, asked: at }
    },
    enabled: enabled && askedKey !== '',
    initialData: askedKey === '' ? EVERY : undefined,
    // Never across a change of blind scope: the old order may be a withheld variable's.
    placeholderData: (before, from) => (from?.queryKey[from.queryKey.length - 1] === scope ? before : undefined),
    staleTime: Infinity,
    gcTime: 0,
    retry: retryUnanswered,
  })
  const load = useListLoad(query)
  const held = query.data ?? null
  const heldKey = held ? recordViewKey(held.view) : null

  // ── The question ───────────────────────────────────────────────────────────

  /**
   * The one writer. The words come from the find box after a pause, or as the keyboard leaves it, so a
   * sort chosen within the pause finds them here: the setter starts from the last write, not the last
   * render. Two ticks made quickly add up for the same reason.
   *
   * A question longer than an address can carry is not asked (`LONGEST_QUESTION`): what is on screen
   * stays, and the page says so. One that only gets shorter always goes through.
   */
  const choose = useCallback((change: (before: RecordView) => RecordView) => {
    let tooLong = false
    setParams(prev => {
      const before = recordView(prev), next = change(before)
      const length = recordViewKey(next).length
      tooLong = length > LONGEST_QUESTION && length > recordViewKey(before).length
      return tooLong ? prev : putRecordView(prev, next)
    }, { replace: true })
    if (tooLong) toast.error(QUESTION_TOO_LONG, { id: 'record-question-too-long' })
  }, [setParams])
  const setFind = useCallback((find: string) => choose(view => ({ ...view, find })), [choose])
  const remake = useCallback(() => setUpdate(n => n + 1), [])
  /** A press on the order already asked for makes the list again, as Excel's sort does. */
  const sortBy = useCallback((sort: number | null, descending = false) => {
    if (sort === asked.sort && descending === asked.descending) remake()
    else choose(view => ({ ...view, sort, descending }))
  }, [asked.sort, asked.descending, remake, choose])
  /** `type`: the variable's type now ('' for the *Participant* column), kept with the filter. */
  const filterBy = useCallback((of: FilterOf, type: string, change: (choices: string[]) => string[]) => {
    choose(view => ({ ...view, filters: changeFilter(view.filters, of, type, change) }))
  }, [choose])
  const clearFilters = useCallback(() => choose(view => ({ ...view, filters: [] })), [choose])

  /** Takes variables that are not in the dataset out of the question, and keeps the rest of it. */
  const dropVariables = useCallback((gone: number[]) => {
    const sorted = asked.sort !== null && gone.includes(asked.sort)
    const isGone = (of: FilterOf) => of !== 'participant' && gone.includes(of)
    choose(view => ({
      ...view,
      sort: view.sort !== null && gone.includes(view.sort) ? null : view.sort,
      filters: view.filters.filter(filter => !isGone(filter.of)),
    }))
    if (sorted) toast.info(SORT_GONE, { id: `sort-gone-${datasetId}` })
    if (asked.filters.some(filter => isGone(filter.of))) toast.info(FILTER_GONE, { id: `filter-gone-${datasetId}` })
  }, [choose, asked, datasetId])
  const notHere = useMemo(
    () => variablesNotHere(query.isError ? query.error : null).filter(variable => uses(asked, variable)),
    [query.isError, query.error, asked],
  )
  useEffect(() => { if (notHere.length > 0) dropVariables(notHere) }, [notHere, dropVariables])

  // ── The page of it on screen ───────────────────────────────────────────────

  // Kept with the question it was turned to: another question opens at its beginning.
  const [page, setPage] = useState<{ of: string | null; offset: number }>({ of: '', offset: 0 })
  const turnedTo = page.of === heldKey ? page.offset : 0
  const pageOffset = held?.rowIds ? Math.min(turnedTo, lastPage(held.rowIds.length)) : turnedTo
  const setPageOffset = useCallback((offset: number) => setPage({ of: heldKey, offset }), [heldKey])
  /** A record opened from elsewhere is shown among all of them, in their own order (D442). */
  const openInOriginalOrder = useCallback((offset: number) => setPage({ of: '', offset }), [])
  const rowIds = held?.rowIds ?? null
  const pageRowIds = useMemo(
    () => (rowIds ? rowIds.slice(pageOffset, pageOffset + DATASET_PAGE_SIZE).join(',') : null),
    [rowIds, pageOffset],
  )

  // ── What happened since it was made ────────────────────────────────────────

  const patch = useCallback((ids: (before: number[]) => number[]) => {
    queryClient.setQueriesData<HeldList>({ queryKey: ['record-list', projectId, datasetId] },
      list => (list?.rowIds ? { ...list, rowIds: ids(list.rowIds) } : list))
  }, [queryClient, projectId, datasetId])
  /** Records that are no longer there leave the list. */
  const drop = useCallback((gone: number[]) => {
    const out = new Set(gone)
    patch(before => before.filter(id => !out.has(id)))
  }, [patch])
  /** A new record has no place in it yet: it goes at the end, and the grid goes there (D442). */
  const add = useCallback((rowId: number) => {
    if (!rowIds) return
    patch(before => [...before, rowId])
    setPage({ of: heldKey, offset: lastPage(rowIds.length + 1) })
  }, [patch, rowIds, heldKey])

  const [changes, setChanges] = useState<{ records: ReadonlyMap<number, number>; variable: number }>(
    { records: new Map(), variable: -1 },
  )
  const recordChanged = useCallback((rowId: number) => setChanges(before => (
    { ...before, records: new Map(before.records).set(rowId, performance.now()) })), [])
  const variableChanged = useCallback(() => setChanges(before => ({ ...before, variable: performance.now() })), [])
  const changed = useMemo(() => {
    if (!held?.rowIds) return { records: 0, variable: false }
    return {
      records: [...changes.records.values()].filter(at => at >= held.asked).length,
      variable: changes.variable >= held.asked,
    }
  }, [held, changes])

  /** What the list being made differs in from the one on screen. */
  const doing = !held || askedKey === heldKey ? 'Updating…'
    : words !== held.view.find ? 'Searching…'
      : filters.join('\n') !== filterParams(held.view.filters).join('\n') ? 'Filtering…' : 'Sorting…'

  return {
    asked, held, load,
    /** What is being done, while another list is being made and `held` is still the one before it. */
    making: query.isPlaceholderData ? doing : null,
    /** It could not be made. A refused variable is not this: it leaves the question, and the rest is asked again. */
    failed: (load.status === 'failed' && notHere.length === 0) || load.retrying,
    showEveryRecord: useCallback(() => choose(() => EVERY_RECORD), [choose]),
    setFind, sortBy, filterBy, clearFilters, dropVariables, remake,
    pageOffset, setPageOffset, openInOriginalOrder, pageRowIds,
    drop, add, recordChanged, variableChanged, changed,
  }
}

export type RecordList = ReturnType<typeof useRecordList>
