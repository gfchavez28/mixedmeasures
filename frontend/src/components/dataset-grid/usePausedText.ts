/**
 * A box whose words go into the address after a pause (#1627): the grid's find box, and a filter's
 * *from*, *to* and *contains*. The box keeps its own text (`url-state.md` §2) and reads the address back
 * only at a location it did not make: Back, a link, *Clear all*.
 */
import { useCallback, useEffect, useReducer, useState } from 'react'
import { useLocation } from 'react-router'
import { searchBoxReducer } from '@/hooks/useCodebookState'

/** A pause in typing that asks. */
export const PAUSE_MS = 300

export function usePausedText(applied: string, onApply: (text: string) => void) {
  const { key: at } = useLocation()
  const [box, dispatch] = useReducer(searchBoxReducer, { text: applied, writes: [] })
  const [seenAt, setSeenAt] = useState(at)
  if (at !== seenAt) {
    setSeenAt(at)
    dispatch({ type: 'location', urlSearch: applied })
  }
  const { text } = box
  const onText = useCallback((value: string) => dispatch({ type: 'typed', value }), [])
  /** Asks at once: for Enter, Escape, and the keyboard leaving the box. */
  const now = useCallback(() => { if (text !== applied) onApply(text) }, [text, applied, onApply])
  useEffect(() => {
    const timer = setTimeout(now, PAUSE_MS)
    return () => clearTimeout(timer)
  }, [now])
  return { text, onText, now }
}
