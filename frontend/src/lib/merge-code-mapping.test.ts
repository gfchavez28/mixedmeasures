import { describe, it, expect } from 'vitest'
import type { MergeCodePreview, MergeCodeCandidate } from './api'
import {
  defaultCodeDecisions, combinedLabel, applyBulkCode, buildCodeMapping,
  codeDecisionSummary, buildMergePlan, MERGE_LINK_BAR, MERGE_COLLAPSE_BAR,
  bulkCodeTargets, nameMatchKind, namePercent,
  type LocalCodeLite,
} from './merge-code-mapping'

function cand(over: Partial<MergeCodeCandidate> = {}): MergeCodeCandidate {
  return { code_id: 1, name: 'Empathy', description: null, usage: 3, similarity: 0.88, confident: true, magnitude_scale: null, ...over }
}
function preview(over: Partial<MergeCodePreview> = {}): MergeCodePreview {
  return {
    uuid: 'u-1', name: 'Empathic', description: 'def', color: '#7c3aed',
    category_name: null, file_app_count: 12, candidates: [cand()], magnitude_scale: null, ...over,
  }
}
function local(over: Partial<LocalCodeLite> = {}): LocalCodeLite {
  return { id: 1, name: 'Empathy', color: '#6d28d9', ...over }
}

describe('defaultCodeDecisions (D-2 conservative)', () => {
  it('defaults every divergent code to "new", even a confident match', () => {
    const p = preview({ uuid: 'u-9', candidates: [cand({ similarity: 1, confident: true })] })
    expect(defaultCodeDecisions([p])).toEqual({ 'u-9': { action: 'new' } })
  })
})

describe('combinedLabel', () => {
  it('puts the local name first, then the incoming name', () => {
    expect(combinedLabel('Empathy', 'Empathic')).toBe('Empathy / Empathic')
  })
  it('caps at 255 chars', () => {
    expect(combinedLabel('a'.repeat(200), 'b'.repeat(200)).length).toBe(255)
  })
})

describe('applyBulkCode (stricter bar for the destructive collapse)', () => {
  const exact = preview({ uuid: 'exact', name: 'Active listening', candidates: [cand({ code_id: 2, name: 'Active Listening', similarity: 1.0 })] })
  const close = preview({ uuid: 'close', name: 'Empathic', candidates: [cand({ code_id: 1, name: 'Empathy', similarity: 0.88 })] })
  const weak = preview({ uuid: 'weak', name: 'Power', candidates: [cand({ code_id: 3, name: 'Role', similarity: 0.2, confident: false })] })
  const previews = [exact, close, weak]
  const names = { 1: 'Empathy', 2: 'Active Listening', 3: 'Role' }

  it('"new" resets everything', () => {
    const start = { exact: { action: 'collapse' as const, target_code_id: 2 } }
    expect(applyBulkCode('new', previews, start, names)).toEqual({
      exact: { action: 'new' }, close: { action: 'new' }, weak: { action: 'new' },
    })
  })

  it('"collapse" hits only near-exact (≥0.95) matches; close/weak untouched', () => {
    const out = applyBulkCode('collapse', previews, {}, names)
    expect(out.exact).toEqual({ action: 'collapse', target_code_id: 2 })
    expect(out.close).toBeUndefined() // 0.88 is below the 0.95 collapse bar
    expect(out.weak).toBeUndefined()
  })

  it('"link" hits close (≥0.70) matches and carries a combined label', () => {
    const out = applyBulkCode('link', previews, {}, names)
    expect(out.exact).toEqual({ action: 'link', target_code_id: 2, combined_label: 'Active Listening / Active listening' })
    expect(out.close).toEqual({ action: 'link', target_code_id: 1, combined_label: 'Empathy / Empathic' })
    expect(out.weak).toBeUndefined() // 0.2 below the 0.70 link bar
  })

  it('bars are link 0.70 < collapse 0.95', () => {
    expect(MERGE_LINK_BAR).toBeLessThan(MERGE_COLLAPSE_BAR)
  })

  it('#1763 IW-16: "link" never replaces a collapse — not one the other button made, not one made by hand', () => {
    const start = defaultCodeDecisions(previews)
    const collapsed = applyBulkCode('collapse', previews, start, names)
    const out = applyBulkCode('link', previews, collapsed, names)
    expect(out.exact).toEqual({ action: 'collapse', target_code_id: 2 }) // was overwritten with a link
    expect(out.close).toEqual({ action: 'link', target_code_id: 1, combined_label: 'Empathy / Empathic' })
    const handLinked = { ...start, exact: { action: 'link' as const, target_code_id: 3, combined_label: 'Role / Active listening' } }
    expect(applyBulkCode('collapse', previews, handLinked, names).exact).toEqual(handLinked.exact)
  })
})

describe('#1763 IW-15/16 — what a bulk button would change', () => {
  const exact = preview({ uuid: 'exact', name: 'Active listening', candidates: [cand({ code_id: 2, name: 'Active Listening', similarity: 1.0 })] })
  const near = preview({ uuid: 'near', name: 'Trust building', candidates: [cand({ code_id: 4, name: 'Trust-building', similarity: 0.96 })] })
  const close = preview({ uuid: 'close', name: 'Empathic', candidates: [cand({ code_id: 1, name: 'Empathy', similarity: 0.88 })] })
  const weak = preview({ uuid: 'weak', name: 'Power', candidates: [cand({ code_id: 3, name: 'Role', similarity: 0.2, confident: false })] })
  const previews = [exact, near, close, weak]
  const ids = (ps: { uuid: string }[]) => ps.map(p => p.uuid)

  it('on arrival "Add all as new" changes nothing — every row is already new (IW-15)', () => {
    expect(bulkCodeTargets('new', previews, defaultCodeDecisions(previews))).toEqual([])
  })

  it('collapse targets near-exact AND exact rows; link every row at or past the link bar', () => {
    const start = defaultCodeDecisions(previews)
    expect(ids(bulkCodeTargets('collapse', previews, start))).toEqual(['exact', 'near'])
    expect(ids(bulkCodeTargets('link', previews, start))).toEqual(['exact', 'near', 'close'])
  })

  it('after a collapse, link targets only what is still new, and "new" targets what changed', () => {
    const collapsed = applyBulkCode('collapse', previews, defaultCodeDecisions(previews), {})
    expect(ids(bulkCodeTargets('link', previews, collapsed))).toEqual(['close'])
    expect(ids(bulkCodeTargets('collapse', previews, collapsed))).toEqual([])
    expect(ids(bulkCodeTargets('new', previews, collapsed))).toEqual(['exact', 'near'])
  })

  it('the targets ARE what the action changes — one predicate for the button and the act', () => {
    const states = [
      defaultCodeDecisions(previews),
      applyBulkCode('collapse', previews, defaultCodeDecisions(previews), {}),
      applyBulkCode('link', previews, defaultCodeDecisions(previews), {}),
    ]
    for (const decisions of states) {
      for (const action of ['new', 'collapse', 'link'] as const) {
        const after = applyBulkCode(action, previews, decisions, {})
        const changed = previews.filter(p => JSON.stringify(after[p.uuid]) !== JSON.stringify(decisions[p.uuid]))
        expect(ids(changed)).toEqual(ids(bulkCodeTargets(action, previews, decisions)))
      }
    }
  })

  it('a row note and the buttons share one vocabulary (IW-16: "exact" was ≥99% on the row, ≥95% on the button)', () => {
    expect(nameMatchKind(1.0)).toBe('exact')
    expect(nameMatchKind(0.99)).toBe('exact')
    expect(nameMatchKind(0.96)).toBe('near-exact')
    expect(nameMatchKind(MERGE_COLLAPSE_BAR)).toBe('near-exact')
    expect(nameMatchKind(0.94)).toBe('close')
  })

  it('the printed percent never claims a bar the match misses — floored, and the tier reads it (the review’s 0.9474)', () => {
    // "Parental involvement" vs "Parent involvement" is 0.9474: rounded it printed
    // "95%" beside "Close" and a footnote saying Collapse acts at ≥95%.
    expect(namePercent(0.9474)).toBe(94)
    expect(nameMatchKind(0.9474)).toBe('close')
    expect(namePercent(0.95)).toBe(95)
    expect(namePercent(0.7)).toBe(70)
    expect(nameMatchKind(0.9899)).toBe('near-exact') // 98%: not "exact"
    // …and the tier agrees with what the bulk Collapse acts on, either side of its bar.
    for (const similarity of [0.9474, 0.9499, 0.95, 0.9501]) {
      const p = preview({ uuid: 'p', candidates: [cand({ similarity })] })
      const collapses = bulkCodeTargets('collapse', [p], defaultCodeDecisions([p])).length === 1
      expect(collapses).toBe(nameMatchKind(similarity) !== 'close')
    }
  })
})

describe('buildCodeMapping (wire payload, keyed by uuid)', () => {
  it('emits each action shape; sends combined_label only when set', () => {
    const ps = [preview({ uuid: 'a' }), preview({ uuid: 'b' }), preview({ uuid: 'c' }), preview({ uuid: 'd' })]
    const out = buildCodeMapping(ps, {
      a: { action: 'new' },
      b: { action: 'collapse', target_code_id: 5 },
      c: { action: 'link', target_code_id: 6, combined_label: 'X / Y' },
      d: { action: 'link', target_code_id: 7 },
    })
    expect(out).toEqual({
      a: { action: 'new' },
      b: { action: 'collapse', target_code_id: 5 },
      c: { action: 'link', target_code_id: 6, combined_label: 'X / Y' },
      d: { action: 'link', target_code_id: 7 },
    })
  })

  it('skips codes with no decision', () => {
    expect(buildCodeMapping([preview({ uuid: 'z' })], {})).toEqual({})
  })
})

describe('codeDecisionSummary', () => {
  it('tallies the three actions', () => {
    expect(codeDecisionSummary({
      a: { action: 'new' }, b: { action: 'new' },
      c: { action: 'collapse', target_code_id: 1 },
      d: { action: 'link', target_code_id: 2 },
    })).toEqual({ newCount: 2, collapsed: 1, linked: 1 })
  })
})

describe('buildMergePlan (provenance rows)', () => {
  const locals = [local({ id: 1, name: 'Empathy' }), local({ id: 2, name: 'Active Listening' }), local({ id: 3, name: 'Guilt' })]

  it('unchanged local code → unchanged row, no incoming', () => {
    const rows = buildMergePlan(locals, [], {})
    expect(rows).toHaveLength(3)
    expect(rows[0]).toMatchObject({ kind: 'unchanged', finalName: 'Empathy', incoming: null })
  })

  it('collapse → the target row absorbs the incoming code (struck/removed)', () => {
    const p = preview({ uuid: 'p', name: 'Active listening' })
    const rows = buildMergePlan(locals, [p], { p: { action: 'collapse', target_code_id: 2 } })
    const row = rows.find(r => r.finalName === 'Active Listening')!
    expect(row.kind).toBe('collapse-target')
    expect(row.incoming).toEqual({ name: 'Active listening', color: '#7c3aed', status: 'removed' })
    // no separate row for the collapsed code
    expect(rows.filter(r => r.kind === 'new')).toHaveLength(0)
  })

  it('link → the target row becomes a group with the incoming code kept', () => {
    const p = preview({ uuid: 'p', name: 'Empathic' })
    const rows = buildMergePlan(locals, [p], { p: { action: 'link', target_code_id: 1, combined_label: 'Empathy / Empathic' } })
    const row = rows.find(r => r.kind === 'link-group')!
    expect(row.finalName).toBe('Empathy / Empathic')
    expect(row.local).toEqual({ name: 'Empathy', color: '#6d28d9' })
    expect(row.incoming).toEqual({ name: 'Empathic', color: '#7c3aed', status: 'new' })
  })

  it('new → its own row, absent on the local side', () => {
    const p = preview({ uuid: 'p', name: 'Power & Control', color: '#d97706' })
    const rows = buildMergePlan(locals, [p], { p: { action: 'new' } })
    const row = rows.find(r => r.kind === 'new')!
    expect(row).toMatchObject({ finalName: 'Power & Control', local: null })
    expect(row.incoming).toEqual({ name: 'Power & Control', color: '#d97706', status: 'new' })
  })
})
