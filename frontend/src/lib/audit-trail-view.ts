/**
 * The audit-trail page's address, days, times and links (ROADMAP row 65). What a line says is
 * `audit-trail-sentences.ts`.
 */
import {
  AUDIT_TRAIL_KINDS, type AuditTrailFilters, type AuditTrailKind, type AuditTrailLine, type AuditTrailStart, type TrailThing,
} from '@/lib/api/audit-trail'
import { dataViewPath, variableViewPath } from '@/lib/dataset-routes'
import { personPagePath } from '@/lib/person-page'

export const KIND_LABELS: Record<AuditTrailKind, string> = {
  coding: 'Coding',
  codebook: 'Codebook',
  sources: 'Conversations, documents and observations',
  datasets: 'Datasets',
  participants: 'Participants',
  writing: 'Memos, notes and quotes',
  analysis: 'Analysis',
  canvas: 'Canvas',
  project: 'The project',
}

export const TRAIL_PARAMS = { who: 'who', what: 'what', from: 'from', to: 'to' } as const

export interface TrailChoices {
  who: number | null
  what: AuditTrailKind | null
  from: string | null
  to: string | null
}

const DAY = /^\d{4}-\d{2}-\d{2}$/

/** What the address asks for; anything it cannot mean is no choice. */
export function choicesInUrl(params: URLSearchParams): TrailChoices {
  const who = params.get(TRAIL_PARAMS.who) ?? ''
  const what = params.get(TRAIL_PARAMS.what)
  const day = (key: string) => {
    const value = params.get(key) ?? ''
    return DAY.test(value) && !Number.isNaN(Date.parse(value)) ? value : null
  }
  return {
    who: /^[1-9]\d{0,14}$/.test(who) ? Number(who) : null,
    what: AUDIT_TRAIL_KINDS.find(kind => kind === what) ?? null,
    from: day(TRAIL_PARAMS.from),
    to: day(TRAIL_PARAMS.to),
  }
}

/**
 * 🔴 D424: while colleagues' work is hidden (`coderScope`) the viewer's own entries, whatever the address
 * says. A *Who* kept in a link must not ask for a colleague's.
 */
export function trailFilters(choices: TrailChoices, coderScope: string | undefined): AuditTrailFilters {
  return {
    coder_ids: coderScope ?? (choices.who === null ? undefined : String(choices.who)),
    kind: choices.what ?? undefined,
    date_from: choices.from ?? undefined,
    date_to: choices.to ?? undefined,
  }
}

/** Where a thing opens. Null for one with no page of its own, or a variable whose dataset is not certain. */
export function thingPath(projectId: number, thing: TrailThing, line: AuditTrailLine): string | null {
  const base = `/projects/${projectId}`
  switch (thing.type) {
    case 'conversation': return `${base}/conversations/${thing.id}`
    case 'document': return `${base}/documents/${thing.id}`
    case 'observation': return `${base}/observations/${thing.id}`
    case 'dataset': return dataViewPath(projectId, thing.id)
    case 'dataset_column': return line.things.dataset ? variableViewPath(projectId, line.things.dataset.id, thing.id) : null
    case 'code': return `${base}/analysis/codebook?sel=code:${thing.id}`
    case 'participant': return personPagePath(projectId, thing.id)
    case 'excerpt': return null
  }
}

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString()

/** `December 23`, with the year when it is not this one. */
export function dayInWords(day: Date, now: Date): string {
  return day.toLocaleDateString(undefined, {
    month: 'long', day: 'numeric', year: day.getFullYear() === now.getFullYear() ? undefined : 'numeric',
  })
}

export function dayHeading(day: Date, now: Date): string {
  const weekday = sameDay(day, now) ? 'Today' : day.toLocaleDateString(undefined, { weekday: 'long' })
  return `${weekday}, ${dayInWords(day, now)}`
}

/** `formatRange` is ES2021 and this project's `lib` is ES2020. Every browser that opens the app has it. */
const CLOCK = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }) as
  Intl.DateTimeFormat & { formatRange(start: Date, end: Date): string }

/** When an act happened, or from when to when a run of them did. */
export function clock(line: Pick<AuditTrailLine, 'at' | 'since'>): string {
  const [since, at] = [new Date(line.since), new Date(line.at)]
  return CLOCK.format(since) === CLOCK.format(at) ? CLOCK.format(at) : CLOCK.formatRange(since, at)
}

export interface TrailDay {
  key: string
  day: Date
  lines: AuditTrailLine[]
}

/** The lines under the day each happened on. A run never crosses midnight (the server ends it there). */
export function byDay(lines: readonly AuditTrailLine[]): TrailDay[] {
  const days: TrailDay[] = []
  for (const line of lines) {
    const day = new Date(line.at)
    const last = days[days.length - 1]
    if (last && sameDay(last.day, day)) last.lines.push(line)
    else days.push({ key: `${day.toDateString()}-${line.newest_id}`, day, lines: [line] })
  }
  return days
}

/** What the record does not reach: a project file carries no entries, so an imported project's begins there. */
export function startInWords(start: AuditTrailStart, now: Date): string {
  const on = dayInWords(new Date(start.at), now)
  switch (start.how) {
    case 'created': return `This is the start of the record. The project was created on ${on}.`
    case 'imported': return `This is the start of the record. The project was imported on ${on}, and a project file does not carry earlier entries.`
    case 'duplicated': return `This is the start of the record. The project was copied from another on ${on}, and a copy does not carry the original’s entries.`
    case 'unknown': return `This is the start of the record, on ${on}.`
  }
}
