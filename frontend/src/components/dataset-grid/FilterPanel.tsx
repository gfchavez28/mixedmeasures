/**
 * The Data grid's filters, one section to a column and one section open at a time (#1627, D439, D443).
 *
 * What a filter offers, and how many records hold each choice, is the server's to say
 * (`record_list.filter_offer`): a count here is the number of records that choice shows by itself in the
 * whole dataset. The choices themselves are in the address (`lib/record-view.ts`), so a section is asked
 * for again each time it is opened and keeps nothing.
 *
 * 🔴 **A choice in use is always drawn, offered or not:** an answer past the first 200, one that no record
 * holds any more, a range on a number that now has few answers. Otherwise the grid would be narrowed by
 * something nobody can see or take off.
 */
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight, Plus } from 'lucide-react'
import { LoadState } from '@/components/LoadStatus'
import { PAUSE_MS, usePausedText } from '@/components/dataset-grid/usePausedText'
import { Checkbox } from '@/components/ui/checkbox'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { useListLoad } from '@/hooks/useListLoad'
import { datasetsApi, retryUnanswered, type DatasetColumn, type DatasetFilterOffer } from '@/lib/api'
import { columnDisplayLabel } from '@/lib/dataset-column-label'
import { countLabel } from '@/lib/format'
import { isPlainNumber, type FilterOf, type RecordFilter } from '@/lib/record-view'

const LINK = 'rounded text-xs text-mm-blue-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
/** A list no longer than this is read at a glance: it has no box to search it, and does not scroll by itself. */
const SEARCHED_ABOVE = 12

const choiceOf = (choices: string[], kind: string) =>
  choices.find(choice => choice.startsWith(`${kind}.`))?.slice(kind.length + 1) ?? ''

/** A filter in a few words, for a section that is closed. */
function inWords(choices: string[]): string {
  const from = choiceOf(choices, 'from'), to = choiceOf(choices, 'to'), words = choiceOf(choices, 'has')
  return [
    ...(from && to ? [`${from} to ${to}`] : from ? [`from ${from}`] : to ? [`up to ${to}`] : []),
    ...(words ? [`“${words}”`] : []),
    ...choices.filter(choice => choice.startsWith('is.')).map(choice => choice.slice(3)),
    ...choices.flatMap(choice => FIXED[choice] ?? []),
  ].join(', ')
}

/** The choices that are no answer of the variable's own, as they are drawn. */
const FIXED: Record<string, string> = {
  linked: 'Linked', unlinked: 'Not linked', nan: 'Not a number', blank: 'Blank',
}

interface Tick {
  choice: string
  text: string
  /** How many records hold it; undefined where the answers listed are not all of them. */
  count: number | undefined
  /** An answer that counts as missing. */
  missing?: boolean
}

/**
 * The ticks of one section: ONE Tab stop, and the arrows, Home and End move among them (200 answers would
 * otherwise stand between the keyboard and the rest of the panel).
 */
function Ticks({ name, answers, others, chosen, busy, onToggle, note }: {
  name: string
  /** Many of them scroll in their own box, so that `others` stay in reach below it. */
  answers: Tick[]
  others: Tick[]
  chosen: ReadonlySet<string>
  busy: boolean
  onToggle: (choice: string) => void
  /** Said between the two: that the list is cut. */
  note: string | null
}) {
  const id = useId()
  const [stop, setStop] = useState(0)
  const all = [...answers, ...others]
  const at = Math.min(stop, all.length - 1)
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[e.key]
    if (next === undefined) return
    e.preventDefault()
    // None before the first or after the last: there the keyboard stays.
    e.currentTarget.querySelectorAll<HTMLElement>('[role="checkbox"]')[next]?.focus()
  }
  const row = ({ choice, text, count, missing }: Tick, index: number) => (
    <div key={choice} className="flex min-h-6 items-center gap-2 text-xs">
      <Checkbox
        id={`${id}-${index}`}
        checked={chosen.has(choice)}
        onCheckedChange={() => onToggle(choice)}
        tabIndex={index === at ? 0 : -1}
        onFocus={() => setStop(index)}
        aria-label={`${text}${missing ? ', counts as missing' : ''}${count === undefined ? '' : `, ${countLabel(count, 'record', 'records')}`}`}
      />
      {/* `whitespace-pre`: two spaces inside an answer are another spelling, and must look it. */}
      <label
        htmlFor={`${id}-${index}`}
        title={text}
        className={`min-w-0 flex-1 cursor-pointer overflow-hidden text-ellipsis whitespace-pre ${choice in FIXED ? 'italic' : ''}`}
      >
        {text}
      </label>
      {missing && <span aria-hidden="true" className="shrink-0 text-[11px] text-mm-text-muted">missing</span>}
      <span aria-hidden="true" className="shrink-0 font-mono tabular-nums text-mm-text-muted">{count?.toLocaleString()}</span>
    </div>
  )
  return (
    <div
      role="group"
      aria-label={name}
      aria-busy={busy || undefined}
      onKeyDown={onKeyDown}
      className={busy ? 'opacity-60' : undefined}
    >
      {/* A short list is part of the panel, which scrolls by itself in a low window. */}
      {answers.length > 0 && (
        <div className={`pl-0.5 pr-1 ${answers.length > SEARCHED_ABOVE ? 'max-h-56 overflow-y-auto border-b [@media(max-height:480px)]:max-h-28' : ''}`}>
          {answers.map(row)}
        </div>
      )}
      {note && <p className="py-1 text-[11px] text-mm-text-muted">{note}</p>}
      <div className="pl-0.5 pr-1">{others.map((tick, i) => row(tick, answers.length + i))}</div>
    </div>
  )
}

/** One of the boxes whose words are a choice: *from*, *to*, *contains*. Emptied, it is no choice. */
function WordsBox({ label, visible, kind, choices, placeholder, number = false, onChoice }: {
  label: string
  /** The label on screen, where the box has one. */
  visible?: string
  kind: 'from' | 'to' | 'has'
  choices: string[]
  placeholder: string
  number?: boolean
  onChoice: (kind: string, value: string) => void
}) {
  const id = useId()
  const applied = choiceOf(choices, kind)
  const { text, onText, now } = usePausedText(applied, value => {
    if (value.trim() === '') { if (applied) onChoice(kind, '') } else if (!number || isPlainNumber(value)) onChoice(kind, value)
  })
  const wrong = number && text.trim() !== '' && !isPlainNumber(text)
  return (
    <div className="min-w-0 flex-1">
      <div className="flex items-center gap-1.5">
        {visible && <label htmlFor={id} className="shrink-0 text-xs text-mm-text-secondary">{visible}</label>}
        <Input
          id={id}
          value={text}
          onChange={e => onText(e.target.value)}
          onBlur={now}
          // Escape too: it closes the panel, and what was typed a moment ago was meant.
          onKeyDown={e => { if ((e.key === 'Enter' || e.key === 'Escape') && !e.nativeEvent.isComposing) now() }}
          inputMode={number ? 'decimal' : undefined}
          placeholder={placeholder}
          aria-label={label}
          aria-invalid={wrong || undefined}
          aria-describedby={wrong ? `${id}-wrong` : undefined}
          className="h-7 min-w-0 bg-mm-surface px-2 text-xs"
        />
      </div>
      {wrong && (
        <p id={`${id}-wrong`} role="status" className="pt-1 text-[11px] text-amber-700 dark:text-amber-400">
          Type a number, such as 12 or -1.5.
        </p>
      )}
    </div>
  )
}

function ticksOf(offer: DatasetFilterOffer): Tick[] {
  if (offer.offers === 'participant') {
    return [
      { choice: 'linked', text: FIXED.linked, count: offer.linked },
      { choice: 'unlinked', text: FIXED.unlinked, count: offer.not_linked },
    ]
  }
  return [
    ...(offer.not_a_number > 0 ? [{ choice: 'nan', text: FIXED.nan, count: offer.not_a_number }] : []),
    ...offer.missing.map(({ text, count }) => ({ choice: `is.${text}`, text, count, missing: true })),
    { choice: 'blank', text: FIXED.blank, count: offer.blank },
  ]
}

/** What one column offers, once the server has said. */
function Choices({ projectId, datasetId, coderScope, of, name, choices, onChange }: {
  projectId: number
  datasetId: number
  coderScope: string | undefined
  of: FilterOf
  name: string
  choices: string[]
  onChange: (change: (choices: string[]) => string[]) => void
}) {
  const [typed, setTyped] = useState('')
  const [search, setSearch] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), PAUSE_MS)
    return () => clearTimeout(timer)
  }, [typed])

  const scope = coderScope ?? 'every-coder'
  const query = useQuery({
    queryKey: ['record-list-filter', projectId, datasetId, of, search, scope],
    queryFn: ({ signal }) => datasetsApi.recordFilter(
      projectId, datasetId, of === 'participant' ? null : of, search, coderScope, signal),
    // Another word typed over the list: the answers before it stay, dimmed, until the next are there.
    placeholderData: (before, from) => (from?.queryKey[from.queryKey.length - 1] === scope ? before : undefined),
    // Counted each time it is opened: a cell saved since would make a kept count wrong.
    staleTime: 0,
    gcTime: 0,
    retry: retryUnanswered,
  })
  const load = useListLoad(query)
  const offer = query.data

  const chosen = useMemo(() => new Set(choices), [choices])
  // A choice in use that is not offered is drawn as long as the section is open, also once it is taken
  // off: gone at the press, it would take the keyboard with it.
  const [used, setUsed] = useState(choices)
  if (choices.some(choice => !used.includes(choice))) setUsed([...new Set([...used, ...choices])])

  if (!offer) {
    return <LoadState load={load} loadingLabel="Counting the values…" failedTitle="The values could not be counted." size="panel" />
  }

  const toggle = (choice: string) => onChange(before => (
    before.includes(choice) ? before.filter(c => c !== choice) : [...before, choice]))
  /** A box holds one choice of its kind, or none. */
  const put = (kind: string, value: string) => onChange(before => [
    ...before.filter(choice => !choice.startsWith(`${kind}.`)), ...(value ? [`${kind}.${value}`] : []),
  ])

  const answers = offer.answers.map(({ text, count }): Tick => ({ choice: `is.${text}`, text, count }))
  const others = ticksOf(offer)
  const listed = new Set([...answers, ...others].map(tick => tick.choice))
  const different = offer.different + offer.missing_different
  const drawn = answers.length + offer.missing.length
  /** Every answer of the variable is listed, so one that is not is in no record. */
  const everyOne = offer.offers === 'answers' && different === drawn
  const unlisted = search !== '' ? [] : used
    .filter(choice => !listed.has(choice) && (choice.startsWith('is.') || choice in FIXED))
    .map((choice): Tick => ({
      choice, text: FIXED[choice] ?? choice.slice(3), count: everyOne ? 0 : undefined,
    }))

  const ranged = offer.offers === 'range' || used.some(choice => /^(from|to)\./.test(choice))
  const worded = offer.offers === 'words' || used.some(choice => choice.startsWith('has.'))
  const note = search !== '' && different === 0 ? 'No value holds these words.'
    : different > drawn ? `The first ${drawn.toLocaleString()} of ${different.toLocaleString()} values. Type to find another.`
      : null

  return (
    <div className="flex flex-col gap-2 pb-2 pt-1.5">
      {ranged && (
        <div role="group" aria-label={`A range of ${name}`} className="flex items-start gap-2">
          <WordsBox
            kind="from" visible="From" label={`From, ${name}`} number choices={choices} onChoice={put}
            placeholder={offer.lowest?.toString() ?? ''}
          />
          <WordsBox
            kind="to" visible="to" label={`to, ${name}`} number choices={choices} onChoice={put}
            placeholder={offer.highest?.toString() ?? ''}
          />
        </div>
      )}
      {worded && (
        <WordsBox kind="has" label={`Contains, ${name}`} choices={choices} onChoice={put} placeholder="Contains…" />
      )}
      {(different > SEARCHED_ABOVE || typed !== '') && (
        <Input
          value={typed}
          onChange={e => setTyped(e.target.value)}
          placeholder="Find a value…"
          aria-label={`Find a value of ${name}`}
          className="h-7 bg-mm-surface px-2 text-xs"
        />
      )}
      <Ticks
        name={`Values of ${name}`}
        answers={[...unlisted, ...answers]}
        others={others}
        chosen={chosen}
        busy={query.isPlaceholderData}
        onToggle={toggle}
        note={note}
      />
    </div>
  )
}

export default function FilterPanel({ projectId, datasetId, coderScope, columns, filters, shown, onShown, onFilter, onClear }: {
  projectId: number
  datasetId: number
  coderScope: string | undefined
  /** The variables on this grid: one a blind viewer may not see is not among them, so it is not offered. */
  columns: DatasetColumn[]
  filters: RecordFilter[]
  /** The section that is open. */
  shown: FilterOf | null
  onShown: (of: FilterOf | null) => void
  onFilter: (of: FilterOf, type: string, change: (choices: string[]) => string[]) => void
  onClear: () => void
}) {
  const id = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  const pickerRef = useRef<HTMLButtonElement>(null)
  const picked = useRef(false)

  const nameOf = (of: FilterOf) => {
    if (of === 'participant') return 'Participant'
    const column = columns.find(c => c.id === of)
    return column ? columnDisplayLabel(column) : null
  }
  const typeOf = (of: FilterOf) => columns.find(c => c.id === of)?.column_type ?? ''
  const isFiltered = (of: FilterOf) => filters.some(filter => filter.of === of)
  // A column that was picked and has no choice yet stands last, and is no filter.
  const sections = [
    ...filters, ...(shown === null || isFiltered(shown) ? [] : [{ of: shown, type: '', choices: [] }]),
  ].flatMap(({ of, choices }) => {
    const name = nameOf(of)
    return name === null ? [] : [{ of, name, choices }]
  })
  const pickable = [
    { of: 'participant' as FilterOf, name: 'Participant' },
    ...columns.map(column => ({ of: column.id as FilterOf, name: columnDisplayLabel(column) })),
  ].filter(({ of }) => !sections.some(section => section.of === of))

  /** The pressed control goes with its section: the keyboard goes to what can add the next one. */
  const remove = (of: FilterOf) => {
    onFilter(of, '', () => [])
    if (shown === of) onShown(null)
    pickerRef.current?.focus()
  }

  return (
    <div ref={panelRef}>
      {sections.map(({ of, name, choices }) => (
        <section key={of} aria-label={name} className="border-b px-3 py-1.5">
          <div className="flex min-h-6 items-center gap-2">
            <button
              type="button"
              data-filter-heading={of}
              aria-expanded={shown === of}
              aria-controls={shown === of ? `${id}-${of}` : undefined}
              onClick={() => onShown(shown === of ? null : of)}
              className="flex min-w-0 flex-1 items-center gap-1 rounded py-0.5 text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ChevronRight className={`w-3 h-3 shrink-0 text-mm-text-muted ${shown === of ? 'rotate-90' : ''}`} aria-hidden="true" />
              <span className="min-w-0 truncate font-semibold" title={name}>{name}</span>
              {shown !== of && <>{' '}<span className="min-w-0 truncate text-mm-text-muted" title={inWords(choices)}>{inWords(choices)}</span></>}
            </button>
            <button type="button" onClick={() => remove(of)} aria-label={`Remove the filter: ${name}`} className={`${LINK} shrink-0`}>
              Remove
            </button>
          </div>
          {shown === of && (
            <div id={`${id}-${of}`}>
              <Choices
                projectId={projectId} datasetId={datasetId} coderScope={coderScope}
                of={of} name={name} choices={choices}
                onChange={change => onFilter(of, typeOf(of), change)}
              />
            </div>
          )}
        </section>
      ))}
      <div className="border-b px-3 py-2">
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <button ref={pickerRef} type="button" className={`${LINK} flex min-h-6 items-center gap-1`}>
              <Plus className="w-3 h-3" aria-hidden="true" />
              {sections.length === 0 ? 'Filter by a variable' : 'Filter by another variable'}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            collisionPadding={8}
            className="max-h-[min(18rem,var(--radix-dropdown-menu-content-available-height))] w-64 overflow-y-auto"
            onCloseAutoFocus={e => {
              if (!picked.current) return
              picked.current = false
              e.preventDefault()
              panelRef.current?.querySelector<HTMLElement>('[data-filter-heading][aria-expanded="true"]')?.focus()
            }}
          >
            {pickable.map(({ of, name }) => (
              <DropdownMenuItem key={of} onSelect={() => { picked.current = true; onShown(of) }}>
                <span className="truncate" title={name}>{name}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="flex items-start justify-between gap-3 px-3 py-2 text-[11px] text-mm-text-muted">
        <p>Changes what you see here, not your analyses or exports.</p>
        {filters.length > 0 && (
          <button
            type="button"
            onClick={() => { onClear(); onShown(null); pickerRef.current?.focus() }}
            className={`${LINK} shrink-0`}
          >
            Clear all
          </button>
        )}
      </div>
    </div>
  )
}
