import { reloadForLapsedSession } from './session-lapse'

// ── Error class ───────────────────────────────────────────────────────

export class ApiError extends Error {
  status: number
  response: { status: number; data: unknown; headers: Record<string, string> }

  constructor(status: number, data: unknown, headers: Record<string, string>) {
    const detail = (data as { detail?: string })?.detail
    super(detail || `Request failed with status ${status}`)
    this.name = 'ApiError'
    this.status = status
    this.response = { status, data, headers }
  }
}

// ── A request that got no answer (#1776) ──────────────────────────────

/**
 * `fetch` REJECTS only when no response arrived: the engine is stopped, the
 * connection dropped, or the request's signal fired (the client's timeout,
 * a hand abort). Every answer — a refusal, a crash's plain-text 500 — RESOLVES
 * and becomes an `ApiError` below. So a rejection is marked here, at the one
 * place that knows, and `error-utils.ts::isUnanswered` reads the mark: a plain
 * `Error` thrown inside an undo entry ("Nothing was recorded to restore") has
 * no status either, and must not read as "the engine did not answer".
 *
 * ⚠️ The error itself is re-thrown, never wrapped — its `name` is how
 * `isRequestTimeout` tells a timeout (#957), and callers compare it.
 */
export const UNANSWERED_MARK = 'mmUnanswered'

function markUnanswered(e: unknown): unknown {
  if (e && typeof e === 'object') {
    try { Object.defineProperty(e, UNANSWERED_MARK, { value: true }) } catch { /* frozen: leave it */ }
  }
  return e
}

// ── CSRF token ────────────────────────────────────────────────────────

let csrfToken: string | null = null

export function setCsrfToken(token: string | null) {
  csrfToken = token
}

// ── Holding the session-lapse reload ──────────────────────────────────

let sessionReloadHolds = 0

/**
 * #1084 (a): stop a 401 from reloading the page until the returned release is
 * called. For one screen: a restore's outcome. After a restore the browser's
 * session is one the restored database never saw, so EVERY request answers 401 —
 * and the reload below took "Restore complete", or the failure sentence naming
 * the backup to recover from, off the screen unread. React Query is held offline
 * there too, but a request made outside React Query does not ask it. Holds count,
 * so two holders cannot release each other's; a release is idempotent.
 */
export function holdSessionReload(): () => void {
  sessionReloadHolds += 1
  let released = false
  return () => {
    if (released) return
    released = true
    sessionReloadHolds -= 1
  }
}

// ── Types ─────────────────────────────────────────────────────────────

interface RequestConfig {
  params?: object
  headers?: Record<string, string>
  responseType?: 'json' | 'blob' | 'text'
  timeout?: number
  signal?: AbortSignal
  transformResponse?: Array<(data: string) => unknown>
}

interface ApiResponse<T> {
  data: T
  headers: Record<string, string>
}

// ── Core request ──────────────────────────────────────────────────────

function headersToRecord(headers: Headers): Record<string, string> {
  const obj: Record<string, string> = {}
  headers.forEach((value, key) => { obj[key] = value })
  return obj
}

function buildUrl(path: string, params?: object): string {
  const url = `/api${path}`
  if (!params) return url
  const sp = new URLSearchParams()
  for (const [key, val] of Object.entries(params)) {
    if (val === undefined || val === null) continue
    // #2023: a list goes as one parameter per item. `String(list)` joined it with commas,
    // and a name that holds a comma came apart on the other side.
    for (const item of Array.isArray(val) ? val : [val]) sp.append(key, String(item))
  }
  const qs = sp.toString()
  return qs ? `${url}?${qs}` : url
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  config: RequestConfig = {},
): Promise<ApiResponse<T>> {
  const { params, headers: extraHeaders, responseType = 'json', timeout = 30_000, signal, transformResponse } = config

  const url = buildUrl(path, params)
  const headers: Record<string, string> = { ...extraHeaders }
  const isFormData = body instanceof FormData

  // Default Content-Type for JSON bodies; let browser set boundary for FormData
  if (!isFormData && body !== undefined && body !== null) {
    headers['Content-Type'] ??= 'application/json'
  }
  if (isFormData) {
    delete headers['Content-Type']
  }

  // CSRF token on mutating methods
  if (csrfToken && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    headers['X-CSRF-Token'] = csrfToken
  }

  // Timeout via AbortSignal. A zero/negative timeout DISABLES it entirely —
  // used for large media uploads that legitimately exceed any fixed wall-clock
  // bound (a 4 GB file over a normal link takes many minutes). We must SKIP the
  // signal, not pass 0: AbortSignal.timeout(0) aborts immediately.
  const timeoutSignal = timeout > 0 ? AbortSignal.timeout(timeout) : undefined
  const combinedSignal = signal
    ? (timeoutSignal ? AbortSignal.any([signal, timeoutSignal]) : signal)
    : timeoutSignal

  // Serialised BEFORE the try: a body JSON cannot hold (a circular object, a BigInt) is
  // a bug in the caller, and must never read as "the engine did not answer" (#1776's review).
  const sentBody = isFormData ? body : (body !== undefined && body !== null ? JSON.stringify(body) : undefined)
  let response: Response
  try {
    response = await fetch(url, {
      method,
      headers,
      body: sentBody,
      credentials: 'include',
      signal: combinedSignal,
    })
  } catch (e) {
    throw markUnanswered(e)
  }

  if (!response.ok) {
    const respHeaders = headersToRecord(response.headers)
    let errorData: unknown
    try {
      errorData = await response.json()
    } catch {
      try { errorData = { detail: await response.text() } } catch { errorData = {} }
    }

    // 401 → the session lapsed (e.g. expiry). Local-first has no login screen,
    // so clear the stale CSRF token and reload: AuthProvider re-hits /status,
    // which auto-provisions a fresh session and returns us to where we were —
    // unless a screen holds the reload (`holdSessionReload`), whose own button
    // reloads when the researcher has read it.
    if (response.status === 401) {
      csrfToken = null
      if (sessionReloadHolds === 0) reloadForLapsedSession()
    }

    throw new ApiError(response.status, errorData, respHeaders)
  }

  const respHeaders = headersToRecord(response.headers)

  if (responseType === 'blob') {
    return { data: await response.blob() as T, headers: respHeaders }
  }
  if (responseType === 'text' || transformResponse) {
    const text = await response.text()
    const data = transformResponse ? transformResponse[0](text) : text
    return { data: data as T, headers: respHeaders }
  }
  // Handle empty responses (e.g. 204 No Content from DELETE endpoints)
  const contentLength = response.headers.get('content-length')
  if (response.status === 204 || contentLength === '0') {
    return { data: undefined as T, headers: respHeaders }
  }
  const text = await response.text()
  if (!text) {
    return { data: undefined as T, headers: respHeaders }
  }
  return { data: JSON.parse(text) as T, headers: respHeaders }
}

// ── Public API (same interface as previous axios instance) ────────────

/* eslint-disable @typescript-eslint/no-explicit-any -- matches axios default; callers with explicit generics retain full type safety */
const api = {
  get: <T = any>(url: string, config?: RequestConfig) =>
    request<T>('GET', url, undefined, config),
  post: <T = any>(url: string, body?: unknown, config?: RequestConfig) =>
    request<T>('POST', url, body, config),
  put: <T = any>(url: string, body?: unknown, config?: RequestConfig) =>
    request<T>('PUT', url, body, config),
  patch: <T = any>(url: string, body?: unknown, config?: RequestConfig) =>
    request<T>('PATCH', url, body, config),
  delete: <T = any>(url: string, config?: RequestConfig) =>
    request<T>('DELETE', url, undefined, config),
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export default api
