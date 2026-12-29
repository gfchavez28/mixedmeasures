import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, SkipForward } from 'lucide-react'

import MagnitudeStrip from '@/components/MagnitudeStrip'
import { EmptyBox, LINK, RATING_GROUND } from '@/components/ratings/NothingToRate'
import { entryNow, onLiveScale, type EntryNow, type LiveScales, type SavedRating, type SaveRating } from '@/components/ratings/rating-save'
import SecondLookNote from '@/components/ratings/SecondLookNote'
import { Button } from '@/components/ui/button'
import type { RatingQueueEntry } from '@/lib/api/coding'
import { describeMagnitude, scaleSignature } from '@/lib/magnitude'
import type { RatingFilter } from '@/lib/rating-choices'
import { entryKey } from '@/lib/rating-commit'
import type { RatingAnswer } from '@/lib/rating-tally'
import { clock } from '@/lib/rating-words'

/**
 * *Unrated*: what waits for a rating, one entry at a time (#35 variant B).
 *
 * ## 🔴 One entry at a time, not a list
 *
 * Ratings are only comparable when each is given against the instrument on screen, so the walk shows
 * ONE entry with its declared scale under it. It also sidesteps a work list's own defect: entries
 * LEAVE *unrated* as they are rated, so a list either reshuffles under the cursor or goes stale.
 *
 * ## 🔴 A batch is a snapshot (#1456), and a filter is a component (#1480)
 *
 * The walk is taken when an answer arrives, never read from the query's latest: a re-read has already
 * DROPPED what this pass rated, and an index into it landed as many entries on as had been rated.
 * `RatingSweep` keys this component on the whole filter — view, code, search — so another filter is
 * another walk and an answer that lands late finds nobody here.
 *
 * ## What it does not do
 *
 * - **No offset paging.** One batch is worked down, then asked for again.
 * - **No Ctrl+Z.** *Previous* goes back to an entry and shows what was recorded, so it can be changed.
 * - **No letter keys.** The strip claims every unmodified printable key (#870 a), and the arrows are
 *   its cursor. A rating and Esc move on; the pointer has buttons.
 */
export default function RatingWalk({
  answer, filter, scales, waiting, elsewhere, saved, saving, isSaving, save, keyboard, loadNext, loadingNext,
  onSeeRatings, nothing,
}: {
  /** This filter's first answer; the walk goes on from it by itself. */
  answer: RatingAnswer
  filter: RatingFilter
  scales: LiveScales
  /** How many wait under this filter now, and on the codes it leaves out. */
  waiting: number
  elsewhere: number
  saved: Record<string, SavedRating>
  saving: boolean
  /** The same, true from the key press on: `saving` reaches a handler only after a render (#1481 b). */
  isSaving: () => boolean
  save: SaveRating
  /** Whether the scale may take the keyboard as it appears. */
  keyboard: () => boolean
  /** Asks again, and answers with the new batch, or null when there is none to take. */
  loadNext: () => Promise<RatingAnswer | null>
  loadingNext: boolean
  onSeeRatings: () => void
  /** What to show when the coder has coded nothing with a scale; null when they have. */
  nothing: React.ReactNode
}) {
  const [batch, setBatch] = useState<{ asked: number; entries: RatingQueueEntry[] }>(answer)
  const [cursor, setCursor] = useState(0)
  /** An entry was rated or skipped here, so the end of the batch is the coder's own act. */
  const [acted, setActed] = useState(false)
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set())

  const current = useMemo(() => {
    const entry: RatingQueueEntry | undefined = batch.entries[cursor]
    return entry && onLiveScale(entry, scales)
  }, [batch, cursor, scales])
  const now = current ? entryNow(current, batch.asked, saved[entryKey(current)]) : undefined

  /** 🔴 #1481 — on FROM an entry, and only if the coder is still on it: *Previous* may have been pressed. */
  const advanceFrom = useCallback((from: number) => {
    setActed(true)
    setCursor(c => (c === from ? c + 1 : c))
  }, [])

  const commit = useCallback((value: number) => {
    if (!current || !now) return
    // The number already recorded, chosen again: nothing to write, unless it settles a second look.
    if (now.rated && now.rating === value && !now.secondLook) {
      if (!isSaving()) advanceFrom(cursor)
      return
    }
    save(current, value, now, () => advanceFrom(cursor))
  }, [current, now, save, isSaving, advanceFrom, cursor])

  /**
   * Esc and *Skip* write NOTHING. A `null` would clear a merged copy's other number as a side effect: a
   * decision the coder did not make by pressing skip. A rating recorded in this pass stays (#1481 a).
   */
  const skip = useCallback(() => {
    if (!current || isSaving()) return
    setSkipped(s => new Set(s).add(entryKey(current)))
    advanceFrom(cursor)
  }, [current, isSaving, advanceFrom, cursor])

  const nextBatch = useCallback(() => {
    void loadNext().then(next => {
      // The walk is replaced when the NEW batch lands, not when the button is pressed: the cursor reset
      // first put the old batch's first entry back on screen for the length of the request.
      if (!next) return
      setBatch(next)
      setCursor(0)
      setSkipped(new Set())
    })
  }, [loadNext])

  if (!current || !now) {
    return (
      <End waiting={waiting} elsewhere={elsewhere} filter={filter}
        onNext={nextBatch} busy={loadingNext} onSeeRatings={onSeeRatings} takeFocus={acted} nothing={nothing} />
    )
  }
  return (
    <Entry
      key={`${batch.asked}:${entryKey(current)}`}
      entry={current}
      now={now}
      skipped={skipped.has(entryKey(current))}
      position={cursor + 1}
      of={batch.entries.length}
      saving={saving}
      keyboard={keyboard}
      onCommit={commit}
      onSkip={skip}
      onBack={cursor > 0 ? () => setCursor(c => c - 1) : undefined}
    />
  )
}

/**
 * The end of a batch, or of what waits.
 *
 * 🔴 **It TAKES FOCUS when the coder's own act ended the batch** (a11y-name-sweep run 6): the strip
 * held focus and has gone. To *Load the next batch*, whose description is the sentence, or to the
 * sentence. ⚠️ Only when focus has been LOST and only after an act in this walk: a page that opens
 * here must not pull focus into itself, and a menu or a search that emptied the walk keeps its own.
 */
function End({
  waiting, elsewhere, filter, onNext, busy, onSeeRatings, takeFocus, nothing,
}: {
  waiting: number
  elsewhere: number
  filter: RatingFilter
  onNext: () => void
  busy: boolean
  onSeeRatings: () => void
  takeFocus: boolean
  nothing: React.ReactNode
}) {
  const sentenceId = useId()
  const sentenceRef = useRef<HTMLParagraphElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!takeFocus) return
    const active = document.activeElement
    if (active && active !== document.body) return
    ;(buttonRef.current ?? sentenceRef.current)?.focus()
  }, [takeFocus])

  if (waiting > 0) {
    return (
      <EmptyBox id={sentenceId} sentenceRef={sentenceRef} sentence={`That batch is done. ${waiting.toLocaleString()} still waiting.`}>
        <Button ref={buttonRef} className="mt-3" onClick={onNext} disabled={busy} aria-describedby={sentenceId}>
          {busy ? 'Loading…' : 'Load the next batch'}
        </Button>
      </EmptyBox>
    )
  }
  // Only the rest can be the end of everything: a code or a search says so of itself alone.
  if (filter.search) {
    return <EmptyBox sentenceRef={sentenceRef} sentence={`Nothing waiting matches “${filter.search}”.`} />
  }
  if (filter.codeId !== null) {
    return (
      <EmptyBox sentenceRef={sentenceRef} sentence={elsewhere > 0
        ? `Nothing left to rate for this code. ${elsewhere.toLocaleString()} still waiting on other codes.`
        : 'Nothing left to rate for this code.'} />
    )
  }
  if (nothing) return nothing
  return (
    <EmptyBox sentenceRef={sentenceRef} sentence={<>
      Everything you have coded with a rating scale is rated.{' '}
      <button type="button" onClick={onSeeRatings} className={LINK}>See your ratings</button>
    </>} />
  )
}

function Entry({
  entry, now, skipped, position, of, saving, keyboard, onCommit, onSkip, onBack,
}: {
  entry: RatingQueueEntry
  now: EntryNow
  skipped: boolean
  position: number
  of: number
  saving: boolean
  keyboard: () => boolean
  onCommit: (value: number) => void
  onSkip: () => void
  onBack?: () => void
}) {
  const wordsId = useId()
  return (
    <section
      // `SELECTED_CARD`'s ring, on the opaque ground the sticking scale needs.
      className={`rounded-lg px-4 pt-4 pb-2 [@media(max-height:480px)]:px-3 [@media(max-height:480px)]:pt-2 [@media(max-height:480px)]:pb-1 ring-1 ring-[hsl(var(--mm-blue)/0.6)] ${RATING_GROUND}`}
      aria-labelledby="rating-entry-source"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 mb-2 [@media(max-height:480px)]:mb-1">
        <h2 id="rating-entry-source" className="text-sm font-medium text-mm-text min-w-0 [overflow-wrap:anywhere]">
          {entry.source_label}
          {entry.record_identifier && (
            <span className="text-mm-text-secondary font-normal"> · {entry.record_identifier}</span>
          )}
          {entry.start_time != null && (
            <span className="text-mm-text-secondary font-normal font-mono">
              {' · '}{clock(entry.start_time)}
              {entry.end_time != null ? `–${clock(entry.end_time)}` : ''}
            </span>
          )}
        </h2>
        <p className="text-[11px] text-mm-text-muted shrink-0">
          {position} of {of} in this batch
        </p>
      </div>

      {/* A clip's `text` is a LABEL and is routinely empty, so the time range in the heading is its
          identity, not this. All the words (#2116): the coder judges what is on screen. The scale is
          described by them (#2270): it takes the keyboard, and said only which code it was for. */}
      <blockquote id={wordsId} className="text-sm text-mm-text whitespace-pre-wrap [overflow-wrap:anywhere] border-l-2 border-mm-surface-border pl-3 mb-1">
        {entry.text || <span className="text-mm-text-muted italic">No text on this clip.</span>}
      </blockquote>

      {entry.n_targets > 1 && (
        // A coded group is rated as ONE unit because it is coded as one.
        <p className="text-[11px] text-mm-text-secondary">This rating covers {entry.n_targets} grouped segments.</p>
      )}
      {now.secondLook && <SecondLookNote entry={entry} />}

      {/* 🔴 #2116 — the scale stays at the foot of the window while a long entry scrolls behind it, so its
          beginning and the scale are on screen together. The strip takes focus as it mounts, and the
          browser scrolls to what takes focus: below a long entry that hid the words to be judged. The
          ground is opaque because the words pass under it. */}
      <div className={`sticky bottom-0 -mx-1 mt-1 rounded-b-lg px-1 pt-1.5 pb-0.5 [@media(max-height:480px)]:mt-0 [@media(max-height:480px)]:pt-1 ${RATING_GROUND}`}>
        <MagnitudeStrip
          // On the TARGET (#870 c): the strip's cursor and focus are set once a mount.
          key={entryKey(entry) + scaleSignature(entry.scale)}
          codeName={entry.code_name}
          scale={entry.scale}
          value={now.rating}
          passageElementId={wordsId}
          onCommit={onCommit}
          onSkip={onSkip}
          autoFocus={keyboard}
          // 🔴 No cursor until one is chosen. With one parked mid-scale, Enter would stamp the midpoint
          // over a long queue: the default-stamping mistake, arriving by keystroke.
          preselectMidpoint={false}
        />
        <div className="mt-1 flex items-center justify-between gap-2">
          {/* 🔴 Each name BEGINS with the word on the button (WCAG 2.5.3; name-sweep run 6). */}
          <Button variant="ghost" size="sm" onClick={onBack} disabled={!onBack} aria-label="Previous: go back one">
            <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" /> Previous
          </Button>
          <p className="text-[11px] text-mm-text-secondary" aria-live="polite">
            {saving ? 'Saving…'
              : now.saved && now.rated ? `Recorded ${describeMagnitude(now.rating, entry.scale)}.`
              : skipped ? 'Left unrated.'
              : ''}
          </p>
          <Button variant="ghost" size="sm" onClick={onSkip}
            aria-label={now.rated ? 'Skip: keep the rating and go on' : 'Skip: leave unrated and go on'}>
            <SkipForward className="w-3.5 h-3.5" aria-hidden="true" /> Skip
            <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
          </Button>
        </div>
      </div>
    </section>
  )
}
