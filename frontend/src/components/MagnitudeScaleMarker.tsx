import { Gauge } from 'lucide-react'
import { cn } from '@/lib/utils'
import { ratingScaleWords, scaleRange, type MagnitudeScale } from '@/lib/magnitude'

/**
 * #1947 — the mark a LIST of codes puts beside a code that carries a rating
 * scale: the gauge the code's menu already uses for *Add rating scale*, and the
 * range (*1–3*). Decided on pictures 2026-12-11d, option (ii), over the chip's
 * dashed bar (an underline at this size) and the range alone. Before it, a code
 * row read only its name, its shortcut and the applied dot, while the same
 * code's chip on a turn carried a rating badge and a meter.
 *
 * - The drawing is `aria-hidden`; the fact is words (§10: a drawing announces
 *   nothing, and "1–3" aloud is "one three"). A row NAMED by its content gets
 *   them as `sr-only` text here; a row named by an `aria-label` (Text Coding's
 *   options) puts `ratingScaleWords` in that label and passes
 *   `announce={false}`, so the words are not carried twice.
 * - The words end with a comma, so the number a row prints next (a shortcut,
 *   a count) is not read into the range.
 * - ⚠️ The space before the words is rendered BEFORE the marker, a sibling of
 *   the row's name: name computation drops a space at an element's edge
 *   (#1130), and the first build's space inside the marker was dropped the same
 *   way. Between a flex row's items it draws nothing.
 * - `shrink-0` and one line of `text-[11px]`: it must not grow the row (§10,
 *   the chip's meter is inset for the same reason). Placed after the name,
 *   whose `truncate` gives way first.
 * - Renders NOTHING without a scale — a list says what IS declared.
 */
export default function MagnitudeScaleMarker({
  scale, announce = true, className,
}: {
  scale: MagnitudeScale | null | undefined
  announce?: boolean
  className?: string
}) {
  if (!scale) return null
  return (
    <>
      {/* The space between the row's name and the words: a sibling of BOTH, at
          the row's level. Inside the marker it sat at the marker's edge and name
          computation trimmed it ("Training adequacyrating scale …" — measured in
          this file's test before the move). In a flex row it draws nothing. */}
      {announce && ' '}
      <span
        data-scale-marker
        className={cn('inline-flex items-center shrink-0 text-[11px] leading-none text-mm-text-muted tabular-nums', className)}
      >
        <span aria-hidden="true" className="inline-flex items-center gap-0.5">
          <Gauge className="w-3 h-3" />
          {scaleRange(scale)}
        </span>
        {announce && (
          // The comma: every row that mounts this prints a number after it (a
          // shortcut, a count), and "1 to 3 3.1" runs the two together.
          <span className="sr-only">{`${ratingScaleWords(scale)},`}</span>
        )}
      </span>
    </>
  )
}
