/**
 * Joint display slice 2 (r6, D316): the guided flow's rules — Listing asks the display's OWN
 * compute, lists only what has material, counts what is on no construct; Matching writes only a
 * row's bindings and stops at the server's cap (D317); Checking derives each check from what the
 * display already reads — a strand not measured in the server's words (#1659), "numbers moved"
 * only within the viewer's coder view (#1672 D354). Positive control: a slice-1 display stays
 * slice 1's after a placement.
 */
import { describe, it, expect } from 'vitest'
import type { JointDisplayComputeResponse, JointDisplayRowResult } from '@/lib/api/joint-display'
import type { AnalysisDatasetGroup } from '@/lib/api/metrics'
import { displayCoderScope, emptyRow, readDisplay, type JointDisplay } from '@/lib/joint-display'
import { isImplicitPair } from '@/lib/joint-display-strands'
import {
  bindingFull, codeListing, constructsFull, displayChecks, LISTING_CODES_PER_ROW, listingRequest, placeItem, SHIPPED_CHECKS,
  unplacedCounts, variableListing,
} from '@/lib/joint-display-guided'
import {
  GUIDED_VARIABLES_SCOPE_TEXT, guidedUnplacedText, guidedVariablesScopeText, MAX_CONSTRUCTS, MAX_IDS_PER_BINDING,
  SERVER_VOCABULARY as V,
} from '@/lib/joint-display-vocabulary'

const explicit = (): JointDisplay => readDisplay({
  title: 'T', group_by_column_id: 11,
  strands: [
    { key: 'iv', kind: 'codes', label: 'Interviews', conversation_ids: [5], document_ids: [] },
    { key: 'sv', kind: 'variables', label: 'Baseline survey', dataset_id: 2 },
    { key: 'ob', kind: 'observation_codes', label: 'Site visits', observation_ids: null },
  ],
  rows: [
    { key: 'r1', construct: 'Planning', bindings: { iv: { code_ids: [31] }, sv: { column_ids: [21] } } },
    { key: 'r2', construct: 'Coaching', bindings: {} },
  ],
})

const cell = (group: string, count: number, n: number) => ({ group, count, n, share: n ? count / n : null, share_undefined_reason: null, passages: count, rating: null })
const codeStrand = (code_id: number, name: string, counts: [number, number]) => ({
  code_id, name, unit: 'participants', rated: false, formed_groups: null,
  cells: [cell('High', counts[0], 5), cell('Low', counts[1], 4)],
  difference: { value: null, ci_lower: null, ci_upper: null, ci_level: null, ci_method: null, unavailable_reason: null },
})
const listingRow = (key: string, codes: ReturnType<typeof codeStrand>[], obs: { code_id: number; name: string; observations: number }[] = []) => ({
  key, codes: [], variables: [], missing_code_ids: [], missing_column_ids: [], strands: { codes: 'covers', variables: 'not_measured' },
  by_strand: {
    iv: { kind: 'codes', status: 'covers', codes, variables: [], observation_codes: [], missing_code_ids: [], missing_column_ids: [] },
    ob: { kind: 'observation_codes', status: 'covers', codes: [], variables: [], missing_code_ids: [], missing_column_ids: [],
      observation_codes: obs.map(o => ({ ...o, unit: 'observations', of_observations: 3, seconds: 60, observed_seconds: 600, time_share: 0.1, time_share_undefined_reason: null, clips: null, of_clips: null, clips_undefined_reason: 'clips_open_cuts', rating_unavailable_reason: null })) },
  },
}) as unknown as JointDisplayRowResult

const response = (rows: JointDisplayRowResult[]) => ({ rows } as unknown as JointDisplayComputeResponse)

describe('Listing (r6-4): the display’s own compute', () => {
  it('binds every candidate code to each code strand, 50 a row, under the display’s scope — never a variable', () => {
    const ids = Array.from({ length: 120 }, (_, i) => i + 1)
    const req = listingRequest(explicit(), displayCoderScope(true, 7), ids)!
    expect(req.coder_ids).toEqual([7])
    expect(req.rows).toHaveLength(3)
    expect(req.rows[0].bindings!.iv.code_ids).toHaveLength(LISTING_CODES_PER_ROW)
    expect(req.rows.flatMap(r => r.bindings!.iv.code_ids)).toEqual(ids)
    expect(req.rows.flatMap(r => r.bindings!.ob.code_ids)).toEqual(ids)
    expect(req.rows.every(r => r.bindings!.sv === undefined)).toBe(true)
    // The strands' own sources ride along — the listing reads what a row would read.
    expect(req.strands.find(s => s.key === 'iv')!.conversation_ids).toEqual([5])
  })

  it('asks nothing with no code strand, no candidate code or no viewer (D361); a slice-1 display asks its implicit codes strand', () => {
    const surveyOnly = readDisplay({ group_by_column_id: 11, strands: [{ key: 'sv', kind: 'variables', label: 'S', dataset_id: 2 }], rows: [] })
    expect(listingRequest(surveyOnly, displayCoderScope(false, 7), [1])).toBeNull()
    expect(listingRequest(explicit(), displayCoderScope(false, 7), [])).toBeNull()
    // Blind with no viewer id: no scope, so no request at all — never `coder_ids: []` (everyone).
    expect(listingRequest(explicit(), displayCoderScope(true, null), [1])).toBeNull()
    const slice1 = readDisplay({ group_by_column_id: 11, conversation_ids: [5], rows: [{ key: 'r', construct: 'A', code_ids: [31] }] })
    const req = listingRequest(slice1, displayCoderScope(false, 7), [31, 32])!
    expect(req.coder_ids).toBeNull()
    expect(req.rows[0].bindings).toEqual({ codes: { code_ids: [31, 32], column_ids: [], marked_formed: false } })
  })

  it('lists only codes with material, in the strand’s own unit, with the constructs each is on', () => {
    const l = codeListing(explicit(), response([
      listingRow('__listing__0', [codeStrand(31, 'Planning time', [3, 1]), codeStrand(32, 'Unused', [0, 0]), codeStrand(33, 'Coaching visits', [0, 2])],
        [{ code_id: 33, name: 'Coaching visits', observations: 2 }, { code_id: 31, name: 'Planning time', observations: 0 }]),
      listingRow('r1', [codeStrand(99, 'Not a listing row', [5, 5])]),
    ]))
    const iv = l.find(x => x.strandKey === 'iv')!
    expect(iv.items.map(i => [i.name, i.used, i.rows])).toEqual([
      ['Planning time', '4 of 9 participants', ['Planning']],
      ['Coaching visits', '2 of 9 participants', []],
    ])
    expect(l.find(x => x.strandKey === 'ob')!.items.map(i => [i.name, i.used])).toEqual([['Coaching visits', '2 of 3 observations']])
  })
})

describe('Listing: the variables, and the count', () => {
  const datasets = [
    { id: 1, name: 'Roster', columns: [
      { id: 11, dataset_id: 1, column_name: 'Gain group', column_type: 'nominal' },
      { id: 12, dataset_id: 1, column_name: 'Hours', column_type: 'numeric' },
    ] },
    { id: 2, name: 'Survey', columns: [
      { id: 21, dataset_id: 2, column_name: 'Confidence', column_type: 'ordinal' },
      { id: 22, dataset_id: 2, column_name: 'Comments', column_type: 'open_text' },
      { id: 23, dataset_id: 2, column_name: 'Rating score', column_type: 'numeric', withheld_while_blind: true },
    ] },
  ] as unknown as AnalysisDatasetGroup[]

  it('a survey strand lists its own dataset’s summarisable variables, hides and counts a withheld score', () => {
    const [sv] = variableListing(explicit(), datasets)
    expect(sv.items.map(i => [i.name, i.rows])).toEqual([['Confidence', ['Planning']]])
    expect(sv.withheld).toBe(1)
  })

  it('slice 1’s strand over any dataset lists every dataset’s, never the grouping variable', () => {
    const slice1 = readDisplay({ group_by_column_id: 11, rows: [] })
    const [sv] = variableListing(slice1, datasets)
    expect(sv.items.map(i => i.id)).toEqual([12, 21])
  })

  const twins = [
    { id: 1, name: 'Fall', columns: [{ id: 31, dataset_id: 1, column_name: 'School', column_type: 'nominal' },
      { id: 32, dataset_id: 1, column_name: 'Hours', column_type: 'numeric' }] },
    { id: 2, name: 'Spring', columns: [{ id: 41, dataset_id: 2, column_name: 'School', column_type: 'nominal' }] },
  ] as unknown as AnalysisDatasetGroup[]

  it('#1827 (a) + #1777: a strand over every dataset names EVERY item’s dataset, so a shared name reads apart', () => {
    const [sv] = variableListing(readDisplay({ group_by_column_id: 99, rows: [] }), twins)
    expect(sv.everyDataset).toBe(true)
    expect(sv.items.map(i => i.name)).toEqual(['School (Fall)', 'Hours (Fall)', 'School (Spring)'])
  })

  it('#1827 (a) positive control: a strand over ONE dataset keeps short names and says it is that dataset’s', () => {
    const own = readDisplay({ group_by_column_id: 99, rows: [],
      strands: [{ key: 'sv', kind: 'variables', label: 'Fall survey', dataset_id: 1 }] })
    const [sv] = variableListing(own, twins)
    expect(sv.everyDataset).toBe(false)
    expect(sv.items.map(i => i.name)).toEqual(['School', 'Hours'])
  })

  it('#1827 (a): every dataset, but only one of them holds variables — names stay short, and the sentence says no naming', () => {
    const one = [twins[0], { id: 2, name: 'Spring', columns: [] }] as unknown as AnalysisDatasetGroup[]
    const [sv] = variableListing(readDisplay({ group_by_column_id: 99, rows: [] }), one)
    expect(sv.items.map(i => i.name)).toEqual(['School', 'Hours'])
    expect(sv.namedByDataset).toBe(false)
    expect(guidedVariablesScopeText(true, false)).not.toMatch(/named with its dataset/)
    expect(guidedVariablesScopeText(true, true)).toMatch(/Each is named with its dataset\.$/)
    expect(guidedVariablesScopeText(false, false)).toBe(GUIDED_VARIABLES_SCOPE_TEXT)
  })

  it('#1827 (a) review: a NEW construct placed from a mixed list keeps #1777’s naming — the dataset only for a shared name', () => {
    const d = readDisplay({ group_by_column_id: 99, rows: [] })
    const [sv] = variableListing(d, twins)
    const named = (name: string) => {
      const item = sv.items.find(i => i.name === name)!
      const next = placeItem(d, { newRow: true }, sv.strandKey, item)
      return next.rows[next.rows.length - 1].construct
    }
    expect(named('Hours (Fall)')).toBe('Hours')
    expect(named('School (Fall)')).toBe('School (Fall)')
    expect(named('School (Spring)')).toBe('School (Spring)')
  })

  it('the count is of items on no construct, and says it is never a gate', () => {
    const lists = [...variableListing(explicit(), datasets), ...codeListing(explicit(), response([
      listingRow('__listing__0', [codeStrand(31, 'Planning time', [1, 0]), codeStrand(33, 'Coaching visits', [1, 0])]),
    ]))]
    expect(unplacedCounts(lists)).toEqual({ codes: 1, variables: 0 })
    expect(guidedUnplacedText(1, 0)).toBe('On no construct yet: 1 code with material and 0 variables. A count, never a gate: the display can be finished without them.')
    expect(guidedUnplacedText(0, 0)).toBe('Every listed code and variable is on a construct.')
  })
})

describe('Matching (r6-5): only a row’s bindings', () => {
  it('a new construct is named after the item and binds it from ITS strand — nothing else', () => {
    const d = explicit()
    const next = placeItem(d, { newRow: true }, 'ob', { kind: 'code', id: 33, name: 'Coaching visits' })
    expect(next.rows).toHaveLength(3)
    const row = next.rows[2]
    expect(row.construct).toBe('Coaching visits')
    expect(row.bindings).toEqual({ ob: { code_ids: [33], column_ids: [], marked_formed: false } })
    expect({ ...row, key: 'x', bindings: {}, construct: '' }).toEqual({ ...emptyRow(), key: 'x' })
    expect(next.rows.slice(0, 2)).toEqual(d.rows)
  })

  it('an existing construct gains the id once; its fits, status and meta-inference are untouched', () => {
    const d = readDisplay({ ...explicit(), rows: [{ key: 'r1', construct: 'Planning', bindings: { iv: { code_ids: [31] } },
      fits: [{ strands: ['iv', 'sv'], fit: 'expansion' }], status: { iv: 'silent' }, meta_inference: { text: 'Mine', author_id: 7 } }] })
    const once = placeItem(d, { rowKey: 'r1' }, 'iv', { kind: 'code', id: 33, name: 'Coaching visits' })
    expect(once.rows[0].bindings.iv.code_ids).toEqual([31, 33])
    expect(placeItem(once, { rowKey: 'r1' }, 'iv', { kind: 'code', id: 33, name: 'x' })).toEqual(once)
    const { bindings: _b, ...rest } = once.rows[0]
    const { bindings: _b0, ...before } = d.rows[0]
    expect(rest).toEqual(before)
    const col = placeItem(d, { rowKey: 'r1' }, 'sv', { kind: 'column', id: 21, name: 'Confidence' })
    expect(col.rows[0].bindings.sv.column_ids).toEqual([21])
  })

  it('D317: a construct whose binding from the strand holds the server’s cap takes no more; another strand still does', () => {
    const full = Array.from({ length: MAX_IDS_PER_BINDING }, (_, i) => i + 100)
    const d = readDisplay({ ...explicit(), rows: [{ key: 'r1', construct: 'Planning', bindings: { iv: { code_ids: full } } }] })
    expect(bindingFull(d.rows[0], 'iv', 'code')).toBe(true)
    expect(placeItem(d, { rowKey: 'r1' }, 'iv', { kind: 'code', id: 33, name: 'Coaching visits' })).toEqual(d)
    // POSITIVE CONTROLS: one under the cap takes it; the same construct's other strand and kind are not full.
    const under = readDisplay({ ...explicit(), rows: [{ key: 'r1', construct: 'Planning', bindings: { iv: { code_ids: full.slice(1) } } }] })
    expect(bindingFull(under.rows[0], 'iv', 'code')).toBe(false)
    expect(placeItem(under, { rowKey: 'r1' }, 'iv', { kind: 'code', id: 33, name: 'x' }).rows[0].bindings.iv.code_ids).toHaveLength(MAX_IDS_PER_BINDING)
    expect(bindingFull(d.rows[0], 'ob', 'code')).toBe(false)
    expect(bindingFull(d.rows[0], 'iv', 'column')).toBe(false)
  })

  it('r3-3: no new construct past the display’s row cap; one below it still takes one', () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `k${i}`, construct: `C${i}`, bindings: {} }))
    const full = readDisplay({ ...explicit(), rows: rows(MAX_CONSTRUCTS) })
    expect(constructsFull(full)).toBe(true)
    expect(placeItem(full, { newRow: true }, 'iv', { kind: 'code', id: 33, name: 'x' })).toEqual(full)
    const under = readDisplay({ ...explicit(), rows: rows(MAX_CONSTRUCTS - 1) })
    expect(constructsFull(under)).toBe(false)
    expect(placeItem(under, { newRow: true }, 'iv', { kind: 'code', id: 33, name: 'x' }).rows).toHaveLength(MAX_CONSTRUCTS)
  })

  it('POSITIVE CONTROL: a slice-1 display stays slice 1’s (its implicit pair, its keys) after a placement', () => {
    const slice1 = readDisplay({ group_by_column_id: 11, rows: [{ key: 'r', construct: 'A', code_ids: [31] }] })
    const next = placeItem(slice1, { rowKey: 'r' }, 'variables', { kind: 'column', id: 21, name: 'Confidence' })
    expect(isImplicitPair(next)).toBe(true)
    expect(next.rows[0].bindings).toEqual({
      codes: { code_ids: [31], column_ids: [], marked_formed: false },
      variables: { code_ids: [], column_ids: [21], marked_formed: false },
    })
  })
})

describe('Checking (r6-6): derived, never a grade', () => {
  type St = 'covers' | 'not_measured'
  const result = (key: string, iv: St, sv: St, ob: St = 'not_measured', reasons: Partial<Record<'iv' | 'sv' | 'ob', string>> = {}) => ({
    key, codes: [], variables: [], missing_code_ids: [], missing_column_ids: [], strands: { codes: iv, variables: sv },
    by_strand: Object.fromEntries(([['iv', iv, 'codes'], ['sv', sv, 'variables'], ['ob', ob, 'observation_codes']] as const).map(([k, st, kind]) =>
      [k, { kind, status: st, codes: [], variables: [], observation_codes: [], missing_code_ids: [], missing_column_ids: [],
        not_measured_reason: reasons[k] ?? null }])),
  }) as unknown as JointDisplayRowResult

  it('names each gap: not measured, no fit, no meta-inference — and a pair with nothing on either side as not applicable', () => {
    const checks = displayChecks(explicit(), response([result('r1', 'covers', 'covers'), result('r2', 'not_measured', 'not_measured')]), 'all')
    expect(checks.map(c => c.text)).toEqual([
      'Planning: Site visits is not measured.',
      'Planning: no fit recorded yet.',
      'Planning: no meta-inference written yet.',
      'Coaching: Interviews is not measured.',
      'Coaching: Baseline survey is not measured.',
      'Coaching: Site visits is not measured.',
      'Coaching: Interviews · Baseline survey is not applicable — neither strand has evidence on this construct, so there is no fit to record.',
      'Coaching: no meta-inference written yet.',
    ])
    // A row whose only pair is not applicable has no fit to record — never "no fit recorded".
    expect(checks.filter(c => c.rowKey === 'r2').map(c => c.kind)).not.toContain('no_fit')
  })

  it('#1659: a strand not measured says the server’s reason, in the strand’s own noun — an absent one says no cause', () => {
    const checks = displayChecks(explicit(), response([
      result('r1', 'covers', 'covers', 'not_measured', { ob: V.STRAND_NOT_MEASURED_NOTHING_BOUND }),
      result('r2', 'not_measured', 'not_measured', 'not_measured', { iv: V.STRAND_NOT_MEASURED_BOUND_GONE, sv: V.STRAND_NOT_MEASURED_NOTHING_BOUND }),
    ]), 'all').filter(c => c.kind === 'not_measured')
    expect(checks.map(c => c.text)).toEqual([
      'Planning: Site visits is not measured — no code bound.',
      'Coaching: Interviews is not measured — what it binds is no longer in this project.',
      'Coaching: Baseline survey is not measured — no variable bound.',
      'Coaching: Site visits is not measured.',
    ])
  })

  const stamped = (scope: 'all' | number | null) => readDisplay({ ...explicit(), rows: [{ key: 'r1', construct: 'Planning', bindings: { iv: { code_ids: [31] }, sv: { column_ids: [21] } },
    fits: [{ strands: ['iv', 'sv'], fit: 'confirmation' }], meta_inference: { text: 'Both say so.' },
    baseline: { hash: 'h', cells: { 'code:31@iv:High': '9 of 9' }, stamped_at: '2026-11-01', scope } }] })

  it('a recorded fit and a written meta-inference close their checks; numbers that moved open one', () => {
    const checks = displayChecks(stamped('all'), response([result('r1', 'covers', 'covers')]), 'all')
    expect(checks.map(c => c.kind)).toEqual(['not_measured', 'drift'])
    expect(checks[1].text).toBe('Planning: the numbers moved since they were saved with its meta-inference.')
  })

  it('#1672 D354: numbers saved under another coder view (or an unrecorded one) are not compared — no "moved" check', () => {
    // The open construct says "read under another coder view" here; Checking must not say "moved".
    expect(displayChecks(stamped(7), response([result('r1', 'covers', 'covers')]), 'all').map(c => c.kind)).toEqual(['not_measured'])
    expect(displayChecks(stamped(null), response([result('r1', 'covers', 'covers')]), 'all').map(c => c.kind)).toEqual(['not_measured'])
    // POSITIVE CONTROL: the same stamp read in its own view (a blind coder 7) is compared.
    expect(displayChecks(stamped(7), response([result('r1', 'covers', 'covers')]), 7).map(c => c.kind)).toEqual(['not_measured', 'drift'])
  })

  it('each shipped check is one entry: leaving one out removes exactly its sentences', () => {
    expect(SHIPPED_CHECKS).toEqual(['not_measured', 'not_applicable', 'no_fit', 'no_meta', 'drift'])
    const without = displayChecks(explicit(), response([result('r1', 'covers', 'covers')]), 'all', SHIPPED_CHECKS.filter(k => k !== 'no_meta'))
    expect(without.map(c => `${c.rowKey}:${c.kind}`)).toEqual(['r1:not_measured', 'r1:no_fit', 'r2:not_applicable'])
  })

  it('before the numbers answer, it claims nothing that rests on them (the bindings decide "not applicable")', () => {
    const checks = displayChecks(explicit(), null, 'all')
    expect(checks.map(c => `${c.rowKey}:${c.kind}`)).toEqual(['r1:no_fit', 'r1:no_meta', 'r2:not_applicable', 'r2:no_meta'])
  })
})
