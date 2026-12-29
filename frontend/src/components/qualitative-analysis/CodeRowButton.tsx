import type { ReactNode } from 'react'
import { FOCUS_RING } from '@/lib/selection'

/**
 * The code's name in a table whose ROW opens that code on a click: a button, so the keyboard can too
 * (#2272 b; WCAG 2.1.1). Two tables: the group comparison and the code summary.
 *
 * ⚠️ **It has no handler of its own, on purpose.** Its press is a click, the row hears it, and the row acts.
 * With one here as well, every press acted twice. So it belongs only inside a row whose `onClick` opens the
 * code, and only where that row has something to open: on a Canvas neither table is given a handler, and a
 * button there would be a Tab stop that does nothing (#933).
 */
export default function CodeRowButton({ children }: { children: ReactNode }) {
  return (
    <button type="button" className={`cursor-pointer rounded-sm text-left hover:underline ${FOCUS_RING}`}>
      {children}
    </button>
  )
}
