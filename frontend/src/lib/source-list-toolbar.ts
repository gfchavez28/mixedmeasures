/**
 * The constants the shared source-list toolbar and its pages use (#1008).
 *
 * Kept out of `components/SourceListToolbar.tsx` so that file exports only its
 * component — React Fast Refresh cannot hot-reload a module that also exports
 * values, and the lint gate flags it.
 */
import type { SortDirection, SourceSortKey } from './source-list-sort'

/** A secondary tab-row control: neutral, never section-coloured (the accent is the CTA's). */
export const SOURCE_TAB_CLASS =
  'px-3 py-1.5 rounded-md text-sm font-medium text-mm-text-muted hover:text-mm-text transition-colors inline-flex items-center gap-1.5 border border-mm-surface-border hover:border-mm-text-muted'

/** One sort choice, direction included — `components/SourceListToolbar.tsx`'s note says why. */
export interface SortChoice {
  key: SourceSortKey
  dir: SortDirection
  label: string
  /** #1761 LP-2 — set when the choice cannot act on this list; the item is listed, disabled, with this beside its label. */
  disabledReason?: string
}

/** What a disabled progress choice says — every source ties, so it has nothing to order (#1761 LP-2). */
export const PROGRESS_TIED_REASON = 'all equal'

/**
 * #1761 LP-2 — the page's choices with the progress pair disabled when `tied`
 * (`lib/source-list-sort.ts::progressAllTied`). Disabled, not removed: the pair
 * acts again as soon as one source differs, and a vanishing option reads as a bug.
 */
export function withProgressTie(choices: SortChoice[], tied: boolean): SortChoice[] {
  if (!tied) return choices
  return choices.map(c => (c.key === 'progress' ? { ...c, disabledReason: PROGRESS_TIED_REASON } : c))
}

/** The choices every source list offers; a page appends its progress pair. */
export const DATE_AND_NAME_SORTS: SortChoice[] = [
  { key: 'date', dir: 'desc', label: 'Newest first' },
  { key: 'date', dir: 'asc', label: 'Oldest first' },
  { key: 'name', dir: 'asc', label: 'Name A–Z' },
  { key: 'name', dir: 'desc', label: 'Name Z–A' },
]
