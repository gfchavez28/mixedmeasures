import type { Code } from '@/lib/api'
import type { ListStatus } from '@/lib/list-status'

/**
 * #1905 — why an EMPTY rating queue is empty. The queue's answer alone cannot
 * tell "every passage is rated" from "nothing could be": on a project with no
 * codes the Ratings page said *"Every coded passage that has a rating scale has
 * been rated."* `unknown` while the codes list has not answered, and its
 * sentence claims only what the queue's own answer supports.
 *
 * Read from the workbenches' `['codes', projectId]` list — ACTIVE codes, as the
 * queue's own filter is (`magnitude-coding-sweep.md` §12), which is why the
 * sentences say "in use" rather than claiming the project has none at all.
 */
export type EmptyQueueReason = 'no_codes' | 'no_scale' | 'all_rated' | 'unknown'

export function emptyQueueReason(
  codesStatus: ListStatus,
  codes: readonly Pick<Code, 'is_universal' | 'magnitude_scale'>[],
): EmptyQueueReason {
  if (codesStatus !== 'ready') return 'unknown'
  // The two built-in universal codes are in every project and never take a scale.
  const own = codes.filter(c => !c.is_universal)
  if (own.length === 0) return 'no_codes'
  if (!own.some(c => c.magnitude_scale != null)) return 'no_scale'
  return 'all_rated'
}

/**
 * Where a scale is set is said ONCE, under every unfiltered empty state, with
 * a link (`RatingSweep`'s `Exhausted`, #1946 (c)) — so `no_scale` says only
 * what is true.
 */
export const EMPTY_QUEUE_SENTENCE: Record<EmptyQueueReason, string> = {
  no_codes: 'There are no codes to rate yet.',
  no_scale: 'No code in use declares a rating scale yet.',
  all_rated: 'Every coded passage that has a rating scale has been rated.',
  unknown: 'Nothing is waiting to be rated.',
}
