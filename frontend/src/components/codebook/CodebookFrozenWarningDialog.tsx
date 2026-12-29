import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import type { CodebookChange } from '@/lib/codebook-guard'

interface Props {
  open: boolean
  change: CodebookChange
  onProceed: () => void
  onCancel: () => void
  /** The warning has gone from the screen: what was accepted starts now (`useFreezeGuard`). */
  onClosed: () => void
}

/**
 * What each change means for copies already sent out. One sentence covered all three until
 * codes could be renamed (#1774), and it was untrue of a rename: a merge matches a code by its
 * identity, never its name (`test_code_rename_delete_2061.py` merges an old copy after each).
 */
const WHAT_IT_MEANS: Record<CodebookChange, string> = {
  add: 'This will add to the frozen codebook. If you’ve given copies to co-coders, codes that '
    + 'only one of you has will need matching up when you merge their work.',
  rename: 'This will change the frozen codebook. Copies you’ve given to co-coders keep the old '
    + 'name. Their coding still joins this code when you merge, and the code keeps the name it '
    + 'has in the project you merge into.',
  remove: 'This will change the frozen codebook. If a copy you’ve given to a co-coder still has '
    + 'the code, you will be asked what to do with it when you merge their work.',
}

/**
 * Track J · J3-1: shown when a researcher adds, renames or deletes a code while the codebook
 * is frozen. Soft lock: "Proceed anyway" is allowed. Mounted once, by `CodebookGuardProvider`.
 */
export default function CodebookFrozenWarningDialog({ open, change, onProceed, onCancel, onClosed }: Props) {
  return (
    <AlertDialog open={open} onOpenChange={(o) => { if (!o) onCancel() }}>
      <AlertDialogContent onCloseAutoFocus={onClosed}>
        <AlertDialogHeader>
          <AlertDialogTitle>Your codebook is frozen</AlertDialogTitle>
          <AlertDialogDescription>
            {WHAT_IT_MEANS[change]} To stop seeing this, unfreeze the codebook first.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={onCancel}>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onProceed}>Proceed anyway</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
