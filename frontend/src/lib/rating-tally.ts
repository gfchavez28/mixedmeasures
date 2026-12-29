import type {
  NotRatableCodeCount, RatingQueueCodeCount, RatingQueueResponse, RatingView,
} from '@/lib/api/coding'

/**
 * Every count on the Ratings page (#1949): the server's last answer, moved by the ratings saved
 * since it was asked.
 *
 * 🔴 **Which answer a count may be read from.** `per_code` spans every code whatever the view and
 * the code chosen (#979), so the last answer still counts while another view or code loads, and the
 * menu and the views keep their numbers (#1467). Its numbers follow the SEARCH: an answer to another
 * search answers another question, and nothing is said until this one is answered. `second_looks`
 * follows the code too.
 *
 * 🔴 **An answer is one of two things: asked before a rating was saved, or after it.** Before, the
 * rating is counted here (`afterSave`); after, the server has counted it. One asked WHILE a rating was
 * being saved can be either, so the page asks again (`RatingSweep`'s `save`) and that rating is not
 * counted here. #1456 was a rating counted twice.
 */

/** An answer, with the question it answers and when that was asked (`performance.now()`). */
export interface RatingAnswer extends RatingQueueResponse {
  asked: number
  codeId: number | null
  search: string
}

export interface RatingTally {
  asked: number
  codeId: number | null
  search: string
  perCode: RatingQueueCodeCount[]
  secondLooks: Record<RatingView, number>
  notRatable: NotRatableCodeCount[]
}

/** The tally to go on with: this answer's, unless the one in hand answers the same question later. */
export function takeAnswer(tally: RatingTally | null, answer: RatingAnswer): RatingTally {
  if (tally && tally.codeId === answer.codeId && tally.search === answer.search && tally.asked >= answer.asked) {
    return tally
  }
  return {
    asked: answer.asked,
    codeId: answer.codeId,
    search: answer.search,
    perCode: answer.per_code,
    secondLooks: answer.second_looks,
    notRatable: answer.not_ratable,
  }
}

/** One rating saved: what the entry was a moment before, and what it is now. */
export interface RatingChange {
  codeId: number
  wasRated: boolean
  isRated: boolean
  /** It held a second look. Any write settles one (D432). */
  hadSecondLook: boolean
}

export function afterSave(tally: RatingTally, change: RatingChange): RatingTally {
  const step = Number(change.isRated) - Number(change.wasRated)
  const settled = Number(change.hadSecondLook)
  return {
    ...tally,
    perCode: step === 0 ? tally.perCode : tally.perCode.map(c => (c.code_id === change.codeId
      ? { ...c, rated: c.rated + step, outstanding: c.outstanding - step }
      : c)),
    secondLooks: settled === 0 ? tally.secondLooks : {
      unrated: tally.secondLooks.unrated - (change.wasRated ? 0 : settled),
      rated: tally.secondLooks.rated - (change.wasRated ? settled : 0),
      all: tally.secondLooks.all - settled,
    },
  }
}

/** How many entries each view holds, for one code or for all of them. */
export function viewCounts(perCode: readonly RatingQueueCodeCount[], codeId: number | null): Record<RatingView, number> {
  const scope = codeId === null ? perCode : perCode.filter(c => c.code_id === codeId)
  const unrated = scope.reduce((sum, c) => sum + c.outstanding, 0)
  const rated = scope.reduce((sum, c) => sum + c.rated, 0)
  return { unrated, rated, all: unrated + rated }
}
