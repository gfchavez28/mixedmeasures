import type { GroupComparisonResponse } from '@/lib/api'
import { comparisonListNote } from '@/lib/group-comparison-display'
import { excludedGroupsSentence } from '@/lib/groupings-tried'
import type { NotePart } from '@/lib/list-correction'
import { recordsLeftOutNote } from '@/lib/records-left-out'

/**
 * #1859 (D413) — the sentences saying what a group comparison's stars read, from the
 * payload's stated `correction` and `family_size`.
 *
 * ⚠️ It belongs INSIDE every picture that shows a star: a Word file prints a chart's image
 * and not its note, and a box or Q–Q plot is exported one variable at a time. So the page
 * gives each of those panels `part="basis"` and says `part="rest"` once under them, and the
 * Canvas, whose picture holds every panel, says it all once.
 *
 * #1607 session E: `excluded` (the groups the researcher left out) is about THIS result, so it is in
 * every picture with the basis; `tried` (the visit's line, `lib/groupings-tried.ts`) is about the
 * whole visit, so it is said with the rest.
 */
export default function ComparisonMethodNote({ comparison, part, tested = true, excluded, tried }: {
  comparison: Pick<GroupComparisonResponse, 'correction' | 'family_size' | 'rows' | 'left_out'>
  part?: NotePart
  /** Whether this picture shows a test, so a star to explain. */
  tested?: boolean
  /** The groups left out by choice (*Exclude Groups*), by name. */
  excluded?: readonly string[]
  /** The groupings-tried line, already worded (the page's or a saved chart's). */
  tried?: string | null
}) {
  // Row 62 (3b): who is in no group decides what every mean and star here is about, so it is in
  // every picture, a box plot of one variable included, whether or not its test ran.
  const leftOut = part === 'rest' ? null : recordsLeftOutNote(comparison.left_out)
  const leftOutByChoice = part === 'rest' ? null : excludedGroupsSentence(excluded)
  const note = tested ? comparisonListNote(comparison, part) : null
  const visit = part === 'basis' ? null : tried ?? null
  if (!leftOut && !leftOutByChoice && !note && !visit) return null
  return (
    <div className="mt-2 max-w-prose space-y-1 text-[11px] text-mm-text-faint">
      {leftOut && <p data-testid="records-left-out">{leftOut}</p>}
      {leftOutByChoice && <p data-testid="groups-left-out">{leftOutByChoice}</p>}
      {note && <p data-testid="comparison-method-note">{note}</p>}
      {visit && <p data-testid="groupings-tried">{visit}</p>}
    </div>
  )
}
