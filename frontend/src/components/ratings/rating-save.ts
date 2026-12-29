import type { RatingQueueEntry } from '@/lib/api/coding'
import type { Magnitude, MagnitudeScale } from '@/lib/magnitude'
import { needsSecondLook } from '@/lib/rating-words'

/** What this pass last saved for one entry; `value` null = its rating was cleared. */
export interface SavedRating {
  value: number | null
  codeId: number
  /** When it was saved, on the clock `RatingAnswer.asked` is on. */
  at: number
  /** It was waiting when this pass first saved it: what *rated in this pass* counts. */
  wasWaiting: boolean
}

/** Saves one rating, one at a time; `done` runs once the server has it. False = another is still saving. */
export type SaveRating = (entry: RatingQueueEntry, value: number | null, now: EntryNow, done: () => void) => boolean

/** What an entry holds now: the server's answer, or what this pass has saved since it was asked. */
export interface EntryNow {
  rated: boolean
  rating: Magnitude
  secondLook: boolean
  /** Set when this pass has saved it since the answer that listed it. */
  saved?: SavedRating
}

/**
 * 🔴 An answer asked AFTER the save knows better than the page does: the rating may have been changed
 * on a coding page since. So what was saved speaks only for an answer older than it.
 */
export function entryNow(entry: RatingQueueEntry, asked: number, saved: SavedRating | undefined): EntryNow {
  if (saved && saved.at > asked) {
    return { rated: saved.value !== null, rating: saved.value, secondLook: false, saved }
  }
  return { rated: entry.rated, rating: entry.rating, secondLook: needsSecondLook(entry) }
}

/** Each code's scale as it is NOW, by id. */
export type LiveScales = ReadonlyMap<number, MagnitudeScale>

/**
 * The entry under its code's scale as it is now. The codebook slide-out opens over this page and edits scales
 * (#1946), and a list stands for as long as the coder reads it: the scale an entry was listed with may be gone (#1112).
 */
export function onLiveScale(entry: RatingQueueEntry, scales: LiveScales): RatingQueueEntry {
  const scale = scales.get(entry.code_id)
  return scale ? { ...entry, scale } : entry
}
