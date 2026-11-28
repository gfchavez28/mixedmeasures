// Track J · J3-2b: pure divergent-code reconcile helpers for the merge flow.
// Kept out of the page component so the new/collapse/link decision logic that builds the
// `code_mapping` wire payload — and the provenance "merge plan" the review step renders —
// is unit-testable. Decisions are keyed by the file code's stable `uuid`.

import type { MergeCodePreview, MergeCodeCandidate, CodeMapping, CodeMappingDecision } from './api'
import type { MagnitudeScale } from './magnitude'

// Name-similarity bars (0–1, matching the backend `similarity` scale). Link is offered at
// a "close" name match; bulk Collapse uses a STRICTER "near-exact" bar because collapse is
// destructive (it removes the incoming code). These mirror the backend confident threshold.
export const MERGE_LINK_BAR = 0.70
export const MERGE_COLLAPSE_BAR = 0.95

/** A local code, the minimum shape this module needs (from `codesApi.list`). */
export interface LocalCodeLite {
  id: number
  name: string
  color: string | null
  /** #869: the code's declared rating scale, so a reconcile target chosen from
   * "all your codes" can be compared with the file code's too. */
  magnitude_scale?: MagnitudeScale | null
}

/**
 * Smart default per divergent code (D-2, conservative): ALWAYS `new`. A confident
 * name-match is surfaced in the UI as a ranked opt-in, never auto-selected — collapse is
 * destructive and link changes the codebook, so the researcher chooses them deliberately.
 */
export function defaultCodeDecisions(previews: MergeCodePreview[]): Record<string, CodeMappingDecision> {
  return Object.fromEntries(previews.map(p => [p.uuid, { action: 'new' } as CodeMappingDecision]))
}

export function bestCandidate(p: MergeCodePreview): MergeCodeCandidate | null {
  return p.candidates[0] ?? null
}

/** Default combined label for a link group: local name first, then the incoming name. */
export function combinedLabel(localName: string, fileName: string): string {
  return `${localName} / ${fileName}`.slice(0, 255)
}

export type BulkCodeAction = 'new' | 'collapse' | 'link'

/**
 * How a code's best name match reads on its row — ONE vocabulary for the row note and
 * the bulk buttons (#1763 IW-16). "Exact" was ≥99% on the row while *Collapse exact
 * matches* acted at ≥95%, so a 96% row said *Close name match* and was collapsed by a
 * button about EXACT ones. `near-exact` is exactly the collapse bar; `close`, the link bar.
 */
export function nameMatchKind(similarity: number): 'exact' | 'near-exact' | 'close' {
  const pct = namePercent(similarity)
  if (pct >= 99) return 'exact'
  return pct >= Math.round(MERGE_COLLAPSE_BAR * 100) ? 'near-exact' : 'close'
}

/**
 * A name match as the whole percent the screen prints — FLOORED, so a printed figure
 * never claims a bar the match does not reach (#1763's review: 0.9474 printed "95%"
 * under "Close", beside a footnote saying Collapse acts at ≥95%). The tier above is
 * read from this same number, and it agrees with `bulkCodeTargets`' raw comparison
 * for the server's 4-decimal similarities. The epsilon keeps 0.95 at 95.
 */
export function namePercent(similarity: number): number {
  return Math.floor(similarity * 100 + 1e-9)
}

/**
 * The rows a bulk action would CHANGE — the one predicate `applyBulkCode` acts on and
 * the buttons ask before they are offered (#1763 IW-15/16). `new` resets every row not
 * already new. `collapse` / `link` fill in only rows still at `new` whose best candidate
 * clears the bar (collapse's is stricter) — they never replace a Collapse or Link already
 * chosen, by hand or by the other button: *Link close matches* used to overwrite an
 * earlier *Collapse exact matches* in silence, since ≥95% is inside ≥70%.
 */
export function bulkCodeTargets(
  action: BulkCodeAction,
  previews: MergeCodePreview[],
  decisions: Record<string, CodeMappingDecision>,
): MergeCodePreview[] {
  const isNew = (p: MergeCodePreview) => (decisions[p.uuid]?.action ?? 'new') === 'new'
  if (action === 'new') return previews.filter(p => !isNew(p))
  const bar = action === 'collapse' ? MERGE_COLLAPSE_BAR : MERGE_LINK_BAR
  return previews.filter(p => {
    const best = bestCandidate(p)
    return isNew(p) && !!best && best.similarity >= bar
  })
}

/**
 * Apply a bulk action across the divergent codes it targets (`bulkCodeTargets`):
 * `collapse` / `link` aim each at its best candidate; every other row is left untouched.
 */
export function applyBulkCode(
  action: BulkCodeAction,
  previews: MergeCodePreview[],
  decisions: Record<string, CodeMappingDecision>,
  localNameById: Record<number, string>,
): Record<string, CodeMappingDecision> {
  const next = { ...decisions }
  if (action === 'new') {
    // Writes EVERY row, so a row with no decision yet gets an explicit one; on the
    // rows already new that changes nothing, so the rows changed are the targets.
    for (const p of previews) next[p.uuid] = { action: 'new' }
    return next
  }
  for (const p of bulkCodeTargets(action, previews, decisions)) {
    const best = bestCandidate(p)
    if (!best) continue // never: a target has a best candidate by construction
    next[p.uuid] = action === 'collapse'
      ? { action: 'collapse', target_code_id: best.code_id }
      : {
          action: 'link',
          target_code_id: best.code_id,
          combined_label: combinedLabel(localNameById[best.code_id] ?? best.name, p.name),
        }
  }
  return next
}

/** Why a bulk button cannot act — completes its name (`lib/mode-disabled.ts`). */
export const BULK_CODE_BLOCKED: Record<BulkCodeAction, string> = {
  new: 'every code is already set to Add as new',
  collapse: 'no code still set to Add as new has a near-exact name match',
  link: 'no code still set to Add as new has a close name match',
}

/**
 * Build the `code_mapping` wire payload from the per-code decisions. Keyed by the file
 * code's uuid. `combined_label` is sent only when set (else the backend defaults it).
 */
export function buildCodeMapping(
  previews: MergeCodePreview[],
  decisions: Record<string, CodeMappingDecision>,
): CodeMapping {
  const out: CodeMapping = {}
  for (const p of previews) {
    const d = decisions[p.uuid]
    if (!d) continue
    if (d.action === 'new') out[p.uuid] = { action: 'new' }
    else if (d.action === 'collapse') out[p.uuid] = { action: 'collapse', target_code_id: d.target_code_id }
    else out[p.uuid] = d.combined_label
      ? { action: 'link', target_code_id: d.target_code_id, combined_label: d.combined_label }
      : { action: 'link', target_code_id: d.target_code_id }
  }
  return out
}

/** Running tally of the decisions for the reconcile footer. */
export function codeDecisionSummary(
  decisions: Record<string, CodeMappingDecision>,
): { newCount: number; collapsed: number; linked: number } {
  let newCount = 0, collapsed = 0, linked = 0
  for (const d of Object.values(decisions)) {
    if (d.action === 'new') newCount++
    else if (d.action === 'collapse') collapsed++
    else linked++
  }
  return { newCount, collapsed, linked }
}

// ── Provenance "merge plan" for the review matrix ────────────────────────────

export interface MergeReviewSide {
  name: string
  color: string | null
}
export interface MergeReviewRow {
  kind: 'unchanged' | 'collapse-target' | 'link-group' | 'new'
  /** The merged-codebook label: the group label for a link, else the surviving code name. */
  finalName: string
  finalColor: string | null
  /** Your-codebook side (null for a brand-new incoming code). */
  local: MergeReviewSide | null
  /** Incoming-file side (null for an unchanged local code). `removed` = collapsed away. */
  incoming: (MergeReviewSide & { status: 'new' | 'removed' }) | null
}

/**
 * Compute the provenance rows the review matrix renders, purely from the local codebook +
 * the divergent-code previews + the reconcile decisions (no backend call). A local code is
 * an unchanged row unless it's the target of a collapse (it absorbs the incoming code) or a
 * link (it becomes a group with the incoming code). Each divergent code with `new` adds its
 * own row; `collapse`/`link` codes fold into their target's row.
 */
export function buildMergePlan(
  localCodes: LocalCodeLite[],
  previews: MergeCodePreview[],
  decisions: Record<string, CodeMappingDecision>,
): MergeReviewRow[] {
  // target_code_id -> the divergent codes resolving onto it (first wins for the row label).
  const byTarget = new Map<number, { p: MergeCodePreview; d: CodeMappingDecision }[]>()
  for (const p of previews) {
    const d = decisions[p.uuid]
    if (!d || d.action === 'new') continue
    const list = byTarget.get(d.target_code_id) ?? []
    list.push({ p, d })
    byTarget.set(d.target_code_id, list)
  }

  const rows: MergeReviewRow[] = localCodes.map(lc => {
    const targeting = byTarget.get(lc.id)
    if (targeting && targeting.length) {
      const linked = targeting.find(t => t.d.action === 'link')
      const first = linked ?? targeting[0]
      if (first.d.action === 'link') {
        const label = (first.d.combined_label || combinedLabel(lc.name, first.p.name))
        return {
          kind: 'link-group', finalName: label, finalColor: lc.color,
          local: { name: lc.name, color: lc.color },
          incoming: { name: first.p.name, color: first.p.color, status: 'new' },
        }
      }
      return {
        kind: 'collapse-target', finalName: lc.name, finalColor: lc.color,
        local: { name: lc.name, color: lc.color },
        incoming: { name: first.p.name, color: first.p.color, status: 'removed' },
      }
    }
    return {
      kind: 'unchanged', finalName: lc.name, finalColor: lc.color,
      local: { name: lc.name, color: lc.color }, incoming: null,
    }
  })

  for (const p of previews) {
    if (decisions[p.uuid]?.action === 'new') {
      rows.push({
        kind: 'new', finalName: p.name, finalColor: p.color,
        local: null, incoming: { name: p.name, color: p.color, status: 'new' },
      })
    }
  }
  return rows
}
