import type { MouseEvent } from 'react'
import { modeDisabledProps, type ModeDisabledProps } from '@/lib/mode-disabled'
import type { MagnitudeScale } from '@/lib/magnitude'

/**
 * #1946 — the doors that open `MagnitudeScaleDialog` from the Codebook (its
 * page's code panel and the slide-out's rows), decided here once so the two
 * cannot drift from each other or from the server.
 *
 * Mirrors `services/magnitude.py::scale_refusal`, which refuses a scale for two
 * unrelated reasons, and the two take the two arms `lib/mode-disabled.ts` exists
 * for:
 * - **universal** — the 0/1 row marks artifacts and is excluded from every
 *   coded count and reliability figure, and nothing the researcher does changes
 *   that. The door is ABSENT (`offersScaleDoor`): a permanently dead control
 *   teaches nothing and costs a tab stop per row.
 * - **inactive** — the researcher can reactivate the code, and the Codebook
 *   lists inactive codes beside the control that does it. The door is
 *   mode-disabled with that remedy in its name (#754), and its click guard is
 *   what keeps it from opening a dialog whose save the server refuses (#806).
 *
 * The workbench's own door, the Codes panel's Options menu, lists ACTIVE codes
 * only, which is why it gates on `!is_universal` alone.
 */
interface ScaleDoorCode {
  name: string
  is_universal: boolean
  is_active: boolean
  magnitude_scale?: MagnitudeScale | null
}

export function offersScaleDoor(code: Pick<ScaleDoorCode, 'is_universal'>): boolean {
  return !code.is_universal
}

/** Completes either verb: *Add rating scale for X — reactivate the code first*. */
export const SCALE_DOOR_INACTIVE_REASON = 'reactivate the code first'

/** The door's words: *Add rating scale* / *Edit rating scale*, as the Options menu says. */
export function scaleDoorVerb(code: Pick<ScaleDoorCode, 'magnitude_scale'>): string {
  return code.magnitude_scale ? 'Edit rating scale' : 'Add rating scale'
}

export function scaleDoorProps<E extends Element>(
  code: ScaleDoorCode,
  onOpen: (event: MouseEvent<E>) => void,
): ModeDisabledProps<E> {
  return modeDisabledProps<E>({
    label: `${scaleDoorVerb(code)} for ${code.name}`,
    blockedReason: code.is_active ? null : SCALE_DOOR_INACTIVE_REASON,
    onActivate: onOpen,
  })
}
