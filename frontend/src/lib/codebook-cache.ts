import type { QueryClient } from '@tanstack/react-query'
import { invalidateDerivedCounts } from './coding-cache'
import { invalidateAfterCodeVariables } from './dataset-cache'

/**
 * A code was renamed or deleted (#1774, #2061).
 *
 * A name reaches further than a colour: every analysis table and saved chart carries it, and
 * since #924 so do the participant table's columns about that code, which the survey pages
 * list. The coding pages need nothing of their own: they draw a code from the `codes` list by
 * its id.
 */
export function invalidateAfterCodeChange(qc: QueryClient, projectId: number | string): void {
  for (const root of ['codes', 'categories', 'code-sets']) {
    qc.invalidateQueries({ queryKey: [root, projectId] })
  }
  invalidateDerivedCounts(qc, projectId, { metrics: true })
  invalidateAfterCodeVariables(qc, projectId)
}
