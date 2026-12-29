import { useId, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useProjectCodeNames } from '@/hooks/useProjectCodeNames'
import { codesApi } from '@/lib/api'
import { saveFailureMessage } from '@/lib/api/error-utils'
import { findCodeByName } from '@/lib/code-name'
import { invalidateAfterCodeChange } from '@/lib/codebook-cache'
import { reportsItsOwnFailure } from '@/lib/query-client'

/**
 * Rename a code (#1774) — the one dialog behind every door: the Codes panel's *Options*, the
 * codebook side panel, and the Codebook page's panel and right-click menu.
 *
 * Mount it only while a code is being renamed. The door asks `useCodebookGuard` first.
 */
export default function RenameCodeDialog({ projectId, code, onClose }: {
  projectId: number
  code: { id: number; name: string }
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [name, setName] = useState(code.name)
  const fieldId = useId()
  const problemId = useId()

  // The hint is advisory, as on every surface that asks it; the server's 409 is the guard. The
  // code itself is left out, so a change of capitals is not refused as its own duplicate.
  const { codes } = useProjectCodeNames(projectId)
  const taken = findCodeByName(codes.filter(c => c.id !== code.id), name)

  const rename = useMutation({
    mutationFn: (next: string) => codesApi.update(projectId, code.id, { name: next }),
    onSuccess: (saved) => {
      invalidateAfterCodeChange(queryClient, projectId)
      toast.success(`Renamed “${code.name}” to “${saved.name}”`)
      onClose()
    },
    onError: reportsItsOwnFailure,  // said under the field, beside the name to change
  })

  const trimmed = name.trim()
  const problem = trimmed && taken
    ? `A code named “${taken.name}” already exists.`
    : rename.isError ? saveFailureMessage(rename.error) : null

  const submit = () => {
    if (!trimmed || taken || rename.isPending) return
    if (trimmed === code.name) onClose()
    else rename.mutate(trimmed)
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !rename.isPending) onClose() }}>
      {/* A portal's clicks and keys still reach its React ancestors: a code row, or a card. */}
      <DialogContent className="sm:max-w-md" onClick={(e: React.MouseEvent) => e.stopPropagation()}>
        <DialogHeader>
          <DialogTitle>Rename code</DialogTitle>
          <DialogDescription>
            Everything already coded with it stays coded, under the new name.
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-1.5" onSubmit={(e) => { e.preventDefault(); submit() }}>
          <Label htmlFor={fieldId}>Name</Label>
          <Input
            id={fieldId}
            value={name}
            onChange={(e) => { setName(e.target.value); rename.reset() }}
            onFocus={(e) => e.target.select()}
            maxLength={255}
            autoComplete="off"
            autoFocus
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? problemId : undefined}
          />
          <div aria-live="polite">
            {problem && <p id={problemId} className="text-xs text-mm-text-secondary">{problem}</p>}
          </div>
          <DialogFooter className="pt-2">
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button
              type="submit"
              disabled={!trimmed || !!taken}
              aria-disabled={rename.isPending || undefined}
              aria-busy={rename.isPending || undefined}
            >
              {rename.isPending ? 'Renaming…' : 'Rename'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
