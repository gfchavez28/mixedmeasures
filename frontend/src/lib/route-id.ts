/**
 * #1906 — the ONE reader of a record id in an address (`/projects/:projectId`,
 * `…/conversations/:conversationId`, `…/documents/:documentId`,
 * `…/observations/:observationId`, `…/datasets/:datasetId` and its `variables` and
 * `append` routes).
 *
 * The pages read their ids with `parseInt`, which is LENIENT: `parseInt('12abc')` is
 * 12, so `/datasets/12abc` opened dataset 12 under an address that names nothing.
 * `Number()` is lenient the other way (`Number('1e1')` is 10, `Number('')` is 0,
 * `Number(' 7 ')` is 7). An id the app writes into an address is always a positive
 * whole number in plain digits, so that is the only spelling read as one; anything
 * else is "this address does not name a record" (`components/NotFoundState.tsx`).
 *
 * ⚠️ Returns `null`, never `NaN` or `0`, so a caller decides what a missing id means
 * rather than inheriting a sentinel. The pages that gate their queries on `!!id` or
 * `Number.isFinite(id)` map `null` onto the value their guards already read.
 */
export function parseRouteId(param: string | undefined): number | null {
  if (param === undefined || !/^[1-9][0-9]*$/.test(param)) return null
  const id = Number(param)
  return Number.isSafeInteger(id) ? id : null
}
