import type { CodingMark, CodingMarkSourceType } from '@/lib/api/coding-marks'
import { countLabel, plural } from '@/lib/format'

/**
 * #1629 (ROADMAP row 62) — every word the "fully coded" button and its panel say.
 *
 * The button replaced the three coding pages' progress gauges, so it carries two facts that
 * must not be confused: how much of the source HAS a code (counted, under the page's coder
 * lens), and whether this coder has FINISHED it (said by them). A finished interview can read
 * 26 of 27, because one segment had nothing worth coding.
 *
 * A conversation is counted in *participant segments*, as the conversations list, the top bar
 * and the page's own *Jump to uncoded* count it.
 */

/** Whose coding the count holds — the gauge's own three cases. */
export type CountScope = 'all' | 'filtered' | 'blind'

export interface CodedCount {
  coded: number
  total: number
  scope: CountScope
}

/** What each kind of source is called, and what it is read in. */
const WORDS = {
  conversation: { source: 'conversation', one: 'participant segment', many: 'participant segments', short: 'segment' },
  document: { source: 'document', one: 'segment', many: 'segments', short: 'segment' },
  dataset_column: { source: 'question', one: 'answer', many: 'answers', short: 'answer' },
} satisfies Record<CodingMarkSourceType, { source: string; one: string; many: string; short: string }>

/**
 * ⚠️ Never "by you" while blind (#503): an archived colleague's coding still counts in the
 * gauges, so the number can be higher than the coder's own work.
 */
const SCOPE = {
  all: '',
  filtered: ' from the coders shown',
  blind: ' (colleagues hidden)',
} satisfies Record<CountScope, string>

/** "26 of 27 participant segments have a code (colleagues hidden)" — no full stop. */
export function countSentence(type: CodingMarkSourceType, { coded, total, scope }: CodedCount): string {
  const { one, many } = WORDS[type]
  return `${coded} of ${total} ${plural(total, one, many)} ${coded === 1 || total === 1 ? 'has' : 'have'} a code${SCOPE[scope]}`
}

/** The link to the page's jump to uncoded, or null when nothing is left to show. */
export function showUncodedLabel(type: CodingMarkSourceType, { coded, total }: CodedCount): string | null {
  const left = total - coded
  if (left <= 0) return null
  return `Show the ${left === 1 ? '' : 'next '}${WORDS[type].short} without one`
}

export type MarkState = 'unmarked' | 'marked' | 'check'

/** `check`: something is here that the mark does not cover. */
export function markState(mark: CodingMark | undefined): MarkState {
  if (!mark) return 'unmarked'
  return mark.codes_to_check.length > 0 || mark.new_answers > 0 ? 'check' : 'marked'
}

/** "2 codes to check" · "3 answers to check" · "2 codes and 3 answers to check". */
export function toCheckLabel(mark: CodingMark): string {
  const parts = [
    mark.codes_to_check.length > 0 && countLabel(mark.codes_to_check.length, 'code', 'codes'),
    mark.new_answers > 0 && countLabel(mark.new_answers, 'answer', 'answers'),
  ].filter(Boolean)
  return `${parts.join(' and ')} to check`
}

/**
 * Why there is something to check. "Added" alone would be untrue of a code brought back from
 * the retired ones, or one another code was merged into — the server lists all three. It would be
 * as untrue of an answer that was there all along and counts as one now, because its words were
 * taken off the no-response list (#2175): the server counts both kinds together.
 */
export function toCheckReason(mark: CodingMark): string {
  const codes = mark.codes_to_check.length
  const why = codes > 0
    ? `${codes === 1 ? 'It was' : 'They were'} added, brought back or merged since you marked this.`
    : `Added, or newly counted as ${plural(mark.new_answers, 'an answer', 'answers')}, since you marked this.`
  const who = codes > 0
    ? `People here stay blank for ${codes === 1 ? 'it' : 'them'} until you check.`
    : mark.new_answers === 1
      ? 'The person who gave it stays blank until you read it.'
      : 'The people who gave them stay blank until you read them.'
  return `${why} ${who}`
}

/** "Dec 15", with the year once it is another one. */
export function markDate(iso: string, now: Date = new Date()): string {
  const d = new Date(iso)
  return d.toLocaleDateString(undefined, {
    month: 'short', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric',
  })
}

/** "You marked this on Dec 15, with 30 codes in the codebook." */
export function markedSentence(mark: CodingMark, now?: Date): string {
  return `You marked this on ${markDate(mark.marked_at, now)}, with ${countLabel(mark.code_count, 'code', 'codes')} in the codebook.`
}

export function finishedQuestion(type: CodingMarkSourceType, howMany: number): string {
  const { source } = WORDS[type]
  return `Have you finished coding ${howMany === 1 ? `this ${source}` : `these ${source}s`}?`
}

export const MARK_HINT = 'Once marked, a code that isn’t here counts as “not applied”, not “not read yet”.'

/** What the button shows: one source's state, or several questions' taken together. */
export function buttonSummary(
  marks: readonly (CodingMark | undefined)[],
): { state: MarkState; label: string | null } {
  const states = marks.map(markState)
  const checking = states.filter(s => s === 'check').length
  if (checking > 0) {
    const only = marks.length === 1 ? marks[0] : undefined
    return {
      state: 'check',
      label: only ? toCheckLabel(only) : `${countLabel(checking, 'question', 'questions')} to check`,
    }
  }
  if (states.length > 0 && states.every(s => s === 'marked')) return { state: 'marked', label: 'Fully coded' }
  // Not finished: the count is what to show, and the caller has it.
  return { state: 'unmarked', label: null }
}
