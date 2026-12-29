import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useBlindScope } from '@/hooks/useBlindScope'
import { datasetsApi, extractApiError } from '@/lib/api'
import { invalidateAfterParticipantTableRefresh } from '@/lib/dataset-cache'
import { refreshToastText } from '@/lib/magnitude-rollup-basis'

/**
 * Refresh the participant table from the current coding — the ONE mutation behind the Data view's
 * *Refresh* and #2036's line beside an out-of-date result, so both ask the same thing, say the
 * same thing and refresh the same results (`invalidateAfterParticipantTableRefresh`).
 *
 * Who is fully coded is colleagues' progress, so it is asked for only while nothing is withheld,
 * and before blind mode settles nothing is (fail closed): the rule is the page's blind scope
 * (`useBlindScope`), never a lead's coder filter. `onRefreshed` is for a result no query holds
 * (the Quantitative page's charts are computed on request, not cached).
 */
export function useRefreshParticipantTable(pid: number, onRefreshed?: () => void) {
  const queryClient = useQueryClient()
  const { coderScope, scopeReady } = useBlindScope(pid)
  return useMutation({
    mutationFn: () => datasetsApi.refreshParticipantsDataset(pid, scopeReady && coderScope === undefined),
    onSuccess: (report) => {
      invalidateAfterParticipantTableRefresh(queryClient, pid)
      onRefreshed?.()
      // Row 45's Decision 4 obliges the rollup to SAY what it excluded, and a disclosure that
      // reaches no surface discharges nothing — so the counts ride the toast. #1675 D360: while
      // withholding (or before blind mode settles) the every-coder counts are not said.
      toast.success(refreshToastText(report, coderScope !== undefined || !scopeReady))
    },
    onError: (err: Error) => toast.error(extractApiError(err, 'Could not refresh the participant table')),
  })
}
