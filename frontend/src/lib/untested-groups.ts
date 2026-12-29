/**
 * The groups a comparison row SHOWS and its tests leave out (#1329, 1.5.9, D51).
 *
 * A group holding values, but fewer than its row's test needs (one value, for
 * a t-test or an ANOVA, which estimate each group's variance), is listed in the
 * table — its n, mean and median — and left out of every test of the row: the
 * F, Tukey's post hoc, the Welch t and Levene's check. The server decides which
 * (`services/testable_groups.py::split_testable`) and sends them as
 * `untested_groups`; the client says so and never re-derives it from the
 * sizes, so the sentence and the test cannot disagree about who was tested.
 */

import type { UndefinedReason } from '@/lib/stat-format'

function list(groups: string[]): string {
  if (groups.length <= 1) return groups.join('')
  return `${groups.slice(0, -1).join(', ')} and ${groups[groups.length - 1]}`
}

/**
 * The sentence for one row, or `null` when it leaves nobody out (or the
 * payload predates the field). `variable` prefixes it when a table holds
 * several rows, so the reader knows which row it is about.
 */
export function untestedGroupsNote(
  groups: string[] | null | undefined,
  variable?: string,
): string | null {
  if (!groups || groups.length === 0) return null
  const one = groups.length === 1
  const sentence = `${list(groups)} ${one ? 'has' : 'have'} only one value${one ? '' : ' each'}, `
    + `so ${one ? 'it is' : 'they are'} shown without an SD and left out of the tests.`
  return variable ? `${variable}: ${sentence}` : sentence
}

/**
 * #1549 (b) — the Q–Q plot's own sentence for the groups of one it left out
 * (`QQSummary.singleton_groups`). The plot follows the PARAMETRIC tests' groups,
 * because normality is their model's assumption, so it names them even when the
 * row runs the rank test, which uses them and whose note then names nobody.
 */
export function qqLeftOutNote(groups: string[] | null | undefined): string | null {
  if (!groups || groups.length === 0) return null
  const one = groups.length === 1
  return `${list(groups)} ${one ? 'has' : 'have'} only one value${one ? '' : ' each'}, `
    + `so ${one ? 'it is' : 'they are'} left out of this plot: a single value's residual is 0 by construction.`
}

/** The SD cell's title when a group has no SD because it holds one value. */
export const SINGLE_VALUE_SD_NOTE = 'No SD — a single value has no spread'

interface TestableRowLike {
  group_stats: { group: string; n: number }[]
  untested_groups?: string[] | null
}

/**
 * #1856 (1.8.1) — how many of a row's groups its tests may use, read from what the
 * server SENT: the groups holding values, less the ones it named as left out. The
 * minimum itself is never restated here (an empty group is in neither list).
 * ⚠️ Read on a PARAMETRIC payload only: under the rank test `untested_groups` is
 * decided at that test's minimum, one value.
 */
export function testableGroupCount(row: TestableRowLike): number {
  const leftOut = new Set(row.untested_groups ?? [])
  return row.group_stats.filter(s => s.n > 0 && !leftOut.has(s.group)).length
}

/** Completes *Welch's t-test*'s accessible name when it is not offered. */
export const T_TEST_MORE_THAN_TWO_GROUPS =
  'unavailable while more than two groups can be tested; exclude groups until two remain'

/**
 * Completes each *Test Type* radio's accessible name while *Use non-parametric test* is on
 * (#1910 c) — the rank test is chosen by the group count, so none of the three applies.
 */
export const NONPARAMETRIC_BLOCKS_TEST_TYPE = 'unavailable while the non-parametric test is on'

/**
 * #1856 — why the comparison panel's *Welch's t-test* is not offered, or `null`.
 *
 * The server refuses a chosen t-test on any row with more than two testable groups
 * (`more_than_two_groups`) — that is the load-bearing half, and the table says it.
 * This is the control's half: offered while ANY row could run it (a row the server
 * refuses then says why in the table), withheld when no row could. ⚠️ Not "more
 * than two groups are listed": three groups of which one holds a single value run
 * the t-test on the other two (#1329's D51), and a control saying otherwise would
 * contradict the result beside it. No payload yet is no claim. A row with no group to test
 * (the variable that forms the groups, a category) could never run one, so it does not count.
 */
export function tTestBlockedReason(rows: TestableRowLike[] | null | undefined): string | null {
  const testable = (rows ?? []).map(testableGroupCount).filter(n => n > 0)
  if (testable.length === 0) return null
  return testable.every(n => n > 2) ? T_TEST_MORE_THAN_TWO_GROUPS : null
}

/**
 * #1876 / #1887 (1.8.1) — the omitted tests a comparison figure SAYS: a Welch's t-test
 * the researcher CHOSE and the server refused (#1856's `more_than_two_groups`), and since row
 * 62's session 3b a variable the app will not compare by this grouping at all. The strip
 * under the dumbbell, grouped bar, box and Q–Q charts prints the row's name, "—" and the
 * sentence (#1876); the table, whose cells already print "—", prints the sentence once
 * below itself (#1887 — it sat only in the cells' hover title and `sr-only` text, so no
 * keyboard user and no exported picture of the table could read it). Both ask this, so the
 * two cannot disagree about which refusals are said. ⚠️ ONLY these: a test left out
 * for another reason (too few values, no variance) predates 1.8.1, and saying it too is a
 * decision for a minor (CHANGELOG's patch rule).
 */
const NOT_COMPARED: UndefinedReason[] = ['forms_the_groups', 'people_counted_twice']
const STATED_REFUSALS: ReadonlySet<string> = new Set<UndefinedReason>(['more_than_two_groups', ...NOT_COMPARED])

/** A variable this grouping cannot compare, whatever its values. Its plot is not drawn: an empty
 *  one said "No group has enough data to draw a box", which is untrue of it. */
export function isNotCompared(row: { test_omitted_reason?: string | null }): boolean {
  return NOT_COMPARED.some(reason => reason === row.test_omitted_reason)
}

export function isStatedRefusal(row: { test?: unknown; test_omitted_reason?: string | null }): boolean {
  return !row.test && row.test_omitted_reason != null && STATED_REFUSALS.has(row.test_omitted_reason)
}
