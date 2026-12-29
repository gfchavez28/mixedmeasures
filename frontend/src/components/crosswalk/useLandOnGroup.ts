import { useEffect, useState } from 'react'

/**
 * Moves the focus to a group that was just made, once the grid draws it: when
 * the server answers, the list with the new group in it has still to come, and
 * the control that made it (a suggestion, *Add…*) is gone by then. `Bracket`
 * carries the test id and `tabIndex={-1}` for this (F5).
 */
export function useLandOnGroup(groupIds: number[]): (groupId: number) => void {
  const [wanted, setWanted] = useState<number | null>(null)
  useEffect(() => {
    if (wanted == null || !groupIds.includes(wanted)) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one landing per group made; consumed by the commit that drew it
    setWanted(null)
    document
      .querySelector<HTMLElement>(`[data-testid="crosswalk-bracket-${wanted}"]`)
      ?.focus()
  }, [wanted, groupIds])
  return setWanted
}
