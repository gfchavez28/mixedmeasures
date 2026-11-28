/**
 * #1758 (AL-26) — which codes *Hide from Board › Codes* lists.
 *
 * The list held every code in the project, so ticking one no quote carries changed nothing on
 * the board (driven, the 2026-11-22 controls round: "Unclear" ticked, still "4 quoted"). Its
 * Sources list beside it has always been cut to the sources that hold a quote; the Codes list
 * now takes the same rule — the codes some quote on the board carries, which are its read's
 * chips, so they follow the board's layer and coder scope (#1758 AL-1/AL-2).
 *
 * A code already hidden stays listed whether or not a quote carries it, so a hide can always be
 * undone where it was made (a layer or coder change can take away the quotes that carried it).
 * Before the board's read answers, every code is listed — the Sources lists' rule.
 */
import type { Code } from '@/lib/api'

export function codesOnTheBoard<C extends Pick<Code, 'id'>>(
  codes: readonly C[],
  quotes: readonly { applied_code_ids: readonly number[] }[] | undefined,
  hiddenCodeIds: ReadonlySet<number>,
): C[] {
  if (!quotes) return [...codes]
  const carried = new Set<number>()
  for (const q of quotes) for (const id of q.applied_code_ids) carried.add(id)
  return codes.filter(c => carried.has(c.id) || hiddenCodeIds.has(c.id))
}
