/**
 * #1776 — a failed save is said ONCE.
 *
 * The app-wide mutation default (`lib/query-client.ts`) speaks for every save that
 * declares no `onError` of its own. A save that ALSO reports its failure itself —
 * from `mutation.error` on screen, in its own toast at the call site, or through
 * `useHistory` (an undo entry's `mutateAsync`) — must declare `reportsItsOwnFailure`,
 * or the researcher reads the failure twice: before #1776 as its reason beside a
 * generic "Something went wrong", after it as the same sentence twice. Five such saves
 * existed when the default began to speak the engine's words (2026-11-23d).
 *
 * A POPULATION scan, with a floor, a per-kind self-check and a predicate falsifier.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { stripComments } from './strip-comments'
import { sourceFiles, srcRel } from '@/test-support/source-tree'

interface Site {
  file: string
  name: string
  declaresOnError: boolean
  reports: string[]
  /** It declares `onError: reportsItsOwnFailure` — the default is off for EVERY call. */
  optsOut: boolean
  /** #1811 (c) — the declared `onError` itself REPORTS (a toast, an error state, an announcement).
   *  Beside a `history` report that is the failure said twice. */
  onErrorReports: boolean
  /** Calls that say nothing on failure: a `.mutate(` with no `onError`, a `.mutateAsync(`
   *  outside an undo entry. Counted only where no inline report covers every call. */
  silentCalls: number
}

/** The bracket-matched text after `open` (an index just past an opening bracket). */
function balanced(src: string, open: number): string {
  let depth = 1
  let i = open
  while (i < src.length && depth > 0) {
    const c = src[i]
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') depth--
    i++
  }
  return src.slice(open, i - 1)
}

/** What a mutation's `onError:` value says — the text up to the next property of its options. */
function onErrorValue(body: string): string | null {
  const m = /\bonError\s*:/.exec(body)
  if (!m) return null
  return body.slice(m.index + m[0].length).split(/,?\s*\n\s*[A-Za-z_]\w*\s*:/)[0]
}

/** A handler that speaks: a toast, an error state set for the screen, or an announcement. */
const REPORTS = /\btoast\b|\bset\w*Error\s*\(|\bextractApiError\b|\bsaveFailureMessage\b|\bsetSrAnnouncement\b|\bannounce\w*\s*\(/

/** Every NAMED `useMutation(...)` in `src`, and how its failure is reported. */
export function scan(src: string, file: string): Site[] {
  const sites: Site[] = []
  for (const m of src.matchAll(/(?:const|let)\s+(\w+)\s*=\s*useMutation\s*(?:<[^(]*?>)?\s*\(/g)) {
    const name = m[1]
    const body = balanced(src, m.index! + m[0].length)
    const rest = src.slice(0, m.index) + src.slice(m.index! + m[0].length + body.length)
    const reports = new Set<string>()
    let silentCalls = 0
    if (new RegExp(`\\b${name}\\.(error|isError|failureReason)\\b`).test(rest)) reports.add('inline')
    for (const call of rest.matchAll(new RegExp(`\\b${name}\\.mutate\\(`, 'g'))) {
      if (/\bonError\b/.test(balanced(rest, call.index! + call[0].length))) reports.add('call-site')
      else silentCalls++
    }
    for (const call of rest.matchAll(new RegExp(`\\b${name}\\.mutateAsync\\(`, 'g'))) {
      if (/\b(redo|undo)\s*:/.test(rest.slice(Math.max(0, call.index! - 300), call.index))) reports.add('history')
      else silentCalls++
    }
    const handler = onErrorValue(body)
    sites.push({
      file, name, declaresOnError: /\bonError\s*:/.test(body), reports: [...reports],
      optsOut: /\bonError\s*:\s*reportsItsOwnFailure\b/.test(body),
      onErrorReports: handler != null && REPORTS.test(handler),
      silentCalls: reports.has('inline') ? 0 : silentCalls,
    })
  }
  return sites
}

const all = sourceFiles({ ext: 'both', floor: 400, sentinels: ['lib/query-client.ts', 'pages/ParticipantsPage.tsx'] })
  .flatMap((abs) => {
    const raw = readFileSync(abs, 'utf-8')
    return raw.includes('useMutation') ? scan(stripComments(raw), srcRel(abs)) : []
  })

describe('#1776 — one reporter per failed save', () => {
  it('sees the population (floor) and every kind of self-report (self-check)', () => {
    expect(all.length).toBeGreaterThan(100)
    const kinds = new Set(all.flatMap((s) => s.reports))
    for (const k of ['inline', 'call-site', 'history']) expect(kinds).toContain(k)
  })

  it('every save that reports its own failure declares an onError (reportsItsOwnFailure)', () => {
    const offenders = all
      .filter((s) => s.reports.length > 0 && !s.declaresOnError)
      .map((s) => `${s.file}: ${s.name} (${s.reports.join(', ')})`)
    expect(offenders).toEqual([])
  })

  // The REVERSE (the #1776 review's blocking find): opting out turns the default off for
  // EVERY call, so a call that is not an undo entry and passes no `onError` goes silent —
  // the Data view's profile toggle did, beside two renames that run through `useHistory`.
  it('every call of a save that opts out reports its own failure (or an inline report covers all)', () => {
    const optedOut = all.filter((s) => s.optsOut)
    expect(optedOut.length).toBeGreaterThanOrEqual(5)
    const silent = optedOut.filter((s) => s.silentCalls > 0).map((s) => `${s.file}: ${s.name} (${s.silentCalls})`)
    expect(silent).toEqual([])
  })

  it('the five #1776 found are among the declared ones', () => {
    const declared = new Set(all.filter((s) => s.reports.length > 0 && s.declaresOnError).map((s) => `${s.file}:${s.name}`))
    for (const site of [
      'pages/ParticipantsPage.tsx:createParticipantMutation', 'pages/AnalysisView.tsx:mcarMutation',
      'pages/CodebookView.tsx:bulkMoveMut', 'pages/RecodeWorkbench.tsx:updateHeaderMutation',
      'pages/DatasetView.tsx:updateHeaderMutation',
    ]) expect(declared).toContain(site)
  })

  it('falsifier: a planted save that shows its error inline and declares nothing is caught', () => {
    const planted = scan(
      `const saveMut = useMutation({ mutationFn: () => api.save() })
       return <p>{saveMut.isError && 'x'}</p>`,
      'planted.tsx',
    )
    expect(planted).toEqual([{
      file: 'planted.tsx', name: 'saveMut', declaresOnError: false, reports: ['inline'], optsOut: false,
      onErrorReports: false, silentCalls: 0,
    }])
  })

  // #1811 (c) — the guard above accepted ANY declared `onError`, so a save replayed through
  // `useHistory` whose own handler ALSO reported passed: the Variables view's formula save wrote
  // its failure inline AND as the history entry's toast (and a no-answer as "Failed to fetch").
  it('a save replayed through useHistory has no second reporter in its own onError', () => {
    const doubled = all
      .filter((s) => s.reports.includes('history') && s.onErrorReports)
      .map((s) => `${s.file}: ${s.name}`)
    expect(doubled).toEqual([])
    // Population: the history-replayed saves were found, and the handler reader sees reporting ones.
    expect(all.filter((s) => s.reports.includes('history')).length).toBeGreaterThanOrEqual(3)  // 3 on 2026-11-26
    expect(all.filter((s) => s.onErrorReports).length).toBeGreaterThan(10)
  })

  it('falsifier: a history-replayed save whose onError writes an inline error is caught', () => {
    const [planted] = scan(
      `const formulaMut = useMutation({
         mutationFn: () => api.save(),
         onSuccess: () => {},
         onError: (err: unknown) => setFormulaError(extractApiError(err, 'Failed')),
       })
       execute({ redo: async () => { await formulaMut.mutateAsync(1) }, undo: async () => {} })`,
      'planted.tsx',
    )
    expect(planted.reports).toContain('history')
    expect(planted.onErrorReports).toBe(true)
    // …and the opted-out form, the fix, is not.
    const [fixed] = scan(
      `const formulaMut = useMutation({ mutationFn: () => api.save(), onError: reportsItsOwnFailure })
       execute({ redo: async () => { await formulaMut.mutateAsync(1) }, undo: async () => {} })`,
      'fixed.tsx',
    )
    expect(fixed.onErrorReports).toBe(false)
  })

  it('falsifier: an opted-out save with one call outside history and no onError is caught', () => {
    const [planted] = scan(
      `const renameMut = useMutation({ mutationFn: () => api.save(), onError: reportsItsOwnFailure })
       execute({ redo: async () => { await renameMut.mutateAsync(1) }, undo: async () => {} })
       const toggle = () => renameMut.mutate(2, { onSuccess: () => {} })`,
      'planted.tsx',
    )
    expect(planted.optsOut).toBe(true)
    expect(planted.silentCalls).toBe(1)
  })
})
