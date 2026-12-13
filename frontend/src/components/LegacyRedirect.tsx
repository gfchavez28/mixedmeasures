import { Navigate, useLocation, useParams } from 'react-router'

/**
 * Redirect a retired project-scoped path to its replacement.
 *
 * Builds an ABSOLUTE path from `useParams` rather than a relative `<Navigate>`,
 * which is #636: a relative `to` resolves against the ROUTE, not the URL, and
 * both `"x"` and `"../x"` miss every route and fall through to the catch-all.
 *
 * ⚠️ **`location.search` is CARRIED, and that is load-bearing (2026-08-23).**
 * Without it this helper silently drops query parameters — and the Variables
 * view is deep-linked as `?column=N` from five surfaces, so a bookmark or a
 * pasted link would have landed on the right page with nothing selected and no
 * error. With no `params` the query string is carried byte for byte.
 *
 * `params` (#1898) are SET on the carried query: every parameter the old address
 * held rides along, and the named ones win. `/starred` is the Quote Board tab of
 * the qualitative page, so it sets `tab=quoteboard` and keeps the rest — the
 * literal `<Navigate>` it used to be dropped every parameter, as the one for
 * `/analysis/integrated` dropped `?canvas=`.
 *
 * Moved out of `App.tsx` for #1898 so it can be tested on its own; `App.tsx`'s
 * redirects are pinned to it by `components/LegacyRedirect.test.tsx`.
 */
export default function LegacyRedirect({ to, params }: { to: string; params?: Record<string, string> }) {
  const { projectId } = useParams()
  const { search } = useLocation()
  let query = search
  if (params) {
    const merged = new URLSearchParams(search)
    for (const [key, value] of Object.entries(params)) merged.set(key, value)
    query = `?${merged.toString()}`
  }
  return <Navigate to={`/projects/${projectId}/${to}${query}`} replace />
}
