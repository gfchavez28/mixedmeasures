/**
 * #1906 — `parseRouteId` is the one reader of a record id in an address, and every
 * route that reads one goes through it.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { parseRouteId } from '@/lib/route-id'
import { stripComments } from '@/lib/strip-comments'
import { sourceFiles, srcRel, SOURCE_SCAN_TIMEOUT_MS } from '@/test-support/source-tree'

describe('parseRouteId (#1906)', () => {
  it.each([
    ['1', 1],
    ['12', 12],
    ['9007199254740991', 9007199254740991],
  ])('reads %j as the id %d', (param, id) => {
    expect(parseRouteId(param)).toBe(id)
  })

  // Each of these is a spelling some reader took as a number: `parseInt` the first
  // three, `Number()` the rest. None is an address the app writes.
  it.each([
    '12abc', '3/', '7.5',
    '', ' 7', '7 ', '1e1', '0x10', '1_0', '+7', '-1', '0', '012', '1.0',
    'abc', 'NaN', 'Infinity', 'text-coding',
    '9007199254740993',
  ])('reads %j as no id', (param) => {
    expect(parseRouteId(param)).toBeNull()
  })

  it('reads an absent segment as no id', () => {
    expect(parseRouteId(undefined)).toBeNull()
  })
})

// ── Every route that reads a record id reads it here ──────────────────────────

/** The route params that name a record. `projectId` is read once, by the layout
 *  every project page renders inside; a page under it never sees a bad one. */
const RECORD_KEYS = new Set(['conversationId', 'documentId', 'observationId', 'datasetId'])
const LAYOUT = 'layouts/ProjectLayout.tsx'

/** Files that take a record id from the address and do NOT read it — each with why. */
const FORWARDED: Record<string, string> = {
  'App.tsx': 'LegacyRecodeRedirect forwards the segment into the Variables address unread; that page reads it',
}

/** The readers #1906 fixed; the scan must find each (its population check). */
const EXPECTED_READERS = [
  LAYOUT,
  'pages/AppendImport.tsx',
  'pages/CodingWorkbench.tsx',
  'pages/DatasetView.tsx',
  'pages/DocumentCodingWorkbench.tsx',
  'pages/ObservationWorkbench.tsx',
  'pages/RecodeWorkbench.tsx',
]

const USE_PARAMS_CALL = /useParams\s*(<[^>]*>)?\s*\(/g
const DESTRUCTURE = /const\s*\{([^}]*)\}\s*=\s*useParams\s*(?:<[^>]*>)?\s*\(/g

interface Read { key: string; local: string }

/** Every `{ key }` / `{ key: local }` a file destructures from `useParams`. */
function paramReads(src: string): { reads: Read[]; calls: number; destructured: number } {
  const reads: Read[] = []
  let destructured = 0
  for (const m of src.matchAll(DESTRUCTURE)) {
    destructured += 1
    for (const part of m[1].split(',')) {
      const [key, local] = part.split(':').map(s => s.trim())
      if (key) reads.push({ key, local: local || key })
    }
  }
  return { reads, calls: (src.match(USE_PARAMS_CALL) ?? []).length, destructured }
}

/** The defects in one file, as readable lines; empty when it reads every id here. */
function offences(file: string, src: string): string[] {
  const { reads, calls, destructured } = paramReads(src)
  const out: string[] = []
  // A `useParams()` that is not destructured reads its ids where this scan cannot see.
  if (calls !== destructured) out.push(`${file}: a useParams() call that is not destructured`)
  for (const { key, local } of reads) {
    const isRecordId = RECORD_KEYS.has(key) || (key === 'projectId' && file === LAYOUT)
    if (!isRecordId || file in FORWARDED) continue
    const esc = local.replace(/[$]/g, '\\$&')
    if (new RegExp(`\\b(parseInt|Number|parseFloat)\\(\\s*${esc}\\b`).test(src)) {
      out.push(`${file}: ${key} read by a lenient parser`)
    }
    if (!new RegExp(`\\bparseRouteId\\(\\s*${esc}\\s*\\)`).test(src)) {
      out.push(`${file}: ${key} not read by parseRouteId`)
    }
  }
  return out
}

describe('every route that reads a record id reads it with parseRouteId (#1906)', () => {
  const files = sourceFiles({ ext: 'both', floor: 400, sentinels: EXPECTED_READERS })
  const scanned = files
    .map(abs => ({ file: srcRel(abs), src: stripComments(readFileSync(abs, 'utf8')) }))
    .filter(({ src }) => (src.match(USE_PARAMS_CALL) ?? []).length > 0)

  it('finds every reader #1906 fixed (the population this guard covers)', { timeout: SOURCE_SCAN_TIMEOUT_MS }, () => {
    const readers = scanned
      .filter(({ file, src }) => paramReads(src).reads.some(r =>
        RECORD_KEYS.has(r.key) || (r.key === 'projectId' && file === LAYOUT)))
      .map(({ file }) => file)
    for (const expected of EXPECTED_READERS) expect(readers).toContain(expected)
    for (const forwarded of Object.keys(FORWARDED)) expect(readers).toContain(forwarded)
  })

  it('no file reads one with parseInt / Number, or without parseRouteId', { timeout: SOURCE_SCAN_TIMEOUT_MS }, () => {
    expect(scanned.flatMap(({ file, src }) => offences(file, src))).toEqual([])
  })

  it('the predicate fails the shapes #1906 removed (falsifier)', () => {
    expect(offences('pages/X.tsx', `
      const { projectId, datasetId } = useParams<{ projectId: string; datasetId: string }>()
      const did = parseInt(datasetId || '0')
    `)).toEqual([
      'pages/X.tsx: datasetId read by a lenient parser',
      'pages/X.tsx: datasetId not read by parseRouteId',
    ])
    expect(offences('pages/Y.tsx', `
      const { documentId: documentIdStr } = useParams()
      const documentId = Number(documentIdStr)
    `)).toHaveLength(2)
    expect(offences('pages/Z.tsx', `
      const params = useParams()
      const cid = parseRouteId(params.conversationId)
    `)).toEqual(['pages/Z.tsx: a useParams() call that is not destructured'])
    // …and passes the fixed shape (the positive control).
    expect(offences('pages/W.tsx', `
      const { observationId: raw } = useParams()
      const observationId = parseRouteId(raw) ?? NaN
    `)).toEqual([])
  })
})
