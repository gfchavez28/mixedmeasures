import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import type { CodeVariableSource, CodingMark, CodingMarkSourceType } from '@/lib/api'
import { sourceKey, tickState, type Draft, type SourceKey } from '@/lib/code-variables'
import { countLabel } from '@/lib/format'
import { countSentence, toCheckLabel, type CodedCount } from '@/lib/fully-coded'
import { cn } from '@/lib/utils'

const GROUPS: { type: CodingMarkSourceType; heading: string; all: string }[] = [
  { type: 'conversation', heading: 'Conversations', all: 'conversations' },
  { type: 'document', heading: 'Documents', all: 'documents' },
  { type: 'dataset_column', heading: 'Open-text questions', all: 'questions' },
]

/** Past this a box finds a source; past the second the list says how many it is not showing
 *  (`lib/participant-search.ts`'s rule for a list with no natural size). */
const SEARCH_FROM = 12
const ROWS_SHOWN = 200

/**
 * *What have you finished coding?* — every source that holds a person's material, with the
 * viewer's own "fully coded" tick on each (ROADMAP row 62, mockup 2 A).
 *
 * One component for the setup window and the Codebook's *Compare scores by this
 * code*: two lists would disagree about what "finished" means. It owns no state but its search
 * and writes nothing — a tick is the caller's draft until the caller saves it.
 *
 * ⚠️ **A question has two answers, not one.** Ticked: you have finished it. *Left out*: it is
 * nobody's material, so it blanks no one and its coding is not read (D406). One box could not
 * say both, and a question nobody means to code would blank everyone for ever.
 */
export default function FinishedSourcesList({
  sources, marks, others, counts, draft, waiting, ownMarkFinishes, readOnly = false, onTick, onCount,
}: {
  sources: readonly CodeVariableSource[]
  /** The viewer's own marks. */
  marks: ReadonlyMap<SourceKey, CodingMark>
  /** How many OTHER coders marked each — empty unless the viewer may know of them. */
  others: ReadonlyMap<SourceKey, number>
  /** How much of each has a code, where that is known. */
  counts: ReadonlyMap<SourceKey, CodedCount>
  draft: Draft
  /** What is keeping somebody blank now: the server's answer, or null where it gave none (no
   *  code chosen, or a blind viewer). */
  waiting: ReadonlySet<SourceKey> | null
  /** While colleagues' work is hidden: whether the viewer's own older mark still finishes a source
   *  (`lib/code-variables.ts::ownMarkFinishes`). Null when they are shown, and the server's answer decides. */
  ownMarkFinishes: ((source: CodeVariableSource) => boolean) | null
  /** The viewer's ticks decide nothing: another coder's coding was chosen. */
  readOnly?: boolean
  onTick: (sources: readonly CodeVariableSource[], ticked: boolean) => void
  onCount: (questionId: number, counted: boolean) => void
}) {
  const [search, setSearch] = useState('')
  const searchId = useId()
  const words = search.trim().toLowerCase()
  const found = words
    ? sources.filter(s => `${s.name} ${s.dataset_name ?? ''}`.toLowerCase().includes(words))
    : sources
  const counted = (s: CodeVariableSource) =>
    s.source_type !== 'dataset_column' || draft.questions.has(s.source_id)
  const holds = (s: CodeVariableSource) => waiting?.has(sourceKey(s)) ?? false
  /** For the codes chosen here. A mark older than a code nobody chose still finishes its people,
   *  and the heading must not say "0 of 12" beside "24 of 30 filled in" (found in the app). */
  const finished = (s: CodeVariableSource) => {
    const tick = tickState(s, draft, marks)
    const older = tick === 'indeterminate' && (waiting !== null || (ownMarkFinishes?.(s) ?? false))
    return tick === true || (((others.get(sourceKey(s)) ?? 0) > 0 || older) && !holds(s))
  }

  if (sources.length === 0) {
    return (
      <p className="text-sm text-mm-text-secondary">
        Nothing here belongs to a participant yet. Link a conversation’s speakers, a document or a
        dataset’s records to participants first.
      </p>
    )
  }
  return (
    <div className="space-y-3">
      {sources.length > SEARCH_FROM && (
        <>
          <label htmlFor={searchId} className="sr-only">Search sources</label>
          <Input
            id={searchId} type="search" value={search} onChange={e => setSearch(e.target.value)}
            placeholder="Search sources…" className="h-8 text-sm"
          />
        </>
      )}
      {words !== '' && found.length === 0 && (
        <p className="text-sm text-mm-text-secondary">No sources match “{search.trim()}”.</p>
      )}
      {GROUPS.map(({ type, heading, all }) => {
        const inGroup = found.filter(s => s.source_type === type)
        if (inGroup.length === 0) return null
        const counting = inGroup.filter(counted)
        const open = counting.filter(s => tickState(s, draft, marks) !== true)
        return (
          <section key={type} aria-label={heading}>
            <div className="flex items-baseline gap-2 pb-1">
              <h4 className="text-xs font-semibold text-mm-text-secondary min-w-0 flex-1">
                {heading}
                {!readOnly && counting.length > 0 && ` · ${counting.filter(finished).length} of ${counting.length} finished`}
              </h4>
              {!readOnly && counting.length > 1 && (
                <button
                  type="button" aria-disabled={open.length === 0 || undefined}
                  onClick={() => { if (open.length > 0) onTick(open, true) }}
                  className="text-xs text-mm-blue-text underline underline-offset-2 hover:no-underline rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-mm-blue aria-disabled:opacity-50 aria-disabled:cursor-not-allowed"
                >
                  {/* The space is its own node: one at a span's edge is dropped from a name (#1130). */}
                  Tick all{' '}<span className="sr-only">{all}</span>
                </button>
              )}
            </div>
            <ul className="space-y-0.5">
              {inGroup.slice(0, ROWS_SHOWN).map(s => (
                <Row
                  key={sourceKey(s)} source={s} mark={marks.get(sourceKey(s))}
                  ticked={tickState(s, draft, marks)} touched={draft.ticks.has(sourceKey(s))}
                  others={others.get(sourceKey(s)) ?? 0} count={counts.get(sourceKey(s))}
                  counted={counted(s)} waiting={holds(s)} readOnly={readOnly}
                  onTick={ticked => onTick([s], ticked)}
                  onCount={type === 'dataset_column' ? c => onCount(s.source_id, c) : null}
                />
              ))}
            </ul>
            {inGroup.length > ROWS_SHOWN && (
              <p className="pt-1 text-xs text-mm-text-secondary">
                Showing {ROWS_SHOWN} of {inGroup.length}. Search to find the rest; <em>Tick all</em> ticks every one.
              </p>
            )}
          </section>
        )
      })}
    </div>
  )
}

function Row({
  source, mark, ticked, touched, others, count, counted, waiting, readOnly, onTick, onCount,
}: {
  source: CodeVariableSource
  mark: CodingMark | undefined
  ticked: boolean | 'indeterminate'
  touched: boolean
  others: number
  count: CodedCount | undefined
  counted: boolean
  waiting: boolean
  readOnly: boolean
  onTick: (ticked: boolean) => void
  onCount: ((counted: boolean) => void) | null
}) {
  const id = useId()
  const notes = !counted
    ? [source.has_coding === false ? 'left out: no coding yet' : 'left out: coding on it is not read']
    : [
        // Read only, the viewer's own mark decides nothing, so it has nothing to check either.
        !readOnly && ticked === 'indeterminate' && mark && !touched && toCheckLabel(mark),
        // A colleague's mark may be older than a code chosen here, and then finishes nobody.
        ticked !== true && others > 0
          && `finished by ${others === 1 ? 'another coder' : `${others} other coders`}${waiting ? ', but not for every chosen code' : ''}`,
        readOnly && waiting && 'not finished',
        source.has_coding === false && 'no coding yet',
      ].filter(Boolean)
  return (
    <li className={cn(
      'flex items-start gap-2.5 rounded px-1 py-1 text-sm',
      counted && waiting && 'bg-amber-100/60 dark:bg-amber-900/25',
    )}>
      {/* Left out, a question has nothing to finish; the space keeps the names in one line. */}
      {counted && !readOnly
        ? <Checkbox id={id} checked={ticked} onCheckedChange={v => onTick(v === true)}
            aria-describedby={`${id}-more`} className="mt-0.5" />
        : <span className="w-4 flex-none" aria-hidden />}
      <div className="min-w-0 flex-1">
        <label htmlFor={counted && !readOnly ? id : undefined}
          className={cn('block break-words', !counted && 'text-mm-text-secondary')}>
          {source.name}
        </label>
        <p id={`${id}-more`} className="text-xs text-mm-text-secondary">
          {[
            source.dataset_name,
            countLabel(source.participants, 'person', 'people'),
            ...notes,
          ].filter(Boolean).join(' · ')}
          {count && <span className="sr-only">. {countSentence(source.source_type, count)}</span>}
        </p>
      </div>
      {count && counted && (
        <span aria-hidden className="flex-none pt-0.5 font-mono text-xs tabular-nums text-mm-text-secondary">
          {count.coded}/{count.total}
        </span>
      )}
      {onCount && (
        // One button that stays mounted as its words change, so the keyboard keeps its place.
        <Button type="button" variant="ghost" size="sm" className="h-6 flex-none px-2 text-xs"
          onClick={() => onCount(!counted)}>
          {counted ? 'Leave out' : 'Include'}{' '}<span className="sr-only">“{source.name}”</span>
        </Button>
      )}
    </li>
  )
}
