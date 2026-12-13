/**
 * #1904 — the words and the order of the four coding pages' row menus: the conversation
 * (`components/SegmentRow.tsx`), the document (`pages/DocumentCodingWorkbench.tsx`), the
 * observation (`pages/ObservationWorkbench.tsx`) and Text Coding
 * (`components/TextCodingContextMenu.tsx`). Each page built its own menu, and they drifted: the
 * observation said *Quote Clip* where the others said *Quote*, a selection's merge read three
 * ways (*Merge Selected (2 segments)*, *Merge 2 Segments*, *Merge Selected Clips*), the
 * observation listed *Next* before *Previous* and put its copy items in the middle, and the
 * conversation quoted selected words as *Save Excerpt*. Decided on pictures 2026-12-11g
 * (the internal design notes).
 *
 * **The order, one group each, separators between:**
 *  1. coding — Apply Code ▸ · Add Note · Rate “…”… · Quote / Unquote, then the page's own quote
 *     items (*Quote Selected Text*, *Add Note to Quoted Segment*, *Quote a Portion…*);
 *  2. edit — Edit Text (F2) / Rename Label · Split … · Merge with Previous · Merge with Next ·
 *     Merge Selected (N …) · the page's own (Group Selected, Unmerge, Rejoin, Delete Clip);
 *  3. the page's own — Mark as Facilitator · Set Speaker Color (the conversation);
 *  4. copy, last — Copy Text / Copy Label · Copy Timecode Range · Copy as Quote.
 *
 * ⚠️ A shared verb is spelled ONLY here; `row-menu-vocabulary.test.ts` fails a menu file that
 * writes one as a literal, or that lists the shared verbs out of this order.
 */
export const ROW_MENU = {
  applyCode: 'Apply Code',
  addNote: 'Add Note',
  quote: 'Quote',
  unquote: 'Unquote',
  quoteSelectedText: 'Quote Selected Text',
  editText: 'Edit Text (F2)',
  mergeWithPrevious: 'Merge with Previous',
  mergeWithNext: 'Merge with Next',
  copyText: 'Copy Text',
  copyAsQuote: 'Copy as Quote',
} as const

export type RowMenuVerb = keyof typeof ROW_MENU | 'mergeSelected'

/**
 * The shared verbs in the order every menu lists them (Quote and Unquote are one slot). The
 * conversation's *Quote Selected Text* is not in it: it shows only with words selected, and
 * *Quote* / *Unquote* only without, so the two never stand in one menu.
 */
export const ROW_MENU_ORDER: readonly RowMenuVerb[] = [
  'applyCode', 'addNote', 'quote', 'editText',
  'mergeWithPrevious', 'mergeWithNext', 'mergeSelected', 'copyText', 'copyAsQuote',
]

/**
 * *Merge Selected (2 segments)* / *(3 clips)*. With fewer than two selected (the observation
 * offers the item disabled then), no count: *Merge Selected Clips*.
 */
export function mergeSelectedLabel(count: number, unit: 'segments' | 'clips'): string {
  return count > 1
    ? `Merge Selected (${count} ${unit})`
    : `Merge Selected ${unit === 'clips' ? 'Clips' : 'Segments'}`
}
