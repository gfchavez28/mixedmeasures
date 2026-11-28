import type { ElementType } from 'react'

interface OptionUnavailableProps {
  icon: ElementType
  /** The row's own label, as `OptionRow` would show it. */
  label: string
  /** Why the row cannot act in this state — `chart-data.ts::getOptionNotes`' sentence. */
  reason: string
}

/**
 * #1757 / #1737 — a chart-options row that is offered but cannot act in the
 * figure's current state (one variable under *Variable sort*, a Group by under
 * *Line overlay*, a log scale under *Axis range*).
 *
 * 🔴 **It is TEXT, never a control.** A disabled or `aria-disabled` control that
 * does nothing is the class #1757 removes (`frontend-a11y.md` *A control that
 * cannot act must not be a control*); a native-disabled Radix `Select` also
 * leaves the tab order, so a keyboard user would never meet the reason. A row of
 * plain text costs no tab stop and is read in browse mode as label then reason.
 * It renders the same row shape as `OptionRow` so the panel does not jump when a
 * row turns into its sentence. Every sentence comes from `getOptionNotes`, so a
 * row's reason is decided in one place.
 */
export default function OptionUnavailable({ icon: Icon, label, reason }: OptionUnavailableProps) {
  return (
    <div className="flex items-center justify-between gap-2" data-option-unavailable="">
      <span className="flex items-center gap-1.5 text-xs text-mm-text-secondary shrink-0">
        <Icon className="w-3.5 h-3.5 text-mm-text-faint" aria-hidden="true" />
        {label}
      </span>
      {/* The separating space is a text node, never inside a span (#908 / #1130). */}
      {' '}
      <span className="flex-1 min-w-0 max-w-[180px] text-[11px] leading-snug text-mm-text-muted text-right">
        {reason}
      </span>
    </div>
  )
}
