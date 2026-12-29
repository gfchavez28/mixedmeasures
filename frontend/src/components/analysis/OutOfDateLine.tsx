import { useEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { OUT_OF_DATE_DOT_COLOR } from '@/components/OutOfDateDot'
import { useMainContentLanding } from '@/hooks/useMainContentLanding'
import { MODE_DISABLED_CLASS } from '@/lib/mode-disabled'

interface OutOfDateLineProps {
  /** Begins "Out of date:", so the dot beside it can stay decorative. */
  sentence: string
  action: string
  busyAction: string
  busy: boolean
  onAction: () => void
}

/**
 * The amber line beside a result that was worked out from something since changed, with the one
 * action that brings it up to date: the scale scores' recompute (`StaleScaleScoresNotice`, #1176)
 * and the participant table's refresh (`ParticipantTableOutOfDateNotice`, #2036).
 *
 * The caller renders it only while the result says so, so a successful action UNMOUNTS it (the
 * result asked again no longer says so), taking the focused button with it (#955 b). Focus then
 * lands on the layout's main content — the app's one answer for a control that disappears
 * (`useMainContentLanding`) — but only after a press here, and only when focus was actually lost.
 */
export default function OutOfDateLine({ sentence, action, busyAction, busy, onAction }: OutOfDateLineProps) {
  const landing = useMainContentLanding()
  const pressedRef = useRef(false)

  useEffect(() => () => {
    if (!pressedRef.current) return
    const active = document.activeElement
    if (active == null || active === document.body || !active.isConnected) landing.current?.focus()
  }, [landing])

  return (
    <div className="my-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2 rounded-md bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-xs">
      {/* Decorative: the sentence says "Out of date" in words, and an
          `OutOfDateDot`'s name beside it would be read twice. */}
      <span aria-hidden="true" className={`w-2 h-2 shrink-0 rounded-full ${OUT_OF_DATE_DOT_COLOR}`} />
      <span className="min-w-0 flex-1">{sentence}</span>
      {/* Busy is `aria-disabled` + a guard, never `disabled`: Chrome blurs a
          focused button that becomes disabled (#959). */}
      <Button
        size="sm"
        variant="outline"
        className={`h-7 text-xs ${MODE_DISABLED_CLASS}`}
        aria-disabled={busy || undefined}
        onClick={() => {
          if (busy) return
          pressedRef.current = true
          onAction()
        }}
      >
        {busy ? busyAction : action}
      </Button>
    </div>
  )
}
