import type { Code } from '@/lib/api'
import type { ListStatus } from '@/lib/list-status'

/**
 * #1905 — why the Ratings page has nothing to show a coder: no code chosen, nothing searched for,
 * and none of their coding carries a scale. The page's own answer cannot tell a project with no
 * codes from one where nobody has used a scaled one.
 *
 * Read from the workbenches' `['codes', projectId]` list — ACTIVE codes, as the queue's own filter
 * is (`magnitude-coding-sweep.md` §12), which is why the sentences say "in use" rather than claiming
 * the project has none at all. While that list has not answered, `nothing_coded` is what the page's
 * own answer supports, and it is true in all three cases.
 */
export type NothingToRateReason = 'no_codes' | 'no_scale' | 'nothing_coded'

export function nothingToRateReason(
  codesStatus: ListStatus,
  codes: readonly Pick<Code, 'is_universal' | 'magnitude_scale'>[],
): NothingToRateReason {
  if (codesStatus !== 'ready') return 'nothing_coded'
  // The two built-in universal codes are in every project and never take a scale.
  const own = codes.filter(c => !c.is_universal)
  if (own.length === 0) return 'no_codes'
  if (!own.some(c => c.magnitude_scale != null)) return 'no_scale'
  return 'nothing_coded'
}

/** Where a scale is set is said ONCE, under each of these, with a link (`NothingToRate`, #1946 (c)). */
export const NOTHING_TO_RATE_SENTENCE: Record<NothingToRateReason, string> = {
  no_codes: 'There are no codes to rate yet.',
  no_scale: 'No code in use has a rating scale yet.',
  nothing_coded: 'You have not coded anything with a rating scale yet.',
}
