import { useId, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { materialsApi, type MaterialResponse } from '@/lib/api'
import { saveFailureMessage } from '@/lib/api/error-utils'
import { reportsItsOwnFailure } from '@/lib/query-client'

/**
 * Rename a saved chart or analysis (#2282) — the one window behind *Rename* under *Materials*, on the
 * Quantitative and the Qualitative page. Both asked through the browser's own `prompt`, which Electron
 * does not have (it throws), so in the desktop app nothing opened and nothing was said.
 *
 * Mount it only while one is being renamed, BESIDE the row's context menu and not inside its trigger: a
 * portal's events still reach its React ancestors.
 */
export default function RenameMaterialDialog({ projectId, material, onClose }: {
  projectId: number
  material: Pick<MaterialResponse, 'id' | 'collection_id' | 'custom_name' | 'auto_name'>
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [name, setName] = useState(material.custom_name || material.auto_name)
  const fieldId = useId()
  const problemId = useId()

  const rename = useMutation({
    mutationFn: (next: string | null) =>
      materialsApi.updateMaterial(projectId, material.collection_id, material.id, { custom_name: next }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['material-collection-detail', projectId] })
      queryClient.invalidateQueries({ queryKey: ['materials-all', projectId] })
      onClose()
    },
    onError: reportsItsOwnFailure,  // said under the field, beside the name to change
  })
  const problem = rename.isError ? saveFailureMessage(rename.error) : null

  const submit = () => {
    if (rename.isPending) return
    const trimmed = name.trim()
    // The app's own name is never stored as the researcher's: it follows its dataset (#2248), and a
    // copy of it kept here would stop following.
    const next = trimmed && trimmed !== material.auto_name ? trimmed : null
    if (next === (material.custom_name || null)) onClose()
    else rename.mutate(next)
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !rename.isPending) onClose() }}>
      <DialogContent className="sm:max-w-md" onClick={(e: React.MouseEvent) => e.stopPropagation()}>
        <DialogHeader>
          <DialogTitle>Rename</DialogTitle>
          <DialogDescription>
            Leave it empty to go back to the name the app gives. A copy already on a Canvas keeps its title.
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-1.5" onSubmit={(e) => { e.preventDefault(); submit() }}>
          <Label htmlFor={fieldId}>Name</Label>
          <Input
            id={fieldId}
            value={name}
            onChange={(e) => { setName(e.target.value); rename.reset() }}
            onFocus={(e) => e.target.select()}
            placeholder={material.auto_name}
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
