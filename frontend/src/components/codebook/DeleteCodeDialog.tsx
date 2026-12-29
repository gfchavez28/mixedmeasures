import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { codesApi } from '@/lib/api'
import { isServerRefusal, saveFailureMessage } from '@/lib/api/error-utils'
import { invalidateAfterCodeChange } from '@/lib/codebook-cache'
import { reportsItsOwnFailure } from '@/lib/query-client'

/**
 * Delete a code nobody has used (#2061) — the one dialog behind every door.
 *
 * A door offers it where the code's own count is 0 (`offersDelete`), and that count is only
 * the coding on screen. The server knows the rest (a memo, a code set, a saved chart), so its
 * refusal is an ordinary answer: said here, in its own words, with nothing left to press.
 */
export default function DeleteCodeDialog({ projectId, code, onClose, onDeleted }: {
  projectId: number
  code: { id: number; name: string }
  onClose: () => void
  onDeleted?: () => void
}) {
  const queryClient = useQueryClient()
  const remove = useMutation({
    mutationFn: () => codesApi.delete(projectId, code.id),
    onSuccess: () => {
      invalidateAfterCodeChange(queryClient, projectId)
      toast.success(`Deleted “${code.name}”`)
      onDeleted?.()
      onClose()
    },
    onError: reportsItsOwnFailure,
  })

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => { if (!open) onClose() }}
      title={`Delete “${code.name}”?`}
      description={remove.isError
        ? saveFailureMessage(remove.error)
        : 'Only a code that nothing uses can be deleted. This cannot be undone.'}
      onConfirm={() => remove.mutate()}
      loading={remove.isPending}
      // A refusal stands; a request that got no answer may be tried again.
      confirmBlockedReason={isServerRefusal(remove.error) ? 'the code is in use' : null}
    />
  )
}
