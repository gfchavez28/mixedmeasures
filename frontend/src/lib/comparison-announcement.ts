/**
 * #791 / #1890 — what the comparison's live region says when its test changes.
 *
 * The test a comparison runs is chosen for the researcher (Auto picks a t-test or an
 * ANOVA by the group count; the non-parametric switch picks the rank tests) or refused
 * (a chosen t-test over more than two groups, #1856), and the table redraws without a
 * word. So a change is announced — and so is a refusal, in its own sentence
 * (`describeUndefined`), which #791's region never said: it keyed on the test TYPE, and a
 * refused row has none.
 *
 * The state is the test's type OR the refusal's reason, compared whole, so a refusal is a
 * state of its own: it does not reset the previous value, and the next real change after
 * it is announced (#1890 — the old effect set it to `null` there, which read the next
 * change as a first load and said nothing).
 */
import type { GroupComparisonResponse } from '@/lib/api'
import { describeUndefined } from '@/lib/stat-format'

export type ComparisonTestState =
  | { kind: 'test'; testType: string }
  | { kind: 'refused'; reason: string | null }

/** The comparison's test as a comparable state, or null while there is no row to read. */
export function comparisonTestState(
  data: Pick<GroupComparisonResponse, 'rows'> | null | undefined,
): ComparisonTestState | null {
  // The variable that forms the groups is never tested (row 62, 3b): reading it for the whole
  // comparison said "No test was run" over the tests of every other variable.
  const row = data?.rows.find(r => r.test_omitted_reason !== 'forms_the_groups') ?? data?.rows[0]
  if (!row) return null
  return row.test
    ? { kind: 'test', testType: row.test.test_type }
    : { kind: 'refused', reason: row.test_omitted_reason }
}

const TEST_NAMES: Record<string, string> = {
  independent_t_test: "Welch's t-test",
  one_way_anova: 'One-way ANOVA',
  mann_whitney_u: 'Mann-Whitney U test',
  kruskal_wallis: 'Kruskal-Wallis H test',
}

/**
 * The sentence for the move from `prev` to `next`, or null when there is nothing to say:
 * a first answer (no `prev`) is not a change, and neither is the same state again.
 */
export function comparisonAnnouncement(
  prev: ComparisonTestState | null,
  next: ComparisonTestState,
): string | null {
  if (prev == null) return null
  if (next.kind === 'test') {
    if (prev.kind === 'test' && prev.testType === next.testType) return null
    return `Test changed to ${TEST_NAMES[next.testType] ?? next.testType}`
  }
  if (prev.kind === 'refused' && prev.reason === next.reason) return null
  const sentence = describeUndefined(next.reason)
  return sentence ? `No test was run. ${sentence}` : 'No test was run for this comparison.'
}
