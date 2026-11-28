/**
 * #1766 — the conversation transcript's two narrowings, as the ONE pair of
 * predicates behind `CodingWorkbench`'s shown list and every act that must
 * clear a narrowing to show the segment it selects (a search pick, a
 * notes-panel jump). The text search is a popover over every segment, not a
 * narrowing, so it has no predicate here.
 *
 * A selection holds only what the list shows (`hooks/useDropHiddenSelection`),
 * so an act that selected a segment these hide without clearing them would see
 * it deselected at once.
 */

/** An empty speaker filter means every speaker. A turn with NO speaker name has
 *  no box in the filter, so no box can hide it — it is always shown (#1760 CW-1
 *  review: unticking any speaker used to hide every unnamed turn, and no box
 *  brought them back). */
export function passesSpeakerFilter(
  segment: { speaker_name?: string | null },
  speakerFilter: ReadonlySet<string>,
): boolean {
  return speakerFilter.size === 0 || !segment.speaker_name || speakerFilter.has(segment.speaker_name)
}

/** The quoted-only filter shows a segment holding at least one quote. */
export function passesQuotedFilter(
  segment: { excerpts: readonly unknown[] },
  quotedFilter: boolean,
): boolean {
  return !quotedFilter || segment.excerpts.length > 0
}
