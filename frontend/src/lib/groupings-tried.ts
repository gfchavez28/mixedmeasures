/**
 * #1607 session E (D416) — which groupings a comparison page has shown in this visit.
 *
 * A star found on the fourth grouping tried is not the same finding as one found on the only
 * grouping looked at, and nothing on the page could say which it was. So the page says it, in one
 * line under the comparison: disclosed, never corrected for (D416 — the sources disagree about
 * correcting and largely agree about disclosing). The line also counts the variables compared
 * in the visit, so narrowing the list after looking (D415) is said too.
 *
 * **The visit** is this window's `sessionStorage`: it lasts until the app closes and survives a
 * reload. It is kept per project, per page and per PERSON, so a coder switch starts a fresh list
 * and nothing of a colleague's choices reaches a blind coder. Nothing is stored on the server.
 *
 * **What counts:** a grouping is recorded only once a comparison by it has been SHOWN with at
 * least one test run, whichever way it was reached (the picker, a link, the Codebook's *Analyze*
 * menu, Back). A grouping nobody could be compared by showed no p and is not a look.
 *
 * **Saved with a chart** as names, as text (`groupings_tried`, a plain key in
 * `services/material_config.py`): a record of what was tried then, so a later rename or delete
 * changes nothing and a project file has nothing to remap.
 *
 * **Said in the files** (E-2): both comparison CSVs are sent the visit (`triedFileParam`) and the R
 * script reads a saved comparison's record; the server words it as a saved chart does.
 */

import type { AnalysisColumnsResponse } from '@/lib/api/metrics'
import { groupingVariableParts } from '@/lib/comparison-groupings'
import { groupingToken, qualGroupingFrom, type QualGrouping } from '@/lib/qual-grouping'

export type TriedPage = 'comparisons' | 'qualitative-comparison'

/** One grouping as the page names it. `token` identifies it (`12`, `12|25` for a pair; `a:role`, `c:17`). */
export interface TriedGrouping {
  token: string
  name: string
}

export interface GroupingsTried {
  /** In the order first shown. */
  groupings: readonly TriedGrouping[]
  /** Every variable whose test ran, by key (`column:5`); always empty on the qualitative page. */
  variables: readonly string[]
}

/** What a saved chart keeps: the visit as it stood when the chart was saved. */
export interface SavedGroupingsTried {
  groupings: string[]
  /** The saved chart's own grouping, when the visit had shown it. */
  current: string | null
  /** Variables compared in the visit; `null` where the list is the codes (the qualitative page). */
  variables: number | null
}

/** The setting a saved chart carries it in. Classified in `services/material_config.py::PLAIN_KEYS`. */
export const GROUPINGS_TRIED_KEY = 'groupings_tried'

export const EMPTY_TRIED: GroupingsTried = Object.freeze({ groupings: [], variables: [] }) as GroupingsTried

const PREFIX = 'mm-groupings-tried:v1'

export function triedStorageKey(projectId: number, userId: number, page: TriedPage): string {
  return `${PREFIX}:${projectId}:${userId}:${page}`
}

/** The Quantitative page's token for its grouping (a pair as one), or null with none chosen. */
export function comparisonTriedToken(compareBy: number | null, compareBy2: number | null): string | null {
  if (compareBy == null) return null
  return compareBy2 != null ? `${compareBy}|${compareBy2}` : String(compareBy)
}

/**
 * What the Quantitative page has just SHOWN, or null: only once the answer for the current grouping
 * is in hand (never while its request is in flight) and at least one test ran. Named as the menus
 * name it, a pair as one (the payload's `group_column_label` names only the first: #2041).
 */
export function shownComparison(
  comparison: { rows: readonly { test: unknown; source_type: string; source_id: number }[] } | undefined,
  fetching: boolean,
  compareBy: number | null,
  compareBy2: number | null,
  columns: AnalysisColumnsResponse | undefined,
): { token: string; name: string; variableKeys: string } | null {
  const token = comparisonTriedToken(compareBy, compareBy2)
  if (!comparison || fetching || token == null) return null
  const tested = comparison.rows.filter(r => r.test != null)
  if (tested.length === 0) return null
  const first = groupingVariableParts(columns, compareBy)
  const second = compareBy2 != null ? groupingVariableParts(columns, compareBy2) : null
  if (!first || (compareBy2 != null && !second)) return null
  const label = (p: { name: string; dataset: string; shared: boolean }) => (p.shared ? `${p.name} — ${p.dataset}` : p.name)
  // A pair from one dataset names that dataset once: "School × Teacher_ID — Student Assessments".
  const name = second && first.dataset === second.dataset && (first.shared || second.shared)
    ? `${pairName(first.name, second.name)} — ${first.dataset}`
    : pairName(label(first), second ? label(second) : null)
  return { token, name, variableKeys: tested.map(r => `${r.source_type}:${r.source_id}`).join(',') }
}

/** Two groupings at once are ONE grouping tried, named as the pair. */
export function pairName(first: string, second: string | null | undefined): string {
  return second ? `${first} × ${second}` : first
}

// ── The store: one parsed copy per key, so a reader gets the same object until it changes ──

const cache = new Map<string, GroupingsTried>()
const listeners = new Set<() => void>()

export function subscribeTried(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function parse(raw: string | null): GroupingsTried {
  if (!raw) return EMPTY_TRIED
  try {
    const v = JSON.parse(raw) as { groupings?: unknown; variables?: unknown }
    const groupings = Array.isArray(v.groupings)
      ? v.groupings.filter((g): g is TriedGrouping =>
        g != null && typeof g === 'object' && typeof (g as TriedGrouping).token === 'string'
        && typeof (g as TriedGrouping).name === 'string')
      : []
    const variables = Array.isArray(v.variables) ? v.variables.filter((k): k is string => typeof k === 'string') : []
    return { groupings, variables }
  } catch {
    return EMPTY_TRIED
  }
}

export function readTried(key: string): GroupingsTried {
  let t = cache.get(key)
  if (!t) {
    let raw: string | null = null
    try { raw = sessionStorage.getItem(key) } catch { /* storage refused (a privacy mode): the visit is this page's life */ }
    t = parse(raw)
    cache.set(key, t)
  }
  return t
}

/**
 * Add what the page has just shown. Idempotent: the same grouping and variables return the same
 * object, so a re-render records nothing and wakes no reader.
 */
export function recordTried(key: string, shown: TriedGrouping & { variableKeys: readonly string[] }): GroupingsTried {
  const t = readTried(key)
  const at = t.groupings.findIndex(g => g.token === shown.token)
  let groupings = t.groupings
  if (at === -1) groupings = [...groupings, { token: shown.token, name: shown.name }]
  else if (groupings[at].name !== shown.name) {
    // Renamed during the visit: the newest name, in its first place.
    groupings = groupings.map((g, i) => (i === at ? { token: g.token, name: shown.name } : g))
  }
  const fresh = shown.variableKeys.filter((k, i, all) => !t.variables.includes(k) && all.indexOf(k) === i)
  const variables = fresh.length ? [...t.variables, ...fresh] : t.variables
  if (groupings === t.groupings && variables === t.variables) return t
  const next: GroupingsTried = { groupings, variables }
  cache.set(key, next)
  try { sessionStorage.setItem(key, JSON.stringify(next)) } catch { /* kept for this page's life */ }
  for (const l of listeners) l()
  return next
}

/** Tests only: forget the parsed copies (the storage itself is the test's to clear). */
export function resetTriedCacheForTests(): void {
  cache.clear()
}

// ── Words ──

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/**
 * The line. `saved`: the words a saved chart keeps (a Canvas reader was not in that visit).
 * Shown from the first grouping: were it shown only from the second, its absence would read as
 * "only one was tried", which nothing beyond this visit can say.
 */
export function groupingsTriedSentence(
  t: { groupings: readonly string[]; variables: number | null },
  current: string | null,
  saved = false,
  /** What was compared: a list of variables (counted when the count is known), or the codes. */
  what: 'variables' | 'codes' = t.variables == null ? 'codes' : 'variables',
): string | null {
  if (t.groupings.length === 0) return null
  const k = t.groupings.length
  const mark = saved ? 'this one' : 'shown here'
  const names = t.groupings.map(g => (k > 1 && g === current ? `${g} (${mark})` : g)).join('; ')
  const subject = what === 'codes' ? 'the codes'
    : t.variables != null ? plural(t.variables, 'variable', 'variables') : 'these'
  const how = `${subject} by ${plural(k, 'grouping', 'groupings')}: ${names}.`
  return saved ? `Made in a visit that compared ${how}` : `In this visit you have compared ${how}`
}

/** The page's line, from the visit's record. `variables`: whether this page counts them. */
export function visitSentence(t: GroupingsTried, currentToken: string | null, countVariables: boolean): string | null {
  const current = t.groupings.find(g => g.token === currentToken)?.name ?? null
  return groupingsTriedSentence(
    { groupings: t.groupings.map(g => g.name), variables: countVariables ? t.variables.length : null },
    current,
  )
}

/** What a saver writes, or `undefined` (key left out) when the visit has shown nothing. */
export function savedGroupingsTried(
  t: GroupingsTried, currentToken: string | null, countVariables: boolean,
): SavedGroupingsTried | undefined {
  if (t.groupings.length === 0) return undefined
  return {
    groupings: t.groupings.map(g => g.name),
    current: t.groupings.find(g => g.token === currentToken)?.name ?? null,
    variables: countVariables ? t.variables.length : null,
  }
}

/** A saved chart's record, read leniently: anything malformed is no record, never a crash. */
export function readSavedGroupingsTried(value: unknown): SavedGroupingsTried | null {
  if (value == null || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  if (!Array.isArray(v.groupings)) return null
  const groupings = v.groupings.filter((g): g is string => typeof g === 'string' && g.length > 0)
  if (groupings.length === 0) return null
  return {
    groupings,
    current: typeof v.current === 'string' ? v.current : null,
    variables: typeof v.variables === 'number' && Number.isFinite(v.variables) && v.variables >= 0 ? v.variables : null,
  }
}

/** The line a saved chart prints. `what`: the page that saved it compared variables or codes. */
export function savedSentence(value: unknown, what: 'variables' | 'codes'): string | null {
  const s = readSavedGroupingsTried(value)
  return s ? groupingsTriedSentence(s, s.current, true, what) : null
}

/** "Groups left out by choice: …" — the groups the researcher excluded, in every picture. */
export function excludedGroupsSentence(excluded: readonly string[] | null | undefined): string | null {
  const names = (excluded ?? []).filter(g => g.length > 0)
  if (names.length === 0) return null
  // Semicolons: a group's name can hold a comma (#2023).
  return `${names.length === 1 ? 'Group' : 'Groups'} left out by choice: ${names.join('; ')}.`
}

/**
 * The Qualitative page's saver: a saved CODE COMPARISON keeps the visit as it stands now (read at
 * save time, so never a stale copy); any other chart is returned as it is.
 */
export function withQualGroupingsTried(config: Record<string, unknown>, key: string | null): Record<string, unknown> {
  if (!key || config.tab !== 'relationships' || config.rel_view !== 'comparisons') return config
  const token = groupingToken(qualGroupingFrom(config.group_by, config.group_by_column_id))
  const saved = savedGroupingsTried(readTried(key), token || null, false)
  return saved ? { ...config, [GROUPINGS_TRIED_KEY]: saved } : config
}

// ── Files (#1607 E-2) ──

/**
 * What a comparison's CSV is sent as `groupings_tried`: the visit as a saved chart keeps it, as
 * JSON, or `undefined` (no parameter, so no line) when the visit has shown nothing. The server
 * writes the saved words (`services/groupings_tried.py`, held to `savedSentence` by
 * `groupings-tried.cases.json`): a file is read outside the visit, as a saved chart is.
 */
export function triedFileParam(
  t: GroupingsTried, currentToken: string | null, countVariables: boolean,
): string | undefined {
  const saved = savedGroupingsTried(t, currentToken, countVariables)
  return saved ? JSON.stringify(saved) : undefined
}

/** The code comparison's file, from the visit as it stands NOW (read at click time, as its saver). */
export function qualTriedFileParam(key: string | null, grouping: QualGrouping | null): string | undefined {
  if (!key || !grouping) return undefined
  return triedFileParam(readTried(key), groupingToken(grouping) || null, false)
}
