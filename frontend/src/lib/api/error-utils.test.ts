/**
 * #956/#957 — the two request-failure predicates a query's `retry` is built on.
 *
 * `isRequestTimeout` answers "did the client stop waiting?" and
 * `retryUnanswered` answers "is a second ask worth anything?". Both are
 * duck-typed, so the fixtures are deliberately a mix of real `DOMException`s,
 * a real `ApiError`, and plain objects shaped like them.
 */
import { describe, it, expect } from 'vitest'
import api, { ApiError } from './client'
import {
  isRequestTimeout, retryUnanswered, isUnanswered, writtenReason, saveFailureMessage,
  serverDetailMessage, SAVE_FAILED_SENTENCE, NO_ANSWER_SENTENCE,
} from './error-utils'

const timeout = () => new DOMException('signal timed out', 'TimeoutError')
const aborted = () => new DOMException('The operation was aborted.', 'AbortError')
const network = () => new TypeError('Failed to fetch')
const serverError = () => new ApiError(500, { detail: 'Internal Server Error' }, {})
const refusal = () => new ApiError(404, { detail: 'Project not found' }, {})

describe('isRequestTimeout', () => {
  it('is true for the client budget and for a hand-aborted signal', () => {
    expect(isRequestTimeout(timeout())).toBe(true)
    expect(isRequestTimeout(aborted())).toBe(true)
  })

  it('reads the NAME, so a plain Error shaped like one counts (callers test with those)', () => {
    expect(isRequestTimeout(Object.assign(new Error('timeout'), { name: 'TimeoutError' }))).toBe(true)
  })

  it('is false for everything that is not the client giving up', () => {
    expect(isRequestTimeout(network())).toBe(false)
    expect(isRequestTimeout(serverError())).toBe(false)
    expect(isRequestTimeout(new Error('TimeoutError'))).toBe(false) // the word in the MESSAGE is not the name
    expect(isRequestTimeout(null)).toBe(false)
    expect(isRequestTimeout(undefined)).toBe(false)
    expect(isRequestTimeout('TimeoutError')).toBe(false)
  })
})

describe('retryUnanswered', () => {
  it('retries a request that never got an answer — once', () => {
    expect(retryUnanswered(0, network())).toBe(true)
    expect(retryUnanswered(1, network())).toBe(false)
  })

  it('never retries a timeout: the server is still computing the first attempt', () => {
    expect(retryUnanswered(0, timeout())).toBe(false)
    expect(retryUnanswered(0, aborted())).toBe(false)
  })

  it('never retries a request the server ANSWERED, whatever the status', () => {
    expect(retryUnanswered(0, serverError())).toBe(false)
    expect(retryUnanswered(0, refusal())).toBe(false)
    // Duck-typed on `status`, like `isServerRefusal`.
    expect(retryUnanswered(0, { status: 503 })).toBe(false)
  })

  it('treats a failure with no recognisable shape as unanswered (the safe direction)', () => {
    expect(retryUnanswered(0, null)).toBe(true)
    expect(retryUnanswered(0, { status: '500' })).toBe(true)
  })
})

// ── #1776 — what a failed SAVE says (decided 2026-11-23d) ─────────────────

/** The error the REAL client throws for a request `fetch` rejected with `cause`. */
async function thrownByClient(cause: unknown): Promise<unknown> {
  const real = globalThis.fetch
  globalThis.fetch = (() => Promise.reject(cause)) as typeof fetch
  try { await api.post('/projects/1/codes', {}) } catch (e) { return e } finally { globalThis.fetch = real }
  throw new Error('the request did not fail')
}

/** The error the REAL client throws for an ANSWER: status, body text, content type. */
async function answeredByClient(status: number, body: string, contentType: string): Promise<unknown> {
  const real = globalThis.fetch
  globalThis.fetch = (() => Promise.resolve(new Response(body, { status, headers: { 'content-type': contentType } }))) as typeof fetch
  try { await api.post('/projects/1/codes', {}) } catch (e) { return e } finally { globalThis.fetch = real }
  throw new Error('the request did not fail')
}

const JSON_TYPE = 'application/json'

describe('isUnanswered — no answer arrived', () => {
  it('is true for what the client throws when fetch rejects: a stopped engine, a timeout', async () => {
    expect(isUnanswered(await thrownByClient(new TypeError('Failed to fetch')))).toBe(true)
    expect(isUnanswered(await thrownByClient(timeout()))).toBe(true)
  })

  it('keeps the rejection itself, so a timeout is still a timeout by NAME (#957)', async () => {
    const e = await thrownByClient(timeout())
    expect(isRequestTimeout(e)).toBe(true)
    expect(e).toBeInstanceOf(DOMException)
  })

  it('is false for a body the client could not serialise — a caller bug, not silence (the review)', async () => {
    const circular: Record<string, unknown> = {}
    circular.self = circular
    let thrown: unknown
    try { await api.post('/projects/1/codes', circular) } catch (e) { thrown = e }
    expect(thrown).toBeInstanceOf(TypeError)
    expect(isUnanswered(thrown)).toBe(false)
  })

  it('is false for a status-less Error that did not come from fetch — an undo entry throws those after the engine answered', () => {
    expect(isUnanswered(new Error('Nothing was recorded to restore'))).toBe(false)
    expect(isUnanswered(network())).toBe(false)   // an UNMARKED TypeError: a bug, not silence
  })

  it('is false for every answer', async () => {
    expect(isUnanswered(await answeredByClient(500, 'Internal Server Error', 'text/plain; charset=utf-8'))).toBe(false)
    expect(isUnanswered(await answeredByClient(409, JSON.stringify({ detail: 'Taken' }), JSON_TYPE))).toBe(false)
  })
})

describe('saveFailureMessage — one rule for a failed save', () => {
  it('a refusal says the engine\'s own sentence', async () => {
    const e = await answeredByClient(409, JSON.stringify({ detail: 'A code named "Joy" already exists.' }), JSON_TYPE)
    expect(saveFailureMessage(e)).toBe('A code named "Joy" already exists.')
  })

  it('a deliberate 5xx sentence is shown too — the restore gate, the disk-full answer', async () => {
    const restoring = 'Mixed Measures is restoring a backup, so nothing can be read or saved until it finishes. Try again in a moment.'
    expect(saveFailureMessage(await answeredByClient(503, JSON.stringify({ detail: restoring }), JSON_TYPE))).toBe(restoring)
    expect(saveFailureMessage(await answeredByClient(507, JSON.stringify({ detail: 'Not enough disk space to save the upload.' }), JSON_TYPE)))
      .toBe('Not enough disk space to save the upload.')
  })

  it("a crash's plain-text body never reaches the detail, so it says the fallback (MEASURED through the real client)", async () => {
    const e = await answeredByClient(500, 'Internal Server Error', 'text/plain; charset=utf-8')
    // The client reads an error body as JSON first, which consumes it; its
    // `text()` fallback then cannot run. If that fallback is ever made to work,
    // this fails — and `writtenReason` must then refuse a non-JSON body.
    expect(serverDetailMessage(e)).toBeNull()
    expect(saveFailureMessage(e)).toBe(SAVE_FAILED_SENTENCE)
  })

  it('session plumbing (a 401, the CSRF and loopback 403s) is not a reason for the researcher', async () => {
    expect(saveFailureMessage(await answeredByClient(403, JSON.stringify({ detail: 'Invalid CSRF token' }), JSON_TYPE))).toBe(SAVE_FAILED_SENTENCE)
    expect(saveFailureMessage(await answeredByClient(403, JSON.stringify({ detail: 'Forbidden' }), JSON_TYPE))).toBe(SAVE_FAILED_SENTENCE)
    expect(writtenReason(new ApiError(401, { detail: 'Not authenticated' }, { 'content-type': JSON_TYPE }))).toBeNull()
  })

  it('every other 403 is guidance and is said (the #1776 review counted ten)', async () => {
    // routers/recode.py, verbatim — a computed variable's rules are refused with a sentence.
    const sentence = 'Value labels cannot be applied to computed columns'
    expect(saveFailureMessage(await answeredByClient(403, JSON.stringify({ detail: sentence }), JSON_TYPE))).toBe(sentence)
  })

  it('no answer says so — and "may", because a timed-out save can still finish (#820)', async () => {
    expect(saveFailureMessage(await thrownByClient(new TypeError('Failed to fetch')))).toBe(NO_ANSWER_SENTENCE)
    expect(saveFailureMessage(await thrownByClient(timeout()))).toBe(NO_ANSWER_SENTENCE)
    expect(NO_ANSWER_SENTENCE).toContain('may not have been saved')
  })

  it("a gateway's bare 502/503/504 is no answer from the engine — the dev proxy's, MEASURED", async () => {
    // What Vite's proxy sends when the engine is stopped: 502, text/plain, empty body.
    expect(saveFailureMessage(await answeredByClient(502, '', 'text/plain'))).toBe(NO_ANSWER_SENTENCE)
    expect(saveFailureMessage(await answeredByClient(504, '', 'text/plain'))).toBe(NO_ANSWER_SENTENCE)
    // A plain 500 is the engine's own crash: it answered.
    expect(saveFailureMessage(await answeredByClient(500, '', 'text/plain'))).toBe(SAVE_FAILED_SENTENCE)
  })

  it('a JSON answer with nothing sayable, and a non-API error, fall back', async () => {
    expect(saveFailureMessage(await answeredByClient(500, JSON.stringify({ detail: '  ' }), JSON_TYPE))).toBe(SAVE_FAILED_SENTENCE)
    expect(saveFailureMessage(new Error('Cannot read properties of undefined'))).toBe(SAVE_FAILED_SENTENCE)
  })

  it('reads all three detail shapes, as `serverDetailMessage` does (#871)', async () => {
    const list = JSON.stringify({ detail: [{ loc: ['body', 'text'], msg: 'Value error, text must not be empty', type: 'value_error' }] })
    expect(saveFailureMessage(await answeredByClient(422, list, JSON_TYPE))).toBe('text must not be empty')
    const object = JSON.stringify({ detail: { error: 'recode_definitions_exist', message: 'Cannot change type: columns have recode definitions.' } })
    expect(saveFailureMessage(await answeredByClient(409, object, JSON_TYPE))).toBe('Cannot change type: columns have recode definitions.')
  })
})
