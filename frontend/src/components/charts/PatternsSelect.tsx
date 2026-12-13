/**
 * The *Patterns* option's control — Off · With color · Black and white — drawn beside each of the
 * three palette controls (Chart Options, the Comparisons *Appearance* section, the qualitative
 * comparison's options), so the three cannot word or order it differently. Each site wraps it in
 * its own row and label, as it does its palette.
 *
 * `withColorUnavailable` greys *With color* out with its reason where it would draw nothing
 * different (a dumbbell: each group is named on its own line, and a dot has no fill to pattern),
 * as *Most common first* is greyed out on an ordinal scale (#1737). Radix leaves a disabled item
 * out of arrow-key navigation, so when the CURRENT value is the withheld one the trigger says why
 * too (`aria-describedby` — the sentence is rendered by the site, outside its row's `<label>`).
 */
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { PATTERN_MODES, PATTERN_MODE_LABELS, toPatternMode, type PatternMode } from '@/lib/chart-fills'

/** Why *With color* is greyed out on a dumbbell (said inside the item). */
export const DUMBBELL_WITH_COLOR_NOTE = 'each group has its own line'

/** The same reason, said on the trigger when *With color* is the current value. */
export const DUMBBELL_WITH_COLOR_SENTENCE =
  `With color draws nothing different on a dumbbell: ${DUMBBELL_WITH_COLOR_NOTE}, and a dot has no fill to pattern.`

export function PatternsSelect({
  value,
  onChange,
  withColorUnavailable = null,
  describedBy,
  triggerId,
  triggerClassName = 'h-7 text-xs',
}: {
  value: PatternMode | string | null | undefined
  onChange: (mode: PatternMode) => void
  /** The short reason *With color* is greyed out here, or `null` where it draws. */
  withColorUnavailable?: string | null
  /** The id of the withheld sentence, when the current value is the withheld one. */
  describedBy?: string
  triggerId?: string
  triggerClassName?: string
}) {
  return (
    <Select value={toPatternMode(value)} onValueChange={v => onChange(toPatternMode(v))}>
      <SelectTrigger id={triggerId} className={triggerClassName} aria-describedby={describedBy}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {PATTERN_MODES.map(mode => {
          const blocked = mode === 'color' && withColorUnavailable != null
          return (
            <SelectItem key={mode} value={mode} disabled={blocked}>
              {PATTERN_MODE_LABELS[mode]}
              {blocked && <span className="text-mm-text-faint"> — {withColorUnavailable}</span>}
            </SelectItem>
          )
        })}
      </SelectContent>
    </Select>
  )
}
