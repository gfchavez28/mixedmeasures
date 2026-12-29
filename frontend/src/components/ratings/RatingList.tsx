import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Link } from 'react-router'

import { EmptyBox, LINK } from '@/components/ratings/NothingToRate'
import RatingRow from '@/components/ratings/RatingRow'
import { entryNow, onLiveScale, type LiveScales, type SavedRating, type SaveRating } from '@/components/ratings/rating-save'
import { Button } from '@/components/ui/button'
import type { NotRatableCodeCount, RatingQueueEntry } from '@/lib/api/coding'
import { reportsItsOwnFailure } from '@/lib/query-client'
import type { RatingFilter } from '@/lib/rating-choices'
import { entryKey } from '@/lib/rating-commit'
import type { RatingAnswer } from '@/lib/rating-tally'
import { whyNotRatable } from '@/lib/rating-words'

/** An entry, and when the answer that listed it was asked: what was saved since speaks for it. */
interface Listed { entry: RatingQueueEntry; asked: number }
interface Snapshot { total: number; rows: Listed[]; nextAfter: string | null }

const listed = (answer: RatingAnswer): Listed[] => answer.entries.map(entry => ({ entry, asked: answer.asked }))

/**
 * *Rated* and *All*: everything the coder has coded with a scale, under its source, fifty at a time.
 *
 * 🔴 **A snapshot, as the walk is.** It is read again when the view, the code or the search changes and
 * at no other time (`RatingSweep` keys it on all three), so an entry whose rating is cleared, or one
 * rated under *Rated*, stays where the coder is looking. The next fifty come from the last answer's
 * `next_after`, never by position: an entry that left would shift one past the edge.
 */
export default function RatingList({
  answer, filter, scales, projectId, saved, saving, isSaving, save, fetchAfter, secondLooks, onSecondLook, onView, onClearSearch,
  onAllCodes, notRatable, codebookHref, nothing,
}: {
  /** This filter's first answer; the list goes on from it by itself. */
  answer: RatingAnswer
  filter: RatingFilter
  scales: LiveScales
  projectId: number
  saved: Record<string, SavedRating>
  saving: boolean
  isSaving: () => boolean
  save: SaveRating
  fetchAfter: (after: string) => Promise<RatingAnswer>
  /** How many of this view's entries need a second look now; undefined while that is not known. */
  secondLooks: number | undefined
  onSecondLook: (only: boolean) => void
  onView: (view: 'unrated' | 'all') => void
  onClearSearch: () => void
  onAllCodes: () => void
  notRatable: NotRatableCodeCount[]
  codebookHref: string
  /** What to show when the coder has coded nothing with a scale; null when they have. */
  nothing: ReactNode
}) {
  const [list, setList] = useState<Snapshot>(() =>
    ({ total: answer.total, rows: listed(answer), nextAfter: answer.next_after }))
  const [open, setOpen] = useState<string | null>(null)
  const boxRef = useRef<HTMLDivElement>(null)

  /**
   * The entry whose button takes the keyboard next: only when it has been lost with the control that had it, or
   * is still on *Show 50 more*, whose new entries stand above it. Elsewhere, it is where the coder put it.
   */
  const landOn = useRef<string | null>(null)
  const moreRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const key = landOn.current
    if (key === null) return
    landOn.current = null
    const active = document.activeElement
    if (active && active !== document.body && active !== moreRef.current) return
    boxRef.current?.querySelector<HTMLElement>(`[data-entry="${key}"]`)?.focus()
  }, [open, list])

  // An entry opened low in the window would have its own scale over its words: the scale sticks to the foot.
  // Optional: jsdom has none.
  useEffect(() => {
    if (open !== null) boxRef.current?.querySelector('[data-open]')?.scrollIntoView?.({ block: 'nearest' })
  }, [open])

  const close = useCallback((key: string) => {
    // Closed already, or another opened meanwhile: the keyboard is where the coder put it.
    setOpen(o => (o === key ? null : o))
    landOn.current = key
  }, [])

  const more = useMutation({
    mutationFn: fetchAfter,
    // Said under the list. The app-wide default would say beside it that something could not be saved (#1776).
    onError: reportsItsOwnFailure,
    onSuccess: page => {
      const held = new Set(list.rows.map(r => entryKey(r.entry)))
      const fresh = listed(page).filter(r => !held.has(entryKey(r.entry)))
      const rows = [...list.rows, ...fresh]
      // Reading goes on at the first one it brought. The last page takes the button away with it.
      landOn.current = entryKey((fresh[0] ?? rows[rows.length - 1]).entry)
      setList({ total: list.total, rows, nextAfter: page.next_after })
    },
  })

  /** Consecutive entries of one source, which is how the server orders them. */
  const sources = useMemo(() => {
    const out: { key: string; label: string; rows: Listed[] }[] = []
    for (const row of list.rows) {
      const key = `${row.entry.source_type}-${row.entry.source_id}`
      if (out[out.length - 1]?.key === key) out[out.length - 1].rows.push(row)
      else out.push({ key, label: row.entry.source_label, rows: [row] })
    }
    return out
  }, [list])

  const shown = list.rows.length

  return (
    <div ref={boxRef} className="relative">
      <SecondLook only={filter.secondLook} count={secondLooks} onChange={onSecondLook} />

      {shown === 0 && (filter.secondLook
        ? <EmptyBox sentence="No rating here needs a second look." />
        : <Nothing filter={filter} onView={onView} onClearSearch={onClearSearch} onAllCodes={onAllCodes} nothing={nothing} />)}

      {sources.map(source => (
        <section key={`${source.key}-${entryKey(source.rows[0].entry)}`} className="mb-3" aria-label={source.label}>
          <h2 className="mb-1 text-sm font-semibold text-mm-text [overflow-wrap:anywhere]">{source.label}</h2>
          <ul className="rounded-lg border border-mm-surface-border bg-mm-surface">
            {source.rows.map(({ entry: listedAs, asked }) => {
              const entry = onLiveScale(listedAs, scales)
              const key = entryKey(entry)
              const now = entryNow(entry, asked, saved[key])
              return (
                <RatingRow
                  key={key}
                  entry={entry}
                  now={now}
                  search={filter.search}
                  projectId={projectId}
                  open={open === key}
                  saving={saving && open === key}
                  onOpen={() => setOpen(key)}
                  onClose={() => close(key)}
                  onCommit={value => {
                    // The number it already has: nothing to write, unless it settles a second look.
                    if (now.rated && now.rating === value && !now.secondLook) { if (!isSaving()) close(key) }
                    else save(entry, value, now, () => close(key))
                  }}
                  onClear={() => { save(entry, null, now, () => close(key)) }}
                />
              )
            })}
          </ul>
        </section>
      ))}

      {list.nextAfter !== null && (
        <p className="text-xs text-mm-text-secondary">
          Showing {shown.toLocaleString()} of {Math.max(list.total, shown).toLocaleString()}.{' '}
          <Button ref={moreRef} variant="link" size="sm" className="h-auto px-0 text-xs underline" aria-disabled={more.isPending || undefined}
            onClick={() => { if (!more.isPending) more.mutate(list.nextAfter!) }}>
            {more.isPending ? 'Loading…' : 'Show 50 more'}
          </Button>
        </p>
      )}
      {more.isError && (
        <p role="alert" className="mt-1 text-xs text-mm-text-secondary">
          The next ones could not be loaded. Press Show 50 more to try again.
        </p>
      )}
      {notRatable.length > 0 && <NotRatable codes={notRatable} codebookHref={codebookHref} />}
      <p className="sr-only" role="status">{`${shown.toLocaleString()} of ${Math.max(list.total, shown).toLocaleString()} shown`}</p>
    </div>
  )
}

/** D432: how many need one, and only those. ⚠️ Nothing while the count is not known. */
function SecondLook({ only, count, onChange }: {
  only: boolean
  count: number | undefined
  onChange: (only: boolean) => void
}) {
  if (!only && !count) return null
  const need = count === undefined ? 'Only the ratings that need a second look are shown.'
    : count === 0 ? 'Every rating here has had its second look.'
    : `${count.toLocaleString()} ${count === 1 ? 'rating needs' : 'ratings need'} a second look.`
  return (
    <p className="mb-2 text-sm text-mm-text">
      {need}{' '}
      <button type="button" className={LINK} onClick={() => onChange(!only)}>
        {only ? 'Show all' : 'Show only these'}
      </button>
    </p>
  )
}

/** Why the list is empty, said of what was asked, with the way out of it. */
function Nothing({ filter, onView, onClearSearch, onAllCodes, nothing }: {
  filter: RatingFilter
  onView: (view: 'unrated' | 'all') => void
  onClearSearch: () => void
  onAllCodes: () => void
  nothing: ReactNode
}) {
  if (filter.search) {
    return (
      <EmptyBox sentence={<>
        Nothing here matches “{filter.search}”.{' '}
        <button type="button" className={LINK} onClick={onClearSearch}>Clear the search</button>
      </>} />
    )
  }
  if (filter.codeId !== null) {
    return (
      <EmptyBox sentence={<>
        {filter.view === 'rated' ? 'You have not rated anything with this code yet.' : 'You have not coded anything with this code.'}{' '}
        <button type="button" className={LINK} onClick={onAllCodes}>Show all codes</button>
      </>} />
    )
  }
  if (nothing) return nothing
  return (
    <EmptyBox sentence={<>
      You have not rated anything yet.{' '}
      <button type="button" className={LINK} onClick={() => onView('unrated')}>Rate what is waiting</button>
    </>} />
  )
}

/** D433: ratings kept on a code that cannot be rated now. A number without its scale cannot be read. */
function NotRatable({ codes, codebookHref }: { codes: NotRatableCodeCount[]; codebookHref: string }) {
  const total = codes.reduce((sum, c) => sum + c.ratings, 0)
  return (
    <p className="mt-3 text-xs text-mm-text-secondary">
      {total.toLocaleString()} more {total === 1 ? 'rating is' : 'ratings are'} kept but not listed here, because{' '}
      {total === 1 ? 'it' : 'they'} cannot be rated now:{' '}
      {codes.map((c, i) => (
        <span key={c.code_id}>
          {i > 0 && ', '}
          <span className="font-semibold text-mm-text">{c.code_name}</span> {whyNotRatable(c)} ({c.ratings.toLocaleString()})
        </span>
      ))}.{' '}
      <Link to={codebookHref} className={LINK}>Open the Codebook</Link>
    </p>
  )
}
