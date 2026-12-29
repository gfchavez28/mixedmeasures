/**
 * The universal-search filter taxonomy (#651).
 *
 * ⚠️ **The CLUSTERS are the source of truth; everything else derives from
 * them.** This direction is deliberate and load-bearing.
 *
 * Until 2026-08-02 `ALL_FILTERS` was the declared list and `SearchPopover`'s two
 * chip rows re-inlined their own literal subsets of it. They drifted:
 * `'observations'` was in the constant — so it was searched **by default** and
 * its results appeared — but in neither rendered row, so there was no checkbox
 * for it. A researcher could uncheck every Source box they could see and
 * observation hits kept coming back: *"1 result across 1 type"*, with no control
 * that could remove them.
 *
 * Deriving `ALL_FILTERS` from the clusters makes that class impossible: a
 * category added to a cluster is automatically searched, defaulted ON, **and
 * rendered**. Never re-inline a subset of these for display — that is the #450
 * hand-listed-set rule, and `search-filters.test.ts` fails closed if a category
 * ever exists in the type but in no cluster.
 */
import type { SearchEntityType } from '@/lib/api'

/** UI filter categories (what the user sees as checkboxes). */
export type FilterCategory =
  | 'conversations' | 'documents' | 'observations' | 'datasets' | 'participants'
  | 'canvases' | 'codes' | 'notes' | 'memos'

/**
 * What came into the project: its material, and the people it came from (row 64). The three
 * segment-bearing sources read together.
 *
 * ⚠️ **Each cluster is one line of a 560 px window.** Seven boxes in this one drew the window wider
 * than its frame and cut off its right side, *Show all* with it (driven 2026-12-23; every test was
 * green). So a dataset's answers have no box of their own (`filtersToBackendTypes`), and the canvas,
 * which the researcher writes, is below.
 */
export const SOURCE_FILTERS: FilterCategory[] = [
  'conversations', 'documents', 'observations', 'datasets', 'participants',
]

/** What researchers add on top of that material. */
export const ANNOTATION_FILTERS: FilterCategory[] = ['canvases', 'codes', 'notes', 'memos']

export const ALL_FILTERS: FilterCategory[] = [...SOURCE_FILTERS, ...ANNOTATION_FILTERS]

/** Everything on, so a fresh search is a search of the whole project. */
export const DEFAULT_FILTERS: FilterCategory[] = [...ALL_FILTERS]

/**
 * #1764 OT-7 — the kinds *Quoted only* narrows: passages (a conversation turn, a document
 * paragraph, an observation clip — all `segments` on the wire) and survey answers. Codes,
 * notes, memos and canvases have no "quoted", so with only those ticked it acts on nothing.
 */
export const QUOTABLE_FILTERS: ReadonlySet<FilterCategory> = new Set<FilterCategory>([
  'conversations', 'documents', 'observations', 'datasets',
])

/** #1764 OT-9 — said beside the filters while only one is ticked (it cannot be unticked). */
export const LAST_FILTER_HINT = 'At least one kind stays ticked.'
/** #1764 OT-7 — said while *Quoted only* has nothing to act on. */
export const QUOTED_ONLY_IDLE_HINT = 'Quoted only narrows passages and survey answers — tick one of those kinds.'

/**
 * Map UI filter selections → backend `SearchEntityType[]` for the API request.
 *
 * Every category is also a backend type, plus two implications: the three
 * segment-bearing sources additionally request `segments`, because a hit inside
 * a conversation turn, a document paragraph or an observation **clip label** all
 * come back as segment results rather than under their source's own type; and
 * `datasets` requests what one holds, its `variables` and its written answers (`text`).
 */
export function filtersToBackendTypes(filters: FilterCategory[]): SearchEntityType[] {
  const types = new Set<SearchEntityType>()
  for (const f of filters) {
    types.add(f)
    if (f === 'conversations' || f === 'documents' || f === 'observations') {
      types.add('segments')
    }
    if (f === 'datasets') types.add('variables').add('text')
  }
  return Array.from(types)
}
