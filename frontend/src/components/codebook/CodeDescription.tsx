import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { FOCUS_RING } from '@/lib/selection'

/** Descriptions typed and not saved, by code (ids are never reissued, #1639). The PAGE holds it: the panel goes
 *  whenever nothing is selected. */
export type DescriptionDrafts = Map<number, string>

/**
 * A code's description in the Codebook page's panel: a button, and the box it opens (#2272 a).
 *
 * 🔴 **Mount it with `key={code.id}` (#2274).** The panel outlives the code it shows, and one box for all of them
 * kept the words typed for one code over the next, where *Save* wrote them. Words typed and not saved wait for
 * their own code instead, as a person's memo box keeps its (#2231).
 */
export default function CodeDescription({ codeId, description, drafts, onSave }: {
  codeId: number
  description: string | null
  drafts: DescriptionDrafts
  onSave: (description: string | null) => void
}) {
  const stored = description || ''
  /** What the box holds; null while it is closed. */
  const [words, setWords] = useState<string | null>(() => drafts.get(codeId) ?? null)
  /** A box that comes back with its words takes no focus: the keyboard is where the code was chosen. */
  const [openedHere, setOpenedHere] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)

  /** *Save* and *Cancel* go with the box they close, so the keyboard goes back to what opened it (#955 b). */
  const close = () => {
    drafts.delete(codeId)
    flushSync(() => setWords(null))
    buttonRef.current?.focus()
  }

  if (words === null) {
    return (
      <button
        type="button"
        ref={buttonRef}
        className={`block w-[calc(100%+0.75rem)] text-left text-xs cursor-pointer rounded px-1.5 py-1 -mx-1.5 hover:bg-mm-surface-hover transition-colors ${FOCUS_RING} ${
          stored ? 'text-mm-text' : 'text-mm-text-faint italic'
        }`}
        title={stored ? 'Click to edit description' : undefined}
        onClick={() => {
          setOpenedHere(true)
          setWords(stored)
        }}
      >
        {stored || 'Click to add description...'}
      </button>
    )
  }

  return (
    <div className="space-y-1.5">
      <textarea
        value={words}
        onChange={e => {
          setWords(e.target.value)
          // A box opened and left as it was is not kept open.
          if (e.target.value === stored) drafts.delete(codeId)
          else drafts.set(codeId, e.target.value)
        }}
        aria-label="Code description"
        className="w-full text-xs rounded-md border border-mm-border-subtle bg-mm-bg text-mm-text p-2 focus:outline-none focus:ring-1 focus:ring-mm-blue/50 resize-y min-h-[60px]"
        placeholder="Add a description..."
        autoFocus={openedHere}
      />
      <div className="flex gap-1.5">
        <button
          onClick={() => {
            onSave(words || null)
            close()
          }}
          className="text-[11px] px-2 py-0.5 rounded bg-mm-blue-fill text-mm-on-fill hover:bg-mm-blue-fill/90"
        >
          Save
        </button>
        <button
          onClick={close}
          className="text-[11px] px-2 py-0.5 rounded text-mm-text-muted hover:text-mm-text-secondary"
        >
          Cancel
        </button>
      </div>
    </div>
  )
}
