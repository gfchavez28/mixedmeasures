import type { NotRatableCodeCount, RatingQueueEntry } from '@/lib/api/coding'
import { formatMagnitude } from '@/lib/magnitude'
import { searchSnippet } from '@/lib/search-text'
import { segmentHitPath } from '@/lib/search-source'
import { formatTimecode } from '@/lib/utils'

/** What the Ratings page says about one entry (#1949). */

/** `1`, `1 and 3`, `1, 2 and 3`. */
export function ratingsInWords(ratings: readonly number[]): string {
  const said = ratings.map(formatMagnitude)
  return said.length < 2 ? (said[0] ?? '') : `${said.slice(0, -1).join(', ')} and ${said[said.length - 1]}`
}

/** The coder's ratings an entry holds: none, one, or a group's different ones. */
export function ratingsOf(entry: RatingQueueEntry): number[] {
  if (entry.group_ratings.length > 0) return entry.group_ratings
  return entry.rating === null ? [] : [entry.rating]
}

/** D432: two different numbers on one group, or a merged copy of the coder's own coding with another. */
export function needsSecondLook(entry: RatingQueueEntry): boolean {
  return entry.group_ratings.length > 0 || entry.other_copy_ratings.length > 0
}

/** Why, as sentences. Empty when the entry needs none. */
export function secondLookSentences(entry: RatingQueueEntry): string[] {
  const out: string[] = []
  if (entry.group_ratings.length > 0) {
    out.push(`These grouped segments hold ${entry.group_ratings.length === 2 ? 'two' : entry.group_ratings.length} of your ratings, `
      + `${ratingsInWords(entry.group_ratings)}. Until you choose one, scores and agreement count them as not rated.`)
  }
  if (entry.other_copy_ratings.length > 0) {
    out.push(`A merged copy of your coding rated this ${ratingsInWords(entry.other_copy_ratings)}. `
      + (entry.rated ? 'Yours was kept: choose a number to settle it.' : 'Choose a number to settle it.'))
  }
  return out
}

/** `3:31–3:58` for the walk; a list's `3:31` is the start alone. Seconds only: this places a segment. */
export function clock(seconds: number): string {
  return formatTimecode(Math.floor(seconds)).replace(/\.0$/, '')
}

/** D433: `Workload has no rating scale (4)`, `Pilot code is inactive (2)`. */
export function whyNotRatable(code: Pick<NotRatableCodeCount, 'is_active' | 'has_scale'>): string {
  if (code.is_active) return 'has no rating scale'
  return code.has_scale ? 'is inactive' : 'is inactive and has no rating scale'
}

/** Longer than this and the line that would hold a search's match may be past the cut. */
const CLOSED_LEAD = 140

/**
 * A closed entry's words. The list cuts them after three lines, where the cut shows (#2116); when the
 * match a search found is further in, they start just before it, or the entry would not say why it is
 * listed.
 */
export function closedWords(text: string, search: string): string {
  if (!search || text.length <= CLOSED_LEAD) return text
  const snippet = searchSnippet(text, search, 60, 400)
  return snippet.startsWith('...') ? snippet : text
}

const PLACES = {
  conversation: 'the conversation', document: 'the document', observation: 'the observation', column: 'Text Coding',
} as const

/** Where an entry is coded, and what the link to it says. */
export function sourceLink(projectId: number, entry: RatingQueueEntry): { to: string; label: string } | null {
  const to = entry.source_type === 'column'
    ? `/projects/${projectId}/datasets/text-coding?columns=${entry.source_id}`
    : entry.segment_id === null ? null
      : segmentHitPath(projectId, { source_kind: entry.source_type, source_id: entry.source_id, id: entry.segment_id })
  return to === null ? null : { to, label: `Open in ${PLACES[entry.source_type]}` }
}
