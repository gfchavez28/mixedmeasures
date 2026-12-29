import { useId, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useWithdrawnIdentifierConfirm } from '@/hooks/useWithdrawnIdentifierConfirm'
import { serverDetailMessage, speakersApi } from '@/lib/api'
import type { CreatedSpeaker } from '@/lib/api/speakers'
import { invalidateAfterParticipantLinkChange } from '@/lib/participant-link-cache'
import { reportsItsOwnFailure } from '@/lib/query-client'
import { WITHDRAWN_SPEAKER_WORDING, createConfirmingWithdrawn } from '@/lib/withdrawn-identifier'

/**
 * *New speaker…*, from a turn's list of speakers (#2053).
 *
 * The list offered only speakers the project already had, so a transcript without names left
 * nobody to choose in a first project — the way on that the import page itself describes.
 *
 * The SERVER decides who they are (the import's own rule: the participant whose ID this is,
 * else a new one) and refuses a name already in the list; this dialog repeats neither rule.
 * `onCreated` gives the turn to them, as the caller's own undoable step: undoing that puts the
 * turn's speaker back and leaves the new one in the list.
 *
 * ⚠️ Key it on the turn, so each opening starts empty.
 */
export default function NewSpeakerDialog({ projectId, open, onClose, onCreated }: {
  projectId: number
  open: boolean
  onClose: () => void
  onCreated: (speaker: CreatedSpeaker) => void
}) {
  const queryClient = useQueryClient()
  const { ask, dialog: withdrawnDialog } = useWithdrawnIdentifierConfirm()
  const id = useId()
  const [name, setName] = useState('')
  const [isFacilitator, setIsFacilitator] = useState(false)

  const create = useMutation({
    mutationFn: () => createConfirmingWithdrawn(
      (confirm) => speakersApi.create(projectId, {
        name: name.trim(),
        is_facilitator: isFacilitator,
        ...(confirm ? { confirm_withdrawn: true } : {}),
      }),
      (sentence) => ask(sentence, WITHDRAWN_SPEAKER_WORDING),
    ),
    onSuccess: (created) => {
      if (created === null) return  // they declined: nothing was written, and the form stays as typed
      void queryClient.invalidateQueries({ queryKey: ['speakers', projectId] })
      if (created.participant_id !== null) void invalidateAfterParticipantLinkChange(queryClient, projectId)
      onCreated(created)
      onClose()
    },
    onError: reportsItsOwnFailure,  // said under the field
  })

  const failure = create.isError
    ? serverDetailMessage(create.error) ?? 'The speaker could not be added. Nothing was changed.'
    : null

  return (
    <>
      <Dialog open={open} onOpenChange={(next) => { if (!next && !create.isPending) onClose() }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>New speaker</DialogTitle>
            <DialogDescription>
              They are added to the project and given to this turn. To use someone from the
              Participants page, type their ID.
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault()
              if (name.trim() && !create.isPending) create.mutate()
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-name`}>Name or ID</Label>
              <Input
                id={`${id}-name`}
                autoFocus
                autoComplete="off"
                maxLength={100}
                value={name}
                onChange={(e) => { setName(e.target.value); if (create.isError) create.reset() }}
                aria-invalid={failure ? true : undefined}
                aria-describedby={failure ? `${id}-failure` : undefined}
              />
              {failure && (
                <p id={`${id}-failure`} role="alert" className="text-sm text-red-600 dark:text-red-400">
                  {failure}
                </p>
              )}
            </div>
            <div className="flex items-start gap-2">
              <Checkbox
                id={`${id}-facilitator`}
                className="mt-0.5"
                checked={isFacilitator}
                onCheckedChange={(checked) => setIsFacilitator(checked === true)}
              />
              <Label htmlFor={`${id}-facilitator`} className="font-normal leading-snug">
                Facilitator (excluded from analysis by default)
              </Label>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => { if (!create.isPending) onClose() }}>
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={!name.trim()}
                aria-disabled={create.isPending || undefined}
                aria-busy={create.isPending || undefined}
                className="aria-busy:cursor-wait aria-busy:opacity-50"
              >
                {create.isPending ? 'Adding…' : 'Add speaker'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {withdrawnDialog}
    </>
  )
}
