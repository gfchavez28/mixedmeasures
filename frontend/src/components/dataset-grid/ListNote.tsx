/**
 * What the grid says about its list, beside the count (#1627, D441): that another is being made, or
 * that something changed since this one was, with the way to make it again.
 *
 * The sentence is a live region that stays mounted; *Update* sits beside it, not in it. It gives up its
 * words as the window narrows (at 640 px there is room for *Update* alone), and they stay in its title.
 */
import { useEffect, useState } from 'react'

/** A list made quicker than this is there before a word about it could be read. */
const SAY_SO_AFTER_MS = 400

export default function ListNote({ making, changed, onUpdate }: {
  /** What is being done while another list is made (*Sorting…*), or null. */
  making: string | null
  /** Records saved since the list was made, and whether a whole variable was. */
  changed: { records: number; variable: boolean }
  onUpdate: () => void
}) {
  const [slow, setSlow] = useState(false)
  const busy = making !== null
  useEffect(() => {
    if (!busy) return
    const timer = setTimeout(() => setSlow(true), SAY_SO_AFTER_MS)
    return () => { clearTimeout(timer); setSlow(false) }
  }, [busy])

  const anything = changed.records > 0 || changed.variable
  const what = changed.variable ? 'Changed' : `${changed.records.toLocaleString()} changed`
  const since = ' since this list was made'
  return (
    <span className="flex items-baseline gap-1 text-xs text-mm-text-muted min-w-0">
      <span role="status" className="truncate min-w-0">
        {busy && slow ? making : anything && (
          <span className="sr-only md:not-sr-only">{what}<span className="sr-only lg:not-sr-only">{since}</span></span>
        )}
      </span>
      {/* Stays until the new list is there: gone at the press, it would take the keyboard with it. */}
      {anything && (
        <>
          <span aria-hidden="true" className="hidden md:inline">·</span>
          <button
            type="button"
            onClick={() => { if (!busy) onUpdate() }}
            aria-disabled={busy || undefined}
            title={`${what}${since}. Make it again with the records as they are now.`}
            className="shrink-0 rounded text-mm-blue-text underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Update
          </button>
        </>
      )}
    </span>
  )
}
