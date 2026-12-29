import { Plus } from 'lucide-react'

/** What Enter does with the name typed in a Codes panel's box. */
export type TypedCodeAct =
  | { kind: 'none' }
  | { kind: 'apply' | 'applied' | 'create'; name: string }

/**
 * The line under a Codes panel's box: what Enter will do, and the way to make a new code when
 * Enter will not (#2061). The button appears only beside a match; with none, Enter creates.
 */
export function TypedCodeHint({ act, newName, onCreate }: {
  act: TypedCodeAct
  /** The typed name when it is no code's yet; null when it cannot be created. */
  newName: string | null
  onCreate: () => void
}) {
  return (
    <>
      <div aria-live="polite">
        {act.kind !== 'none' && (
          <p className="mt-1 break-words text-xs text-mm-blue-text">
            {act.kind === 'applied'
              ? <>“{act.name}” is already applied</>
              : (
                <>
                  <kbd className="px-1 py-0.5 bg-mm-bg border border-mm-border-medium rounded text-[10px] font-mono">Enter</kbd>
                  {act.kind === 'apply' ? ' to apply “' : ' to create “'}{act.name}”
                </>
              )}
          </p>
        )}
      </div>
      {newName && act.kind !== 'create' && (
        <button
          type="button"
          onClick={onCreate}
          className="mt-1 flex w-full min-h-6 items-center gap-1.5 rounded px-1 text-left text-xs text-mm-text-secondary hover:bg-mm-surface-hover hover:text-mm-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Plus className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span className="min-w-0 truncate">Create “{newName}”</span>
        </button>
      )}
    </>
  )
}
