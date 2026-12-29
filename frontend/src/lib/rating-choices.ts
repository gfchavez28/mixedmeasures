import type { RatingView } from '@/lib/api/coding'

/**
 * What the Ratings page is showing (#1949): the view, the code, the search, and only the ratings
 * that need a second look. All four are in the address, so a link and Back bring them back.
 */
export const RATING_PARAMS = { view: 'view', code: 'code', search: 'search', secondLook: 'second' } as const

const VIEWS: readonly RatingView[] = ['unrated', 'rated', 'all']

export interface RatingChoices {
  /** ⚠️ Null = the address names none, and the page decides once it has an answer (D428). */
  view: RatingView | null
  codeId: number | null
  /** As typed. The question asked of the server is `ratingFilter`'s. */
  search: string
  secondLook: boolean
}

export function ratingChoices(params: URLSearchParams): RatingChoices {
  const view = params.get(RATING_PARAMS.view)
  const code = params.get(RATING_PARAMS.code)
  return {
    view: VIEWS.find(v => v === view) ?? null,
    codeId: code !== null && /^[1-9]\d*$/.test(code) ? Number(code) : null,
    search: params.get(RATING_PARAMS.search) ?? '',
    secondLook: params.get(RATING_PARAMS.secondLook) === '1',
  }
}

/** One question to the server. Two filters that ask the same thing have the same `filterKey`. */
export interface RatingFilter {
  view: RatingView
  codeId: number | null
  search: string
  secondLook: boolean
}

/** While no view is decided the page asks for what is waiting, which is also what decides it. */
export function ratingFilter(choices: RatingChoices, view: RatingView | null): RatingFilter {
  return {
    view: view ?? 'unrated',
    codeId: choices.codeId,
    search: choices.search.trim(),
    // The walk goes through everything waiting; only the lists can narrow to a second look.
    secondLook: choices.secondLook && view !== null && view !== 'unrated',
  }
}

export function filterKey(filter: RatingFilter): string {
  return JSON.stringify([filter.view, filter.codeId, filter.secondLook, filter.search])
}
