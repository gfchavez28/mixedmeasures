/**
 * What the Qualitative page's comparison and bar chart group participants by (#1357 LIVE-07).
 *
 * Two kinds, and the server's ONE grouping gate decides who is in which group for both:
 * - **`attribute`** — a participant attribute named by its SUBTYPE: `role` (`Participant.role`)
 *   or a demographic subtype, which pools that subtype's columns across every dataset. It is
 *   the page's older path, kept for what it can do that a column cannot (pool a demographic
 *   across datasets), and the one a chart saved before 1.10 carries (`group_by`).
 * - **`column`** — ONE ordinal, nominal or binary column of a dataset, named by id (D166:
 *   `group_by_column_id`; the gate is `code_analysis.grouping_column` — 404 / 400 / 409).
 *
 * ⚠️ The page holds it in TWO URL params (`groupBy`, `groupCol`) and a saved chart in two keys
 * (`group_by`, `group_by_column_id` — an id key in `services/material_config.py::ID_KEYS`, so a
 * `.mmproject` import remaps it). Every reader goes through `qualGroupingFrom` and every writer
 * through one setter (`useQualitativeAnalysis.setGrouping`), so the two are never both set.
 */
import type { QualCsvParams } from '@/lib/qual-comparison'

export type QualGrouping =
  | { kind: 'attribute'; subtype: string }
  | { kind: 'column'; columnId: number }

/** A whole positive id, or null — a saved or typed value that is anything else names nothing. */
function asColumnId(value: unknown): number | null {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : null
}

/**
 * The grouping a URL or a saved chart holds. A column wins over an attribute: this build never
 * writes both, and the server refuses both, so a hand-edited pair is read as the newer, explicit
 * choice rather than sent as a refusal.
 */
export function qualGroupingFrom(subtype: unknown, columnId: unknown): QualGrouping | null {
  const id = asColumnId(columnId)
  if (id != null) return { kind: 'column', columnId: id }
  if (typeof subtype === 'string' && subtype !== '') return { kind: 'attribute', subtype }
  return null
}

/** The request's grouping member — exactly one of the server's two names, or neither. */
export function groupingRequestFields(
  g: QualGrouping | null,
): { group_by_subtype?: string; group_by_column_id?: number } {
  if (!g) return {}
  return g.kind === 'column' ? { group_by_column_id: g.columnId } : { group_by_subtype: g.subtype }
}

/** The same member as a CSV route's query parameter. */
export function groupingCsvParams(g: QualGrouping | null): Pick<QualCsvParams, 'group_by_subtype' | 'group_by_column_id'> {
  if (!g) return {}
  return g.kind === 'column' ? { group_by_column_id: String(g.columnId) } : { group_by_subtype: g.subtype }
}

/**
 * One string per grouping, for a query key and for a `<select>` value. `c:` and `a:` keep a
 * column id and a subtype apart even when a subtype is spelled like a number.
 */
export function groupingToken(g: QualGrouping | null): string {
  if (!g) return ''
  return g.kind === 'column' ? `c:${g.columnId}` : `a:${g.subtype}`
}

/** `groupingToken`'s inverse; anything else is no grouping. */
export function groupingFromToken(token: string): QualGrouping | null {
  if (token.startsWith('c:')) return qualGroupingFrom(null, token.slice(2))
  if (token.startsWith('a:')) return qualGroupingFrom(token.slice(2), null)
  return null
}

/** Whether a bar chart's payload was grouped — by either kind (the server echoes what it used). */
export function isGroupedPayload(data: { group_by: string | null; group_by_column_id?: number | null }): boolean {
  return data.group_by != null || data.group_by_column_id != null
}
