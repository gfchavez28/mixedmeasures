/**
 * What the Data grid was asked to show, as its ADDRESS says it (#1627, D444): one variable to sort by,
 * which way, the words to find, and the filters. Kept there and nowhere else, so Back, a reload and the
 * Data and Variables tabs keep it, and a later visit starts with every record.
 *
 * ⚠️ `keptRecordView` is what the two views' links carry across (`lib/dataset-routes.ts`). A new part
 * of the question goes in all four functions here, and in the list's query key (`hooks/useRecordList.ts`).
 */
import { parseRouteId } from '@/lib/route-id'

/** What a filter is of: a variable, by its id, or the *Participant* column. */
export type FilterOf = number | 'participant'

/** One column's filter: a record is shown when it holds ANY of the choices, and passes every filter. */
export interface RecordFilter {
  of: FilterOf
  /**
   * The variable's type when it was filtered. A type decides what a filter offers, so the filter leaves
   * when it changes, wherever that was done: here, in the Variables view or in another window. '' where
   * the address does not say.
   */
  type: string
  /**
   * Spelled as the server reads them (`record_list.read_filters`): `is.Frankin` (the answer as stored),
   * `blank`, `nan`, `from.-7`, `to.1.5`, `has.two words`, `linked`, `unlinked`.
   */
  choices: string[]
}

export interface RecordView {
  /** The variable the records are sorted by; null is the dataset's own order. */
  sort: number | null
  descending: boolean
  /** As typed. Compared and asked trimmed. */
  find: string
  /** In the order they were made. */
  filters: RecordFilter[]
}

export const EVERY_RECORD: RecordView = { sort: null, descending: false, find: '', filters: [] }

/**
 * The longest question the address takes, in characters as it is written there.
 *
 * It travels twice in the list's request, as its parameters and in the page's own address beside it, and
 * once in a reload. Measured: the page server of a copy run from its source refuses a request between
 * 15,000 and 20,000 characters, the app's own between 60,000 and 70,000. A question refused there would
 * be an empty window; this one is refused while the last list is still on screen.
 */
export const LONGEST_QUESTION = 8000

const PARAMS = { sort: 'sort', descending: 'desc', find: 'find', filter: 'filter' } as const

/** A number in plain digits, which the server reads too (`Number('0x10')` is one to JavaScript alone). */
export const isPlainNumber = (text: string) =>
  /^\s*[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?\s*$/i.test(text) && Number.isFinite(Number(text))

/** Whether the server reads `choice`: one it does not know refuses the whole list. */
function isChoice(of: FilterOf, choice: string): boolean {
  if (of === 'participant') return choice === 'linked' || choice === 'unlinked'
  const [, kind, value] = /^([a-z]+)\.([\s\S]*)$/.exec(choice) ?? []
  if (kind === 'is') return value !== ''
  if (kind === 'has') return value.trim() !== ''
  if (kind === 'from' || kind === 'to') return isPlainNumber(value)
  return choice === 'blank' || choice === 'nan'
}

/** One parameter to a choice, never a joined list: an answer can hold any character (#2023). */
function filtersOf(params: URLSearchParams): RecordFilter[] {
  const filters = new Map<string, RecordFilter>()
  for (const part of params.getAll(PARAMS.filter)) {
    const dot = part.indexOf('.')
    const name = part.slice(0, dot), choice = part.slice(dot + 1)
    const of = name === 'participant' ? name : parseRouteId(name)
    if (dot < 0 || of === null) continue
    const filter = filters.get(name) ?? { of, type: '', choices: [] }
    if (of !== 'participant' && choice.startsWith('as.')) filter.type = choice.slice(3)
    else if (isChoice(of, choice) && !filter.choices.includes(choice)) filter.choices.push(choice)
    filters.set(name, filter)
  }
  return [...filters.values()].filter(filter => filter.choices.length > 0)
}

/** The filters as the server is asked for them. */
export function filterParams(filters: RecordFilter[]): string[] {
  return filters.flatMap(({ of, choices }) => choices.map(choice => `${of}.${choice}`))
}

/** The filters with one column's choices changed; one left with none is no filter. */
export function changeFilter(
  filters: RecordFilter[], of: FilterOf, type: string, change: (choices: string[]) => string[],
): RecordFilter[] {
  const before = filters.find(filter => filter.of === of)
  const after = { of, type, choices: change(before?.choices ?? []) }
  return (before ? filters.map(filter => (filter === before ? after : filter)) : [...filters, after])
    .filter(filter => filter.choices.length > 0)
}

export function recordView(params: URLSearchParams): RecordView {
  const sort = parseRouteId(params.get(PARAMS.sort) ?? undefined)
  return {
    sort,
    descending: sort !== null && params.get(PARAMS.descending) === '1',
    find: params.get(PARAMS.find) ?? '',
    filters: filtersOf(params),
  }
}

/** Writes `view` into `params`, in place, and leaves every other parameter alone. */
export function putRecordView(params: URLSearchParams, view: RecordView): URLSearchParams {
  const put = (key: string, value: string | null) => { if (value) params.set(key, value); else params.delete(key) }
  put(PARAMS.sort, view.sort === null ? null : String(view.sort))
  put(PARAMS.descending, view.sort !== null && view.descending ? '1' : null)
  put(PARAMS.find, view.find.trim() ? view.find : null)
  // All of a filter's parameters go before any is written: `set` would keep the last answer alone.
  params.delete(PARAMS.filter)
  for (const { of, type, choices } of view.filters) {
    if (type) params.append(PARAMS.filter, `${of}.as.${type}`)
    for (const choice of choices) params.append(PARAMS.filter, `${of}.${choice}`)
  }
  return params
}

/** The part of an address the other view of the dataset is to be opened with; '' when there is none. */
export function keptRecordView(search: string | URLSearchParams): string {
  return putRecordView(new URLSearchParams(), recordView(new URLSearchParams(search))).toString()
}

/** The question, as one word: '' is every record in the dataset's own order. */
export function recordViewKey(view: RecordView): string {
  return putRecordView(new URLSearchParams(), { ...view, find: view.find.trim() }).toString()
}
