import { useRef, type Ref } from 'react'
import { X } from 'lucide-react'

import { Input } from '@/components/ui/input'
import SegmentedControl from '@/components/ui/segmented-control'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { RatingQueueCodeCount, RatingView } from '@/lib/api/coding'
import { viewCounts } from '@/lib/rating-tally'

export const RATING_PANEL_ID = 'ratings-panel'
export const RATING_TAB_PREFIX = 'ratings-view'

const ALL = 'all'
const VIEWS: { value: RatingView; name: string }[] = [
  { value: 'unrated', name: 'Unrated' }, { value: 'rated', name: 'Rated' }, { value: 'all', name: 'All' },
]
const ARROWS = new Set(['ArrowLeft', 'ArrowRight', 'Home', 'End'])

/**
 * The Ratings page's one row of controls: the view, the code, the search (#1949, D430).
 *
 * While another search is being answered the last numbers answer something else (`lib/rating-tally.ts`), so none
 * is shown or read out; the views keep the room theirs took.
 *
 * `onHandOver` says whether what the coder just did hands the keyboard to the scale (`RatingSweep`): a
 * code chosen, a view clicked, Enter in the search. Typing and arrowing through the views do not.
 */
export default function RatingControls({
  ref, view, onView, codeId, codeName, onCode, perCode, countsKnown, search, onSearch, onSearchNow, onHandOver, onScale,
}: {
  ref: Ref<HTMLDivElement>
  view: RatingView
  onView: (view: RatingView) => void
  codeId: number | null
  /** The chosen code's name where `perCode` has none: a code this coder has not used. */
  codeName: string | null
  onCode: (codeId: number | null) => void
  /** Every code of the coder's that can be rated. ⚠️ Its numbers only count while `countsKnown`. */
  perCode: RatingQueueCodeCount[]
  countsKnown: boolean
  search: string
  onSearch: (text: string) => void
  /** Enter: ask now, and go to the scale. */
  onSearchNow: () => void
  onHandOver: (hands: boolean) => void
  /** Whether the scale has the keyboard already. */
  onScale: () => boolean
}) {
  const counts = viewCounts(perCode, codeId)
  const all = viewCounts(perCode, null)
  const chosen = perCode.find(c => c.code_id === codeId)?.code_name ?? codeName ?? 'Another code'
  const searchRef = useRef<HTMLInputElement>(null)
  const arrowed = useRef(false)

  return (
    <div ref={ref} className="flex flex-wrap items-center gap-2">
      <div
        onKeyDownCapture={e => { arrowed.current = ARROWS.has(e.key) }}
        onPointerDownCapture={() => { arrowed.current = false }}
      >
        <SegmentedControl
          options={VIEWS.map(v => ({
            value: v.value,
            label: v.name,
            count: { text: counts[v.value].toLocaleString(), hidden: !countsKnown },
            panelId: RATING_PANEL_ID,
          }))}
          value={view}
          onChange={next => { onHandOver(!arrowed.current); onView(next) }}
          ariaLabel="Which to show"
          idPrefix={RATING_TAB_PREFIX}
          tabWidth="content"
        />
      </div>

      {/* Two codes to choose between, waiting or not (#1765) — or one chosen, which must be undoable
          even when nothing is left on it (#979). */}
      {(perCode.length > 1 || codeId !== null) && (
        <Select
          value={codeId === null ? ALL : String(codeId)}
          onOpenChange={open => { if (open) onHandOver(false) }}
          onValueChange={v => { onHandOver(true); onCode(v === ALL ? null : Number(v)) }}
        >
          <SelectTrigger aria-label="Code" className="h-8 w-auto max-w-52 gap-1.5 bg-mm-surface text-xs">
            {/* Its own children, or the trigger copies the item's count too (#1561). */}
            <span className="min-w-0 truncate"><SelectValue>{codeId === null ? 'All codes' : chosen}</SelectValue></span>
          </SelectTrigger>
          {/* ⚠️ A menu gives the keyboard back to its own button a moment after it closes. When the answer
              was at hand the scale has taken it by then, and keeps it (D133). */}
          <SelectContent onCloseAutoFocus={e => { if (onScale()) e.preventDefault() }}>
            <SelectItem value={ALL}>All codes <Count n={all[view]} known={countsKnown} /></SelectItem>
            {perCode.map(c => (
              <SelectItem key={c.code_id} value={String(c.code_id)}>
                {c.code_name} <Count n={viewCounts([c], null)[view]} known={countsKnown} />
              </SelectItem>
            ))}
            {codeId !== null && !perCode.some(c => c.code_id === codeId) && (
              <SelectItem value={String(codeId)}>{chosen}</SelectItem>
            )}
          </SelectContent>
        </Select>
      )}

      <div className="relative min-w-40 flex-1">
        <Input
          ref={searchRef}
          value={search}
          onFocus={() => onHandOver(false)}
          onChange={e => { onHandOver(false); onSearch(e.target.value) }}
          onKeyDown={e => {
            if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
            e.preventDefault()
            onHandOver(true)
            onSearchNow()
          }}
          placeholder="Search segments and answers…"
          aria-label="Search segments and answers"
          className="h-8 bg-mm-surface pr-8 text-xs"
        />
        {search !== '' && (
          <button
            type="button"
            aria-label="Clear search"
            className="absolute right-1 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded text-mm-text-muted hover:text-mm-text"
            onClick={() => { onSearch(''); searchRef.current?.focus() }}
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  )
}

const Count = ({ n, known }: { n: number; known: boolean }) =>
  known ? <span className="text-mm-text-muted">{n.toLocaleString()}</span> : null
