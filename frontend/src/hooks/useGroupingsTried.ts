import { useEffect, useSyncExternalStore } from 'react'
import { useAuth } from '@/lib/auth-context'
import {
  EMPTY_TRIED, readTried, recordTried, subscribeTried, triedStorageKey,
  type GroupingsTried, type TriedPage,
} from '@/lib/groupings-tried'

/**
 * #1607 session E (D416) — the visit's record for one comparison page (`lib/groupings-tried.ts`),
 * recording what the page shows. Pass a `token` only once the comparison by it is SHOWN with a test
 * run (never while its request is in flight); `variableKeys` is the tested variables, comma-joined.
 * Primitives, so the effect runs when what is shown changes and not on every render.
 */
export function useGroupingsTried(
  projectId: number | undefined,
  page: TriedPage,
  token: string | null,
  name: string | null,
  variableKeys = '',
): GroupingsTried {
  const { user } = useAuth()
  const key = projectId != null && user ? triedStorageKey(projectId, user.id, page) : null
  useEffect(() => {
    if (key && token && name) {
      recordTried(key, { token, name, variableKeys: variableKeys ? variableKeys.split(',') : [] })
    }
  }, [key, token, name, variableKeys])
  return useSyncExternalStore(subscribeTried, () => (key ? readTried(key) : EMPTY_TRIED))
}

/** The key a saver reads at save time (it records nothing). */
export function useTriedStorageKey(projectId: number | undefined, page: TriedPage): string | null {
  const { user } = useAuth()
  return projectId != null && user ? triedStorageKey(projectId, user.id, page) : null
}
