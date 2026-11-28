/**
 * Joint display slice 2 (r6, D316) — the guided flow's rules, pure: Listing · Matching · Checking ·
 * Pillar building · Write-up, after the Pillar Integration Process (Johnson, Grove & Clarke 2019)
 * and its extension (ePIP, Gauly, Ulahannan & Grove 2024). The dialog is
 * `components/canvas/joint-display/GuidedFlow.tsx`.
 *
 * What it keeps (r6-2):
 * - **It writes only the display's existing keys** — a row's `bindings` (Matching, the builder's own
 *   write) and, through the open construct's own editors, `fits` and `meta_inference`. No stored
 *   "guided" state: the open step is kept for the page's life only (`display-store`), so a display
 *   built step by step is the same document as one built by hand, and deferring this costs no format.
 * - **It never suggests** a match, a fit or a meta-inference (D169.1; the shipping tool has no AI):
 *   every construct is offered equally for a placement, in display order, and nothing is ranked.
 * - **Listing asks the display's OWN compute** (r6-4): a request over the display's strands binding
 *   every candidate code, so "has material" is exactly what a row binding the code would draw —
 *   the same sources, the same coder scope, the same denominators. A second derivation (the
 *   codebook's counts, the Content tab's) would answer a different question.
 * - **Its checks read what the screens read:** a strand not measured says the server's reason
 *   (#1659, `notMeasuredClause`); "numbers moved" is `rowMoved` (`rowDriftState`'s `moved`),
 *   compared only within the viewer's coder view (#1672 D354) — never the raw, scope-blind `rowDrift`.
 * - **A placement stops at the server's caps** — `MAX_IDS_PER_BINDING` per strand of a construct
 *   (D317) and `MAX_CONSTRUCTS` rows: past either, the whole display failed to compute.
 * - ⚠️ **The listing asks at most `MAX_CONSTRUCTS` rows of 50**, so a project with more than 5,000
 *   candidate codes is refused by the server and says *"The codes could not be listed"* — a stated
 *   limit (2026-11-24e review), not handled.
 */
import type { JointDisplayComputeRequest, JointDisplayComputeResponse, JointDisplayRowResult } from '@/lib/api/joint-display'
import type { AnalysisColumnItem, AnalysisDatasetGroup } from '@/lib/api/metrics'
import { isWithheld } from '@/lib/analysis-scope'
import {
  bindingOf, computeRequest, emptyRow, pairApplicable, resultStrands, rowMoved,
  type BaselineScope, type DisplayCoderScope, type JointDisplay, type JointDisplayRow,
} from '@/lib/joint-display'
import {
  displayStrands, pairNotApplicable, rowFits, rowStrands, strandTag, SURVEY_VARIABLE_TYPES,
} from '@/lib/joint-display-strands'
import {
  fitPairText, GUIDED_CHECK_TEXT, MAX_CONSTRUCTS, MAX_IDS_PER_BINDING, notMeasuredClause,
} from '@/lib/joint-display-vocabulary'

// ── Listing (r6-4) ────────────────────────────────────────────────────────────────────

/** The server's per-binding cap — the builder's ONE client constant (Q6, round-2 combine). */
export const LISTING_CODES_PER_ROW = MAX_IDS_PER_BINDING
const LISTING_ROW = '__listing__'
const CODE_KINDS = new Set(['codes', 'text_codes', 'observation_codes'])

/**
 * The display's own compute, asked for every candidate code at once: the display's strands, and
 * synthetic rows binding the codes (50 a row — the server's cap; its gather unions a strand's codes
 * across rows, so it is still ONE gather per strand). Variables are listed from the column list and
 * need no compute. Null with no grouping variable, no scope (D361), or no code strand.
 */
export function listingRequest(
  display: JointDisplay, scope: DisplayCoderScope | null, codeIds: number[],
): JointDisplayComputeRequest | null {
  const codeStrands = displayStrands(display).filter(s => CODE_KINDS.has(s.kind))
  if (codeStrands.length === 0 || codeIds.length === 0) return null
  const chunks: number[][] = []
  for (let i = 0; i < codeIds.length; i += LISTING_CODES_PER_ROW) chunks.push(codeIds.slice(i, i + LISTING_CODES_PER_ROW))
  const rows: JointDisplayRow[] = chunks.map((chunk, i) => ({
    ...emptyRow(),
    key: `${LISTING_ROW}${i}`,
    bindings: Object.fromEntries(codeStrands.map(s => [s.key, { code_ids: chunk, column_ids: [], marked_formed: false }])),
  }))
  return computeRequest({ ...display, rows }, scope)
}

export interface ListedItem {
  kind: 'code' | 'column'
  id: number
  name: string
  /** The name a NEW construct placed from it takes, when it differs from `name` (#1827 a's
   *  review: a variable's dataset names it in a mixed list, and a construct "Hours (Fall)" for a
   *  name no other dataset shares is no construct name). Absent = `name`. */
  rowName?: string
  /** What the display would draw for it, in the strand's own unit. */
  used: string | null
  /** The constructs it is on in this strand — empty = on none. */
  rows: string[]
}

export interface StrandListing {
  strandKey: string
  tag: string
  kind: string
  items: ListedItem[]
  /** Variables only: rating scores hidden while blind (#1615 D279). */
  withheld: number
  /** Variables only (#1827 a): the strand has no dataset of its own, so every dataset's are listed. */
  everyDataset?: boolean
  /** Variables only (#1827 a): more than one dataset is listed, so each item names its dataset. */
  namedByDataset?: boolean
}

/** A construct's name as the guided flow shows it — a nameless one by its position. */
export function constructName(row: JointDisplayRow, i: number): string {
  return row.construct.trim() || `Construct ${i + 1}`
}

function rowsBinding(display: JointDisplay, strandKey: string, kind: 'code' | 'column', id: number): string[] {
  return display.rows.flatMap((r, i) => {
    const b = bindingOf(r, strandKey)
    return (kind === 'code' ? b.code_ids : b.column_ids).includes(id) ? [constructName(r, i)] : []
  })
}

/**
 * Each code strand's codes WITH MATERIAL, from the listing compute: a participant strand's code
 * counted for at least one participant in a group; an observation strand's on at least one clip.
 * Codes with none are not listed (their count would be a 0 the display cannot draw either).
 */
export function codeListing(display: JointDisplay, response: JointDisplayComputeResponse): StrandListing[] {
  const listingRows = response.rows.filter(r => r.key.startsWith(LISTING_ROW))
  return displayStrands(display).filter(s => CODE_KINDS.has(s.kind)).map(s => {
    const items: ListedItem[] = []
    for (const row of listingRows) {
      const st = resultStrands(row)[s.key]
      if (!st) continue
      for (const c of st.codes) {
        const count = c.cells.reduce((n, x) => n + x.count, 0)
        if (count === 0) continue
        const n = c.cells.reduce((m, x) => m + x.n, 0)
        items.push({ kind: 'code', id: c.code_id, name: c.name, rows: rowsBinding(display, s.key, 'code', c.code_id),
          used: s.kind === 'text_codes' ? `${count} of ${n} who answered` : `${count} of ${n} participants` })
      }
      for (const o of st.observation_codes) {
        if (o.observations === 0) continue
        items.push({ kind: 'code', id: o.code_id, name: o.name, rows: rowsBinding(display, s.key, 'code', o.code_id),
          used: `${o.observations} of ${o.of_observations} ${o.of_observations === 1 ? 'observation' : 'observations'}` })
      }
    }
    return { strandKey: s.key, tag: strandTag(display, s), kind: s.kind, items, withheld: 0 }
  })
}

/**
 * Each survey strand's variables: every column of its dataset a cell can summarise (the builder's
 * own type set), the grouping variable left out (it forms the groups — D171 labels it on a row, it
 * is not a finding to place), the rating scores hidden while blind and counted (#1615 D279). A
 * strand over ANY dataset (slice 1's implicit strand) lists every dataset's.
 */
export function variableListing(
  display: JointDisplay, datasets: AnalysisDatasetGroup[],
): StrandListing[] {
  return displayStrands(display).filter(s => s.kind === 'variables').map(s => {
    const pool: { c: AnalysisColumnItem; dataset: string }[] = datasets
      .filter(ds => s.dataset_id == null || ds.id === s.dataset_id)
      .flatMap(ds => ds.columns.map(c => ({ c, dataset: ds.name })))
      .filter(({ c }) => SURVEY_VARIABLE_TYPES.has(c.column_type) && c.id !== display.group_by_column_id)
    const shown = pool.filter(({ c }) => !isWithheld(c))
    const label = (c: AnalysisColumnItem) => c.column_name || c.column_text || `Column ${c.id}`
    // #1827 (a): a strand with no dataset of its own mixes every dataset's variables in one list
    // under one heading, so once more than one dataset is listed EVERY item names its dataset —
    // which also keeps #1777's rule (a name two datasets share could not be told apart, in the
    // list or in its placement control). A strand over one dataset cannot list a name twice.
    // A NEW construct placed from an item keeps #1777's naming: its dataset only when another
    // dataset shares the name (`rowName`).
    const everyDataset = s.dataset_id == null
    const namedByDataset = everyDataset && new Set(shown.map(({ dataset }) => dataset)).size > 1
    const seen = new Map<string, number>()
    for (const { c } of shown) seen.set(label(c), (seen.get(label(c)) ?? 0) + 1)
    return {
      strandKey: s.key, tag: strandTag(display, s), kind: s.kind, withheld: pool.length - shown.length,
      everyDataset, namedByDataset,
      items: shown.map(({ c, dataset }) => {
        const named = `${label(c)} (${dataset})`
        return {
          kind: 'column' as const, id: c.id,
          name: namedByDataset ? named : label(c),
          ...(namedByDataset ? { rowName: (seen.get(label(c)) ?? 0) > 1 ? named : label(c) } : {}),
          used: null, rows: rowsBinding(display, s.key, 'column', c.id),
        }
      }),
    }
  })
}

/** Listing's count — the items on no construct, per kind (r6-4: shown, never enforced). */
export function unplacedCounts(listings: StrandListing[]): { codes: number; variables: number } {
  let codes = 0
  let variables = 0
  for (const l of listings) for (const it of l.items) if (it.rows.length === 0) { if (it.kind === 'code') codes++; else variables++ }
  return { codes, variables }
}

// ── Matching (r6-5) ───────────────────────────────────────────────────────────────────

/** Where a placement goes: an existing construct's key, or a new construct named after the item. */
export type PlacementTarget = { rowKey: string } | { newRow: true }

/** Does the display already hold the server's row cap (`MAX_CONSTRUCTS`, r3-3)? A 101st row
 *  made the whole display fail to compute, in every view and export. */
export function constructsFull(display: JointDisplay): boolean {
  return display.rows.length >= MAX_CONSTRUCTS
}

/** Does this construct's binding from the strand already hold the server's cap of this kind? */
export function bindingFull(row: JointDisplayRow, strandKey: string, kind: 'code' | 'column'): boolean {
  const b = bindingOf(row, strandKey)
  return (kind === 'code' ? b.code_ids : b.column_ids).length >= MAX_IDS_PER_BINDING
}

/**
 * Place a listed item on a construct — the builder's write (`row.bindings[strand]`), nothing
 * else. A new construct is named after the item, the one name the researcher has given it so far;
 * they rename it as they like. Placing an item already there, on a construct whose binding is at
 * the cap (D317), or on a new construct past the display's row cap, changes nothing.
 */
export function placeItem(
  display: JointDisplay, target: PlacementTarget, strandKey: string, item: Pick<ListedItem, 'kind' | 'id' | 'name' | 'rowName'>,
): JointDisplay {
  const field = item.kind === 'code' ? 'code_ids' : 'column_ids'
  if ('newRow' in target) {
    if (constructsFull(display)) return display
    const row = emptyRow(item.rowName ?? item.name)
    row.bindings = { [strandKey]: { code_ids: [], column_ids: [], marked_formed: false, [field]: [item.id] } }
    return { ...display, rows: [...display.rows, row] }
  }
  return {
    ...display,
    rows: display.rows.map(r => {
      if (r.key !== target.rowKey) return r
      const b = bindingOf(r, strandKey)
      if (b[field].includes(item.id) || bindingFull(r, strandKey, item.kind)) return r
      return { ...r, bindings: { ...r.bindings, [strandKey]: { ...b, [field]: [...b[field], item.id] } } }
    }),
  }
}

// ── Checking (r6-6) ───────────────────────────────────────────────────────────────────

export type CheckKind = 'not_measured' | 'not_applicable' | 'no_fit' | 'no_meta' | 'drift'

export interface DisplayCheck { kind: CheckKind; rowKey: string; text: string }

/**
 * r6-6 — the checks that ship, in this order. Each is ONE entry, so cutting one is one line, and
 * each is DERIVED from what the display already reads (the bindings, the compute's derived status,
 * the recorded fits and meta-inference, the drift baseline). None grades the display or calls a
 * row consistent: a check says what is not there yet, never what should be.
 */
export const SHIPPED_CHECKS: readonly CheckKind[] = ['not_measured', 'not_applicable', 'no_fit', 'no_meta', 'drift']

/** `viewer` is the compute scope's `baselineScopeOf` — the open construct's drift reads the same. */
export function displayChecks(
  display: JointDisplay, response: Pick<JointDisplayComputeResponse, 'rows'> | null, viewer: BaselineScope | null,
  kinds: readonly CheckKind[] = SHIPPED_CHECKS,
): DisplayCheck[] {
  const results = new Map<string, JointDisplayRowResult>((response?.rows ?? []).map(r => [r.key, r]))
  const out: DisplayCheck[] = []
  display.rows.forEach((row, i) => {
    const name = constructName(row, i)
    const result = results.get(row.key) ?? null
    const add = (kind: CheckKind, text: string) => { if (kinds.includes(kind)) out.push({ kind, rowKey: row.key, text }) }
    if (result) {
      for (const rs of rowStrands(display, result)) {
        if (rs.notMeasured) add('not_measured', GUIDED_CHECK_TEXT.not_measured(name, rs.tag, notMeasuredClause(rs.notMeasuredReason, rs.strand.kind)))
      }
    }
    const fits = rowFits(display, row)
    // Not applicable: with the numbers, the derived status or a recorded silence (r2-8); before
    // them, the bindings alone (the model's `pairApplicable`) — never a claim the numbers could refute.
    const notApplicable = (f: (typeof fits)[number]) => (result
      ? pairNotApplicable(display, row, result, f.pair) : !pairApplicable(row, [f.pair[0].key, f.pair[1].key]))
    const applicable = fits.filter(f => !notApplicable(f))
    for (const f of fits) {
      if (notApplicable(f)) {
        add('not_applicable', GUIDED_CHECK_TEXT.not_applicable(name, fitPairText(strandTag(display, f.pair[0]), strandTag(display, f.pair[1]))))
      }
    }
    if (applicable.length > 0 && applicable.every(f => f.fit == null)) add('no_fit', GUIDED_CHECK_TEXT.no_fit(name))
    if (!row.meta_inference?.text.trim()) add('no_meta', GUIDED_CHECK_TEXT.no_meta(name))
    if (result && rowMoved(row.baseline, result, viewer)) add('drift', GUIDED_CHECK_TEXT.drift(name))
  })
  return out
}
