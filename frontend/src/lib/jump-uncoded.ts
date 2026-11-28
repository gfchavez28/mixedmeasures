/**
 * #1747 — what *Jump to uncoded* says when its walk finds nothing.
 *
 * 🔴 **The claim must never be wider than the walk.** Every workbench walks the
 * list it SHOWS (so the selection's scroll always lands, #825), and each used to
 * end a fruitless walk with "All … are coded" — a sentence about the whole
 * source. Measured on copies (the 2026-11-22 controls round): a speaker filter
 * on the facilitator said *"All participant segments are coded"* beside the gauge
 * *"3/10 participant segments coded"*; a document search matching nothing said
 * *"All segments are coded"* beside *"0/39"*; Text Coding, with the first 200 of
 * 520 texts loaded and coded, said *"All texts are coded"* above
 * *"Showing 200 of 520"*.
 *
 * So each surface states what it walked, and this module turns that into the
 * one sentence that is true of it. The walk itself stays in each workbench —
 * they differ in what they select and how they scroll.
 */

export interface UncodedWalkScope {
  /** The unit, both forms: `{ one: 'clip', many: 'clips' }`. */
  units: { one: string; many: string }
  /**
   * What narrows the walked list, in the screen's own word (`'filter'`,
   * `'search'`), or null when the walk covered every unit there is.
   */
  narrowedBy: string | null
  /**
   * Uncoded units the walk could not see because of `narrowedBy`. A count where
   * the workbench holds the whole source (it does for the three passage
   * workbenches); `null` where it cannot know (Text Coding's filters run on the
   * server, which reports no uncoded count outside them).
   */
  hiddenUncoded: number | null
  /** A PAGED list with more to fetch: how many units are loaded, of how many. */
  unloaded?: { loaded: number; total: number } | null
  /** Narrows the unit to one part of the source, e.g. `in “Q7”`. */
  where?: string | null
}

/** The sentence for a walk that found no uncoded unit — true of exactly what was walked. */
export function nothingUncodedMessage(scope: UncodedWalkScope): string {
  const { units, narrowedBy, hiddenUncoded, unloaded } = scope
  const where = scope.where ? ` ${scope.where}` : ''
  if (unloaded && unloaded.loaded < unloaded.total) {
    return `No uncoded ${units.many}${where} among the ${unloaded.loaded} of ${unloaded.total} loaded so far.`
  }
  if (narrowedBy) {
    if (hiddenUncoded === null) return `All ${units.many}${where} the ${narrowedBy} shows are coded.`
    if (hiddenUncoded > 0) {
      const them = narrowedBy.includes(' and ') ? 'them' : 'it'
      return `No uncoded ${units.many}${where} match the ${narrowedBy}; ${hiddenUncoded} ${hiddenUncoded === 1 ? 'is' : 'are'} hidden by ${them}.`
    }
  }
  return `All ${units.many}${where} are coded.`
}
