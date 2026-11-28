import { QueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { saveFailureMessage } from '@/lib/api/error-utils'

/**
 * The app's one `QueryClient` — built here rather than inline in `main.tsx`, so a
 * test can build the real one (`main.tsx` renders on import).
 *
 * 🔴 **The mutation default speaks for every save that declares no `onError` of
 * its own — 79 of 189 when #1776 was filed (2026-11-23d).** It used to take no
 * argument and say "Something went wrong. Please try again." over whatever the
 * engine said; it now says `saveFailureMessage(err)` — the engine's written
 * reason, the no-answer sentence, or that same fallback. A mutation that declares
 * its own `onError` REPLACES this default (TanStack merges options shallowly), so
 * a surface with better words keeps them.
 */
/**
 * The `onError` of a save that REPORTS ITS OWN FAILURE — inline from
 * `mutation.error`, in its own toast at the call site, or through `useHistory`
 * (which toasts every failed step, `undo-history.md`). Declaring it replaces the
 * app-wide default, so the failure is said once (#1776: there were five such
 * saves; each said its reason AND, beside it, the default's generic sentence).
 * `query-client-one-reporter-1776.test.ts` finds a save that needs it.
 */
export const reportsItsOwnFailure = (): void => {}

export function createAppQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 1000 * 60,
        retry: 1,
      },
      mutations: {
        onError: (err) => { toast.error(saveFailureMessage(err)) },
      },
    },
  })
}
