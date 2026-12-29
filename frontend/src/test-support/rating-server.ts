import { fireEvent, screen } from '@testing-library/react'
import { expect, vi } from 'vitest'
import type { NotRatableCodeCount, RatingQueueEntry, RatingQueueResponse, RatingView } from '@/lib/api/coding'

/**
 * A Ratings page's server that BEHAVES like the real one (`services/rating_queue.py`), for the page's tests.
 *
 * ⚠️ A mock that serves one payload before and after a rating is the one arrangement in which a rating counted
 * twice is invisible (#1456). Here a rated entry leaves *unrated*, a cleared one returns, the counts span every
 * code whatever the filter (#979) and follow the search, and the next page starts from a place in the order.
 *
 * The scale is −1…+1, so ZERO is interior (`magnitude-coding.md` §2).
 */
export const BIPOLAR = {
  min: -1, max: 1, step: 0.5,
  anchors: [{ value: -1, label: 'strongly negative' }, { value: 1, label: 'strongly positive' }],
}

const NAMES: Record<number, string> = { 7: 'District support', 9: 'Pacing adherence' }

export const ratingEntry = (over: Partial<RatingQueueEntry> = {}): RatingQueueEntry => ({
  code_id: 7, code_name: NAMES[over.code_id ?? 7] ?? `Code ${over.code_id}`, code_color: null, scale: BIPOLAR,
  target_kind: 'segment', segment_id: 51, dataset_value_id: null,
  source_type: 'conversation', source_id: 3, source_label: 'Interview one',
  text: over.segment_id === undefined ? 'The district has been supportive throughout.' : `Segment ${over.segment_id}.`,
  start_time: null, end_time: null, record_identifier: null, n_targets: 1,
  rated: over.rating != null || (over.group_ratings?.length ?? 0) > 0,
  rating: null, group_ratings: [], other_copy_ratings: [],
  ...over,
})

/** An unrated segment, by its number and its code's. */
export const waiting = (segmentId: number, codeId = 7) => ratingEntry({ segment_id: segmentId, code_id: codeId })
export const rated = (segmentId: number, rating: number, codeId = 7) =>
  ratingEntry({ segment_id: segmentId, code_id: codeId, rating })

export interface Asked {
  view?: RatingView; codeId?: number; search?: string; secondLook?: boolean; after?: string; limit?: number
}

const needsLook = (e: RatingQueueEntry) => e.group_ratings.length > 0 || e.other_copy_ratings.length > 0
const inView = (e: RatingQueueEntry, view: RatingView) => view === 'all' || e.rated === (view === 'rated')

export class RatingServer {
  /** In the server's own order. */
  entries: RatingQueueEntry[] = []
  notRatable: NotRatableCodeCount[] = []
  /** The most one answer brings, whatever is asked. */
  batch = 50

  answer({ view = 'unrated', codeId, search, secondLook, after, limit = 50 }: Asked = {}): RatingQueueResponse {
    const found = this.entries.filter(e => !search || e.text.toLowerCase().includes(search.toLowerCase()))
    const scope = found.filter(e => codeId === undefined || e.code_id === codeId)
    const listed = scope.filter(e => inView(e, view) && (!secondLook || needsLook(e)))
    // The place of the last entry seen, not a position: an entry that left shifts nothing.
    const from = after === undefined ? this.entries : this.entries.slice(Number(after) + 1)
    const rest = listed.filter(e => from.includes(e))
    const n = Math.min(limit, this.batch)
    const page = rest.slice(0, n)
    const more = rest.length > n
    const looks = (v: RatingView) => scope.filter(e => inView(e, v) && needsLook(e)).length
    return {
      entries: page.map(e => ({ ...e })),
      total: listed.length,
      truncated: more,
      next_after: more && view !== 'unrated' ? String(this.entries.indexOf(page[page.length - 1])) : null,
      second_looks: { unrated: looks('unrated'), rated: looks('rated'), all: looks('all') },
      not_ratable: this.notRatable,
      per_code: [...new Set(this.entries.map(e => e.code_id))].map(id => {
        const own = found.filter(e => e.code_id === id)
        return {
          code_id: id, code_name: NAMES[id] ?? `Code ${id}`,
          outstanding: own.filter(e => !e.rated).length, rated: own.filter(e => e.rated).length,
        }
      }),
    }
  }

  rate(segmentId: number, codeId: number, value: number | null) {
    this.entries = this.entries.map(e => (e.segment_id === segmentId && e.code_id === codeId
      ? { ...e, rated: value !== null, rating: value, group_ratings: [], other_copy_ratings: [] }
      : e))
  }

  codeIds() { return new Set(this.entries.map(e => e.code_id)) }
}

/** Radix's menu calls these as it opens; jsdom has none of them. */
export function stubMenuDom() {
  Element.prototype.scrollIntoView ??= vi.fn()
  Element.prototype.hasPointerCapture ??= vi.fn(() => false)
  Element.prototype.releasePointerCapture ??= vi.fn()
}

/** Press a key on whatever has the keyboard: the scale taking it is the mechanism under test. */
export function pressKey(key: string) {
  const target = document.activeElement
  expect(target).not.toBe(document.body)
  fireEvent.keyDown(target as Element, { key, bubbles: true })
}

export const onScale = () => document.activeElement?.closest('[role="radiogroup"]') != null
export const codeMenu = () => screen.queryByRole('combobox', { name: 'Code' })
export const searchBox = () => screen.getByRole('textbox', { name: 'Search segments and answers' }) as HTMLInputElement
export const tab = (name: string) => screen.getByRole('tab', { name: new RegExp(`^${name}\\b`) })
/** `['Unrated 5', 'Rated 0', 'All 5']`, as read out: a withheld count is hidden from everyone. */
export const tabs = () => screen.getAllByRole('tab').map(t =>
  Array.from(t.childNodes).filter(n => !(n instanceof Element && n.getAttribute('aria-hidden') === 'true'))
    .map(n => n.textContent).join('').trim())
/** The segment the walk is on. */
export const shown = () => document.querySelector('blockquote')?.textContent
export const progress = () => document.querySelector('header p')?.textContent

/** Opens the code menu by keyboard and says what it lists. */
export function openCodeMenu(): string[] {
  const menu = codeMenu()!
  menu.focus()
  fireEvent.keyDown(menu, { key: 'Enter' })
  return screen.getAllByRole('option').map(o => o.textContent!.trim())
}

export function chooseCode(name: string) {
  openCodeMenu()
  const option = screen.getAllByRole('option').find(o => o.textContent!.startsWith(name))
  expect(option, `no code ${name} in the menu`).toBeDefined()
  fireEvent.keyDown(option!, { key: 'Enter' })
}
