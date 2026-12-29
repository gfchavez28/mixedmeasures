import { useId, useState, type ReactNode } from 'react'
import { Check, ChevronDown, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { LoadState } from '@/components/LoadStatus'
import { useCodingMarks } from '@/hooks/useCodingMarks'
import type { CodingMark, CodingMarkSourceType } from '@/lib/api'
import {
  MARK_HINT, buttonSummary, countSentence, finishedQuestion, markDate, markState, markedSentence,
  showUncodedLabel, toCheckLabel, toCheckReason,
  type CodedCount, type MarkState,
} from '@/lib/fully-coded'
import { plural } from '@/lib/format'
import { cn } from '@/lib/utils'

const LOOK: Record<MarkState, string> = {
  unmarked: '',
  marked: 'border-mm-green/60 bg-mm-green/10 text-mm-green-text hover:bg-mm-green/20 hover:text-mm-green-text font-semibold',
  check: 'border-amber-300 dark:border-amber-700 bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300 hover:bg-amber-200/70 hover:text-amber-800 dark:hover:bg-amber-900/60 dark:hover:text-amber-300 font-semibold',
}
const BUSY = 'aria-busy:cursor-wait aria-busy:opacity-50'
/** A link in a sentence is told from it by more than colour (#2015). */
const LINK = 'text-mm-blue-text underline underline-offset-2 hover:no-underline rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mm-blue'
/** More than this and the panel says how many more, rather than scroll a codebook. */
const CODES_SHOWN = 6

export interface FullyCodedSource {
  id: number
  /** Shown only when there are several (Text Coding's questions). */
  name?: string
  /** This source's own count; null when it is not known. */
  count: CodedCount | null
}

/**
 * "How much of this is coded, and have you finished?" — the coding pages' progress display,
 * as a button whose panel holds the "fully coded" mark (#1629, mockup 1 B).
 *
 * One component for the conversation, document and Text Coding pages; an observation keeps
 * its plain gauge, since its clips link to no participant.
 *
 * ⚠️ **Mount it keyed by the source** on a page whose route is not: an open panel belongs to
 * the source it was opened on.
 */
export default function FullyCodedButton({
  projectId, type, sources, count, countNoun = '', bar, title, codes, onShowUncoded,
}: {
  projectId: number
  type: CodingMarkSourceType
  sources: readonly FullyCodedSource[]
  /** The toolbar's count: the one source's, or the questions' together. Null when unknown. */
  count: CodedCount | null
  /** "texts " — where another gauge beside this one counts something else. */
  countNoun?: string
  /** The page's own drawing of the count. Decorative: the words carry it. */
  bar: ReactNode
  /** The page's hover words about what the count leaves out. */
  title?: string
  /** The page's list of codes in use (`useCodingMarks`). */
  codes: Parameters<typeof useCodingMarks>[3]
  /** The page's own jump to uncoded, or null where there is no list on screen to jump in. */
  onShowUncoded: (() => void) | null
}) {
  const [open, setOpen] = useState(false)
  const headingId = useId()
  /** What a mark does stands after the button that makes one, so it is that button's description (#2268 a). */
  const hintId = useId()
  const marks = useCodingMarks(projectId, type, sources.map(s => s.id), codes)
  const known = marks.load.status === 'ready'
  const { state, label } = buttonSummary(known ? sources.map(s => marks.markOf(s.id)) : [])

  if (sources.length === 0) return null
  const only = sources.length === 1 ? sources[0] : null
  const Icon = state === 'marked' ? Check : state === 'check' ? TriangleAlert : null

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className={cn('h-8 gap-2 whitespace-nowrap text-xs', LOOK[state])} title={title}>
          {Icon ? <Icon className="w-3.5 h-3.5" aria-hidden /> : <span aria-hidden className="contents">{bar}</span>}
          {label ?? (count
            ? <span className="font-mono tabular-nums">{count.coded}/{count.total} {countNoun}coded</span>
            : 'Fully coded?')}
          {/* The gauge's words, whose coding included (#503), whatever the button shows. */}
          {count && <span className="sr-only">, {countSentence(type, count)}</span>}
          <ChevronDown className="w-3.5 h-3.5 opacity-70" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        collisionPadding={8}
        aria-labelledby={headingId}
        // 🔴 The pages' one-key shortcuts listen on `window`, and a digit CODES the selected
        // passage: "1" pressed here wrote a coding to the turn behind the panel (driven
        // 2026-12-15). Since #2016 every popover keeps a bare key in itself, in the wrapper
        // (`lib/keyboard-scope.ts::keepKeyInOverlay`); this panel's test still presses it.
        // `relative`: a scroller holding `sr-only` words must be their containing block (#1995).
        className="relative w-80 max-w-[calc(100vw-1rem)] max-h-[var(--radix-popover-content-available-height)] overflow-y-auto text-sm"
      >
        {!known ? (
          <>
            <h2 id={headingId} className="font-semibold">{finishedQuestion(type, sources.length)}</h2>
            <LoadState load={marks.load} size="panel" loadingLabel="Loading your marks…" failedTitle="Your marks could not be loaded." />
          </>
        ) : only ? (
          <OneSource
            type={type} source={only} mark={marks.markOf(only.id)} headingId={headingId} hintId={hintId}
            busy={marks.busyId !== null}
            onPress={marked => marks.press(only.id, marked, () => setOpen(false))}
            onShowUncoded={onShowUncoded && (() => { setOpen(false); onShowUncoded() })}
          />
        ) : (
          <>
            <h2 id={headingId} className="font-semibold">{finishedQuestion(type, sources.length)}</h2>
            <ul className="mt-2 divide-y divide-mm-border-subtle">
              {sources.map(s => (
                <QuestionRow
                  key={s.id} source={s} mark={marks.markOf(s.id)} hintId={hintId}
                  busy={marks.busyId !== null}
                  onPress={marked => marks.press(s.id, marked)}
                />
              ))}
            </ul>
            <p id={hintId} className="mt-3 text-xs text-mm-text-muted">{MARK_HINT}</p>
          </>
        )}
      </PopoverContent>
    </Popover>
  )
}

/** A press that is out: focusable, announced busy, and refused until it lands (#965's shape —
 * a native `disabled` would drop the keyboard user's focus for the length of the request). */
function PressButton({ busy, onPress, ...props }: {
  busy: boolean
  onPress: () => void
} & Omit<React.ComponentProps<typeof Button>, 'onClick'>) {
  return (
    <Button
      size="sm" {...props} className={cn(BUSY, props.className)}
      aria-disabled={busy || undefined} aria-busy={busy || undefined}
      onClick={() => { if (!busy) onPress() }}
    />
  )
}

/** The mockup's three panels. A press closes the panel, so focus returns to the button, whose
 * words are what changed. */
function OneSource({ type, source, mark, headingId, hintId, busy, onPress, onShowUncoded }: {
  type: CodingMarkSourceType
  source: FullyCodedSource
  mark: CodingMark | undefined
  headingId: string
  hintId: string
  busy: boolean
  onPress: (marked: boolean) => void
  onShowUncoded: (() => void) | null
}) {
  const state = markState(mark)
  const uncoded = source.count && showUncodedLabel(type, source.count)
  const progress = source.count && (
    <>
      {countSentence(type, source.count)}.
      {uncoded && onShowUncoded && <>{' '}<button type="button" className={LINK} onClick={onShowUncoded}>{uncoded}</button></>}
    </>
  )
  return (
    <div className="space-y-2.5">
      <h2 id={headingId} className="font-semibold">
        {state === 'unmarked' ? finishedQuestion(type, 1) : state === 'marked' ? 'Fully coded' : toCheckLabel(mark!)}
      </h2>
      {state === 'check' && mark!.codes_to_check.length > 0 && (
        <ul className="space-y-1">
          {mark!.codes_to_check.slice(0, CODES_SHOWN).map(c => (
            <li key={c.id} className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full flex-none" style={{ background: c.color ?? 'hsl(var(--mm-border-medium))' }} aria-hidden />
              <span className="truncate" title={c.name}>{c.name}</span>
            </li>
          ))}
          {mark!.codes_to_check.length > CODES_SHOWN && (
            <li className="text-mm-text-muted">and {mark!.codes_to_check.length - CODES_SHOWN} more</li>
          )}
        </ul>
      )}
      {state === 'check' && <p className="text-mm-text-secondary">{toCheckReason(mark!)}</p>}
      {/* The count stays in every panel: once marked, the button no longer shows it. */}
      <p className="text-mm-text-secondary">
        {state === 'marked' && <>{markedSentence(mark!)} </>}
        {progress}
      </p>
      {state === 'marked' ? (
        <button
          type="button" className={cn(LINK, BUSY)} aria-disabled={busy || undefined} aria-busy={busy || undefined}
          onClick={() => { if (!busy) onPress(false) }}
        >
          Remove the mark
        </button>
      ) : (
        <PressButton busy={busy} onPress={() => onPress(true)} aria-describedby={state === 'unmarked' ? hintId : undefined} className="w-full gap-1.5 bg-mm-green-fill text-mm-on-fill hover:bg-mm-green-fill/90">
          <Check className="w-3.5 h-3.5" aria-hidden />
          {state === 'check' ? 'Checked: mark again' : 'Mark as fully coded'}
        </PressButton>
      )}
      {state === 'unmarked' && <p id={hintId} className="text-xs text-mm-text-muted">{MARK_HINT}</p>}
    </div>
  )
}

/** One question of several. The panel stays open — there are others — and each button stays
 * mounted through its own press, so the keyboard keeps its place. */
function QuestionRow({ source, mark, hintId, busy, onPress }: {
  source: FullyCodedSource
  mark: CodingMark | undefined
  hintId: string
  busy: boolean
  onPress: (marked: boolean) => void
}) {
  const state = markState(mark)
  const name = source.name ?? 'this question'
  // Each button names its question: N buttons called "Mark" cannot be told apart (#891).
  const [visible, spoken] = state === 'marked' ? ['Remove', `the mark from “${name}”`]
    : state === 'check' ? ['Mark again', `“${name}”, now checked`] : ['Mark', `“${name}” as fully coded`]
  return (
    <li className="py-2 flex items-center gap-3">
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium" title={name}>{name}</p>
        <p className={cn('text-xs', state === 'check' ? 'text-amber-700 dark:text-amber-300' : 'text-mm-text-muted')}>
          {state === 'marked' ? `Fully coded, marked ${markDate(mark!.marked_at)}`
            : state === 'check' ? toCheckLabel(mark!)
            : source.count ? `${source.count.coded} of ${source.count.total} ${plural(source.count.total, 'answer', 'answers')} coded` : 'Not marked'}
        </p>
      </div>
      <PressButton busy={busy} variant="outline" className="h-7 text-xs" onPress={() => onPress(state !== 'marked')}
        aria-describedby={state === 'marked' ? undefined : hintId}>
        {/* The space is its own node: one at a span's edge is dropped from a name (#1130). */}
        {visible}{' '}<span className="sr-only">{spoken}</span>
      </PressButton>
    </li>
  )
}
