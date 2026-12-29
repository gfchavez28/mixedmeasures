import { useId, type ReactNode } from 'react'
import { Link } from 'react-router'

import MagnitudeStrip from '@/components/MagnitudeStrip'
import { LINK, RATING_GROUND } from '@/components/ratings/NothingToRate'
import type { EntryNow } from '@/components/ratings/rating-save'
import { Button } from '@/components/ui/button'
import type { RatingQueueEntry } from '@/lib/api/coding'
import { anchorLabelFor, formatMagnitude, normalizedPosition, scaleRange, scaleSignature } from '@/lib/magnitude'
import { entryKey } from '@/lib/rating-commit'
import SecondLookNote from '@/components/ratings/SecondLookNote'
import { clock, closedWords, ratingsInWords, ratingsOf, sourceLink } from '@/lib/rating-words'
import { FOCUS_RING } from '@/lib/selection'

/**
 * One entry of *Rated* or *All* (#1949, D429). Closed it is one button; open, the same scale as the
 * walk's stands under all its words, and a number chosen closes it where it is.
 */
export default function RatingRow({
  entry, now, search, open, saving, projectId, onOpen, onClose, onCommit, onClear,
}: {
  entry: RatingQueueEntry
  now: EntryNow
  search: string
  open: boolean
  saving: boolean
  projectId: number
  onOpen: () => void
  onClose: () => void
  onCommit: (value: number) => void
  onClear: () => void
}) {
  const key = entryKey(entry)
  const wordsId = useId()
  const facts = (
    <>
      <span className="font-semibold text-mm-text">{entry.code_name}</span>
      {entry.start_time != null && <> · <span className="font-mono">{clock(entry.start_time)}</span></>}
      {entry.record_identifier && <> · {entry.record_identifier}</>}
      {entry.n_targets > 1 && <> · {entry.n_targets} grouped segments, one rating</>}
    </>
  )

  if (!open) {
    return (
      <li className="border-t border-mm-border-subtle first:border-t-0">
        <button
          type="button"
          data-entry={key}
          onClick={onOpen}
          className={`flex w-full items-start gap-4 px-3.5 py-2 text-left hover:bg-mm-surface-hover rounded-md ${FOCUS_RING}`}
        >
          <span className="min-w-0 flex-1">
            <span className="line-clamp-3 whitespace-pre-wrap [overflow-wrap:anywhere] text-sm text-mm-text">
              {closedWords(entry.text, search) || <NoWords />}
            </span>{' '}
            <span className="mt-0.5 block text-xs text-mm-text-secondary">{facts}</span>{' '}
            {now.secondLook && <SecondLookNote entry={entry} />}
          </span>{' '}
          <Rating entry={entry} now={now} />
        </button>
      </li>
    )
  }

  const link = sourceLink(projectId, entry)
  const held = ratingsOf(entry)
  return (
    <li data-open className={`border-t border-mm-border-subtle first:border-t-0 first:rounded-t-lg last:rounded-b-lg px-3.5 pt-2.5 pb-1.5 ${RATING_GROUND}`}>
      <p id={wordsId} className="whitespace-pre-wrap [overflow-wrap:anywhere] text-sm text-mm-text">{entry.text || <NoWords />}</p>
      <p className="mt-0.5 text-xs text-mm-text-secondary">
        {facts}
        {link && <> · <Link to={link.to} className={LINK}>{link.label}</Link></>}
      </p>
      {now.secondLook && <SecondLookNote entry={entry} />}
      {/* The scale and a long entry's words are on screen together: `RatingWalk`'s, for its reason. */}
      <div className={`sticky bottom-0 rounded-b-lg pt-1.5 pb-0.5 ${RATING_GROUND}`}>
        <MagnitudeStrip
          key={entryKey(entry) + scaleSignature(entry.scale)}
          codeName={entry.code_name}
          scale={entry.scale}
          value={now.rating}
          passageElementId={wordsId}
          escKeeps={now.secondLook && held.length > 1 ? ratingsInWords(held) : undefined}
          onCommit={onCommit}
          onSkip={onClose}
          preselectMidpoint={false}
        />
        <div className="mt-1 flex items-center justify-between gap-2">
          {now.rated
            ? <Button variant="ghost" size="sm" onClick={onClear}>Clear this rating</Button>
            : <span />}
          <p className="text-[11px] text-mm-text-secondary" aria-live="polite">{saving ? 'Saving…' : ''}</p>
          <Button variant="ghost" size="sm" onClick={onClose}>Close</Button>
        </div>
      </div>
    </li>
  )
}

const NoWords = () => <span className="italic text-mm-text-muted">No text on this clip.</span>

/** What it is rated, what that means on its scale, and what it was before this visit changed it. */
function Rating({ entry, now }: { entry: RatingQueueEntry; now: EntryNow }) {
  const listed = ratingsOf(entry)
  const held = now.saved ? (now.saved.value === null ? [] : [now.saved.value]) : listed
  const changed = now.saved !== undefined && (held.length !== listed.length || held.some((n, i) => n !== listed[i]))
  const one = held.length === 1 ? held[0] : null
  const anchor = one === null ? null : anchorLabelFor(one, entry.scale)
  let said: ReactNode
  if (one !== null) {
    // A number is a reading on a scale: its label says where it stands, and without one its range does.
    said = <><Number n={one} /> {anchor ?? `on ${scaleRange(entry.scale)}`}</>
  } else if (held.length > 1) {
    said = held.map((n, i) => <span key={n}>{i > 0 && (i === held.length - 1 ? ' and ' : ', ')}<Number n={n} /></span>)
  } else {
    said = 'not rated'
  }
  return (
    <span className="w-40 shrink-0 text-right text-xs text-mm-text [@media(max-width:700px)]:w-28">
      <span className="[overflow-wrap:anywhere]">{said}</span>
      {changed && (
        <span className="text-mm-text-muted"> · was {listed.length === 0 ? 'not rated' : ratingsInWords(listed)}</span>
      )}
      {held.length < 2 && (
        // Decorative: a bar announces nothing, and the words beside it carry the fact (§10).
        <span aria-hidden="true" className={`ml-auto mt-1 block w-28 ${one === null
          ? 'border-t-2 border-dashed border-mm-border-medium'
          : 'h-1 overflow-hidden rounded-full bg-mm-border-subtle'}`}>
          {one !== null && (
            <span className="block h-full rounded-full bg-mm-blue"
              style={{ width: `${Math.max(3, normalizedPosition(one, entry.scale) * 100)}%` }} />
          )}
        </span>
      )}
    </span>
  )
}

const Number = ({ n }: { n: number }) => <span className="text-sm font-semibold">{formatMagnitude(n)}</span>
